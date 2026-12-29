import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:just_audio_platform_interface/just_audio_platform_interface.dart';
import 'package:kinoko_core/api.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// A phone's audio player without a phone: keeps the list and the index the way
/// ExoPlayer does, and lets a test decide when a song ends or fails.
class FakeAudio extends JustAudioPlatform {
  static FakeAudio install() {
    final f = FakeAudio();
    JustAudioPlatform.instance = f;
    return f;
  }

  final players = <FakePlayer>[];

  /// Addresses that do not play.
  bool Function(String url) broken = (_) => false;

  /// The app's main player: the last one alive that was given a queue. The fader only ever gets one song.
  FakePlayer get main => players.lastWhere((p) => p.alive && !p.fader);

  @override
  Future<AudioPlayerPlatform> init(InitRequest request) async {
    final p = FakePlayer(request.id, this, fader: request.audioLoadConfiguration == null);
    players.add(p);
    return p;
  }

  @override
  Future<DisposePlayerResponse> disposePlayer(DisposePlayerRequest request) async {
    for (final p in players.where((p) => p.id == request.id)) {
      p.alive = false;
    }
    return DisposePlayerResponse();
  }

  @override
  Future<DisposeAllPlayersResponse> disposeAllPlayers(DisposeAllPlayersRequest request) async => DisposeAllPlayersResponse();
}

class FakePlayer extends AudioPlayerPlatform {
  final FakeAudio owner;
  final bool fader;
  bool alive = true, playing = false;
  List<String> urls = [];
  int index = 0;
  double volume = 1;
  Duration duration = const Duration(seconds: 200);
  final loads = <(int, Duration)>[], seeks = <(int?, Duration?)>[];
  var _state = ProcessingStateMessage.idle;
  Duration _pos = Duration.zero;
  DateTime _at = DateTime.now();
  int? _error;
  final _events = StreamController<PlaybackEventMessage>.broadcast();
  FakePlayer(super.id, this.owner, {required this.fader});

  @override
  Stream<PlaybackEventMessage> get playbackEventMessageStream => _events.stream;

  String? get url => index < urls.length ? urls[index] : null;

  void emit() => _events.add(PlaybackEventMessage(processingState: _state, updateTime: _at, updatePosition: _pos, bufferedPosition: _pos, duration: duration, icyMetadata: null, currentIndex: index, androidAudioSessionId: null, errorCode: _error, errorMessage: _error == null ? null : 'Source error'));

  void _set(ProcessingStateMessage s, Duration pos) {
    _state = s;
    _pos = pos;
    _at = DateTime.now();
    emit();
  }

  /// Buffer report: nothing changed.
  void report() => emit();
  void moveTo(Duration position) => _set(_state, position);

  /// The current song has ended.
  void finish() {
    if (index + 1 < urls.length) {
      index++;
      _set(ProcessingStateMessage.ready, Duration.zero);
    } else {
      _set(ProcessingStateMessage.completed, duration);
    }
  }

  void fail([Duration? at]) {
    _error = 0;
    _set(ProcessingStateMessage.idle, at ?? _pos);
  }

  static List<String> _urls(AudioSourceMessage m) => m is ConcatenatingAudioSourceMessage ? [for (final c in m.children) ..._urls(c)] : [(m as UriAudioSourceMessage).uri];

  @override
  Future<LoadResponse> load(LoadRequest r) async {
    urls = _urls(r.audioSourceMessage);
    index = r.initialIndex ?? 0;
    loads.add((index, r.initialPosition ?? Duration.zero));
    _error = null;
    _set(ProcessingStateMessage.loading, r.initialPosition ?? Duration.zero);
    if (owner.broken(url!)) {
      fail();
      throw PlatformException(code: '0', message: 'Source error', details: {'index': index});
    }
    _set(ProcessingStateMessage.ready, r.initialPosition ?? Duration.zero);
    return LoadResponse(duration: duration);
  }

  @override
  Future<PlayResponse> play(PlayRequest r) async {
    playing = true;
    return PlayResponse();
  }

  @override
  Future<PauseResponse> pause(PauseRequest r) async {
    playing = false;
    return PauseResponse();
  }

  @override
  Future<SeekResponse> seek(SeekRequest r) async {
    seeks.add((r.index, r.position));
    index = r.index ?? index;
    _set(ProcessingStateMessage.ready, r.position ?? Duration.zero);
    if (owner.broken(url!)) fail();
    return SeekResponse();
  }

  @override
  Future<ConcatenatingInsertAllResponse> concatenatingInsertAll(ConcatenatingInsertAllRequest r) async {
    final more = [for (final c in r.children) ..._urls(c)];
    if (urls.isNotEmpty && r.index <= index) index += more.length;
    urls.insertAll(r.index, more);
    emit();
    return ConcatenatingInsertAllResponse();
  }

  @override
  Future<ConcatenatingRemoveRangeResponse> concatenatingRemoveRange(ConcatenatingRemoveRangeRequest r) async {
    urls.removeRange(r.startIndex, r.endIndex);
    if (index >= r.endIndex) index -= r.endIndex - r.startIndex;
    emit();
    return ConcatenatingRemoveRangeResponse();
  }

  @override
  Future<ConcatenatingMoveResponse> concatenatingMove(ConcatenatingMoveRequest r) async {
    final now = index, u = urls.removeAt(r.currentIndex);
    urls.insert(r.newIndex, u);
    if (now == r.currentIndex) {
      index = r.newIndex;
    } else {
      if (r.currentIndex < now) index--;
      if (r.newIndex <= index) index++;
    }
    emit();
    return ConcatenatingMoveResponse();
  }

  @override
  Future<SetVolumeResponse> setVolume(SetVolumeRequest r) async {
    volume = r.volume;
    return SetVolumeResponse();
  }

  @override
  Future<SetSpeedResponse> setSpeed(SetSpeedRequest r) async => SetSpeedResponse();
  @override
  Future<SetPitchResponse> setPitch(SetPitchRequest r) async => SetPitchResponse();
  @override
  Future<SetSkipSilenceResponse> setSkipSilence(SetSkipSilenceRequest r) async => SetSkipSilenceResponse();
  @override
  Future<SetLoopModeResponse> setLoopMode(SetLoopModeRequest r) async => SetLoopModeResponse();
  @override
  Future<SetShuffleModeResponse> setShuffleMode(SetShuffleModeRequest r) async => SetShuffleModeResponse();
  @override
  Future<SetShuffleOrderResponse> setShuffleOrder(SetShuffleOrderRequest r) async => SetShuffleOrderResponse();
  @override
  Future<SetAndroidAudioAttributesResponse> setAndroidAudioAttributes(SetAndroidAudioAttributesRequest r) async => SetAndroidAudioAttributesResponse();
  @override
  Future<DisposeResponse> dispose(DisposeRequest r) async {
    alive = false;
    return DisposeResponse();
  }
}

Json trackJson(int i, {int album = 1, bool? liked, double duration = 200, String? title}) =>
    {'id': i, 'title': title ?? 'Nummer $i', 'artist': 'Artiest', 'artistId': 1, 'album': 'Album', 'albumId': album, 'trackNo': i * 2, 'duration': duration, 'liked': liked ?? false};

/// A small Kinoko server.
class FakeServer {
  String id = 'server-a';
  bool online = true, expired = false;
  int status = 0;
  final requests = <String>[];
  final bodies = <Json>[];
  final likes = <int>{1};

  /// Song numbers this server does not know.
  final gone = <int>{};

  /// Other answers, by path without the query.
  final answers = <String, Object Function(Uri)>{};

  /// Bytes of a song.
  List<int> Function(int id) audio = (id) => utf8.encode('song $id');

  /// Holds back an answer until the test lets it go.
  final holds = <String, Completer<void>>{};

  int count(String start) => requests.where((r) => r.startsWith(start)).length;
  List<Json> bodiesOf(String request) => [for (var i = 0; i < requests.length; i++) if (requests[i] == request) bodies[i]];

  http.Client get client => MockClient((q) async {
        final p = q.url.path;
        requests.add('${q.method} $p');
        Object? b;
        try {
          b = jsonDecode(q.body);
        } catch (_) {}
        bodies.add(b is Json ? b : {});
        if (holds[p] != null) await holds[p]!.future;
        if (!online) throw const SocketException('offline');
        http.Response json(Object j, [int s = 200]) => http.Response(jsonEncode(j), s, headers: {'content-type': 'application/json; charset=utf-8'});
        if (p == '/api/info') return json({'product': 'kinoko', 'name': 'Test', 'id': id});
        if (p.startsWith('/api/music/stream/')) return http.Response.bytes(audio(int.parse(p.split('/').last.split('-').first)), 200);
        if (expired) return json({'error': 'Niet ingelogd.'}, 401);
        if (status > 0) return json({'error': 'Storing'}, status);
        if (answers[p] != null) return json(answers[p]!(q.url));
        if (p == '/api/music/play') return json({'items': [for (final i in (bodies.last['trackIds'] as List).cast<int>()) if (!gone.contains(i)) {'id': i, 'url': '/api/music/stream/$i-${requests.length}'}]});
        if (p.startsWith('/api/music/likes/')) {
          final i = int.parse(p.split('/').last);
          q.method == 'PUT' ? likes.add(i) : likes.remove(i);
          return json({});
        }
        return json({'items': []});
      });
}

/// Signs in, without a sign-in screen.
Future<void> signIn({int user = 1, String server = 'http://a.test:8096', Map<String, Object> prefs = const {}}) async {
  SharedPreferences.setMockInitialValues({'server_url': server, 'token': 'token-$user', 'user': jsonEncode({'id': user, 'name': 'Test'}), ...prefs});
  await api.load();
}

/// Storage in a folder of the test itself.
Directory useStorage() {
  final dir = Directory.systemTemp.createTempSync('kinoko-music');
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('plugins.flutter.io/path_provider'), (c) async => dir.path);
  addTearDown(() => dir.deleteSync(recursive: true));
  return dir;
}

/// Lets everything that is on its way arrive.
Future<void> settle([int rounds = 30]) async {
  for (var i = 0; i < rounds; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}
