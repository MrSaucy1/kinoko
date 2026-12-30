import 'dart:async';
import 'dart:math' as math;

import 'package:audio_service/audio_service.dart';
import 'package:audio_session/audio_session.dart';
import 'package:flutter/foundation.dart';
import 'package:just_audio/just_audio.dart';
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/events.dart';
import 'package:kinoko_core/home_widget.dart';

import '../data/account.dart';
import '../data/downloads.dart';
import '../data/library.dart';
import '../data/models.dart';
import '../data/plays.dart';
import '../widgets/cover.dart';
import 'car.dart';
import 'queue.dart';

/// The one audio handler of the app. Set in main() before the UI starts.
late KinokoAudioHandler audio;

/// Plays the queue with just_audio and tells the system about it through
/// audio_service: media notification, lock screen, headset and Bluetooth
/// buttons, and the browse tree and voice search of Android Auto.
///
/// [PlayQueue] is the truth about what plays and what comes next; the player
/// holds the same list and is made to follow every change.
class KinokoAudioHandler extends BaseAudioHandler with SeekHandler {
  // Interruptions (a call, a navigation voice) are handled here, not by just_audio:
  // it knows nothing of volume levelling and a second player for crossfades.
  final _player = AudioPlayer(
    handleInterruptions: false,
    // Up to three minutes ahead, so a tunnel or a wifi change goes unnoticed.
    audioLoadConfiguration: const AudioLoadConfiguration(androidLoadControl: AndroidLoadControl(minBufferDuration: Duration(minutes: 1), maxBufferDuration: Duration(minutes: 3))),
  );
  final _queue = PlayQueue();
  final car = CarLibrary();
  Timer? _saveTimer, _tick, _stateTimer, _qualityTimer;
  final _subs = <StreamSubscription<Object?>>[];

  /// Goes up whenever another list or another spot is asked for. Whoever was
  /// still waiting for an answer for the earlier wish stops there.
  int _wish = 0;

  /// Changes to the player's list that are under way. Its index is not to be trusted then.
  int _busy = 0;
  bool _wantPlay = false;
  double _listened = 0, _steady = 0;
  DateTime _heard = DateTime.now(); // the last moment something sounded
  Track? _playing;
  int? _playingUid;
  Duration _lastPosition = Duration.zero;
  LoopMode _loop = LoopMode.off;
  bool _shuffle = false;

  /// What is wrong right now, in words for the user; null when all is well.
  final problem = ValueNotifier<String?>(null);
  bool _recovering = false, _gaveUp = false;
  RecoveryPlan _plan = RecoveryPlan();
  Completer<void>? _poke;

  KinokoAudioHandler() {
    void listen<T>(Stream<T> s, void Function(T) f) => _subs.add(s.listen(f, onError: (Object _) {}));
    listen(_player.playbackEventStream, (_) => _onEvent());
    listen(_player.playingStream, (_) {
      _broadcast();
      _reportState();
    });
    // Since just_audio 0.10 failures arrive here and nowhere else.
    listen(_player.errorStream, (_) => _recover());
    listen(_player.processingStateStream, (s) {
      if (s == ProcessingState.completed && _busy == 0) _onFinished();
    });
    // Repeating one song: every round is a play of its own.
    listen(_player.positionDiscontinuityStream, (d) {
      if (d.reason == PositionDiscontinuityReason.autoAdvance && d.previousEvent.currentIndex == d.event.currentIndex) _report();
    });
    // Count real listening time, so skipped tracks are not "plays".
    _tick = Timer.periodic(const Duration(milliseconds: 250), (_) => _onTick());
    // Kinoko Connect: tell the user's other devices what plays here, and do what they ask.
    listen(ServerEvents.instance.stream, _onRemote);
    _stateTimer = Timer.periodic(const Duration(seconds: 10), (_) {
      if (_player.playing) _reportState();
    });
    Net.changed.addListener(_onNetwork);
    AudioSession.instance.then((session) async {
      await session.configure(const AudioSessionConfiguration.music());
      listen(session.becomingNoisyEventStream, (_) => pause());
      listen(session.interruptionEventStream, (e) => onInterruption(e.begin, e.type));
    }).catchError((Object _) {});
  }

  List<Track> get tracks => [for (final e in _queue.items) e.track];
  List<QueueEntry> get entries => _queue.items;
  Track? get current => _queue.current?.track;
  Stream<Duration> get positionStream => _player.positionStream;
  Duration get position => _recovering || _gaveUp ? _lastPosition : _player.position;
  int? get currentIndex => _queue.isEmpty ? null : _queue.index;
  bool get shuffling => _shuffle;
  LoopMode get loopMode => _loop;
  @visibleForTesting
  AudioPlayer get player => _player;

  // ---------------------------------------------------------------- queue
  /// Finds a playable address for every entry: the copy on the device, or a
  /// link from the server. Returns the entries that neither of them has.
  Future<Set<QueueEntry>> _link(List<QueueEntry> list) async {
    final remote = <int>{};
    for (final e in list) {
      final path = MusicDownloads.instance.pathOf(e.track.id);
      if (path != null) {
        e.uri = Uri.file(path);
      } else {
        remote.add(e.track.id);
      }
    }
    if (remote.isEmpty) return const {};
    final ids = remote.toList(), urls = <int, Uri>{};
    for (var i = 0; i < ids.length; i += 1000) {
      final r = await api.post('/api/music/play', {'trackIds': ids.sublist(i, math.min(i + 1000, ids.length)), 'quality': MusicPrefs.quality, 'format': 'opus'});
      for (final x in listOf(r['items'])) {
        urls[(x['id'] as num).toInt()] = Uri.parse(api.abs(x['url'].toString())!);
      }
    }
    final gone = <QueueEntry>{};
    for (final e in list) {
      if (!remote.contains(e.track.id)) continue;
      final url = urls[e.track.id];
      url == null ? gone.add(e) : e.uri = url;
    }
    return gone;
  }

  /// Whether trying again later makes sense.
  static bool _unreachable(Object e) => e is ApiException && (e.status == 0 || e.status >= 500);
  static AudioSource _source(QueueEntry e) => AudioSource.uri(e.uri!, tag: e.uid);

  /// Replaces the queue and starts at [index]. With [exact] it is that song or
  /// nothing: tapping a song that is not available must not start another one.
  /// [shuffle] switches shuffling on or off; null keeps it as it is.
  Future<void> playTracks(List<Track> list, {int index = 0, Duration position = Duration.zero, bool autoplay = true, bool exact = false, bool? shuffle}) async {
    if (list.isEmpty) return;
    final wish = ++_wish;
    final entries = [for (final t in list) QueueEntry(t)];
    var at = shuffle == true ? math.Random().nextInt(list.length) : index.clamp(0, list.length - 1);
    try {
      await _link(entries);
    } on ApiException catch (e) {
      // Offline with part of the list on the device: play that part.
      if (wish != _wish) return;
      if (!_unreachable(e) || !entries.any((e) => e.local)) rethrow;
      if (exact && !entries[at].local) throw ApiException(0, 'Geen verbinding, en dit nummer staat niet op dit apparaat.');
    }
    if (wish != _wish) return;
    if (exact && entries[at].uri == null) throw ApiException(404, 'Dit nummer is niet (meer) beschikbaar.');
    final usable = [for (final e in entries) if (e.uri != null) e];
    if (usable.isEmpty) throw ApiException(404, 'Deze nummers zijn niet (meer) beschikbaar.');
    // The wished song, or the first one after it that can play.
    final start = entries.skip(at).where((e) => e.uri != null).firstOrNull ?? usable.first;
    if (start != entries[at]) position = Duration.zero;
    at = usable.indexOf(start);
    _report();
    _queue.set(usable, at);
    _account = Account.key;
    _quality = MusicPrefs.quality;
    if (shuffle != null) _shuffle = shuffle;
    if (_shuffle) _queue.shuffle();
    _plan = RecoveryPlan();
    _wantPlay = autoplay;
    _publishQueue();
    await _load(position, wish);
    if (autoplay) _save();
  }

  /// Gives the player the whole queue, at the current song.
  /// Returns false when that song does not play.
  Future<bool> _load(Duration position, int wish, {bool recover = true}) async {
    _cancelFade();
    _lastPosition = position;
    _gaveUp = false;
    if (recover) {
      _recovering = false;
      problem.value = null;
    }
    _trackChanged();
    _busy++;
    try {
      if (!_wantPlay && _player.playing) await _player.pause();
      if (wish != _wish) return true;
      await _player.setAudioSources([for (final e in _queue.items) _source(e)], initialIndex: _queue.index, initialPosition: position);
    } on PlayerInterruptedException {
      return true; // something else was asked for meanwhile
    } catch (_) {
      if (wish != _wish) return true;
      if (recover) unawaited(_recover());
      return false;
    } finally {
      await _settled();
    }
    if (wish == _wish && _wantPlay) _start();
    return true;
  }

  /// The player's own list has been changed; its events about that come first.
  Future<void> _settled() async {
    await Future<void>.delayed(Duration.zero);
    _busy--;
    _follow();
  }

  /// just_audio completes play() only when playing ends; failures arrive through errorStream.
  void _start() => unawaited(_player.play().catchError((Object _) {}));

  Future<void> _edit(Future<void> Function() change) async {
    // A fade into a song that is no longer the next one makes no sense.
    final n = _queue.nextIndex(loop: _loop == LoopMode.all);
    if (_fadeTo != _queue.current?.uid && _fadeTo != (n == null ? null : _queue[n].uid)) _cancelFade();
    _publishQueue();
    _busy++;
    try {
      await change();
    } catch (_) {
      // The list on the native side could not follow: hand it over again.
      unawaited(_load(position, ++_wish));
    } finally {
      await _settled();
    }
    _save();
  }

  Future<void> playNext(Track t) => _add([t], next: true);
  Future<void> playAllNext(List<Track> list) => _add(list, next: true);
  Future<void> addToQueue(List<Track> list) => _add(list);

  Future<void> _add(List<Track> list, {bool next = false}) async {
    if (_queue.isEmpty) return playTracks(list);
    final account = Account.key, entries = [for (final t in list) QueueEntry(t)];
    try {
      await _link(entries);
    } on ApiException catch (e) {
      if (!_unreachable(e) || !entries.any((e) => e.local)) rethrow;
    }
    if (account != Account.key) return;
    final usable = [for (final e in entries) if (e.uri != null) e];
    if (usable.isEmpty) throw ApiException(404, 'Dit nummer is niet (meer) beschikbaar.');
    if (_queue.isEmpty) return playTracks(list);
    if (next) {
      final at = _queue.insertNext(usable);
      await _edit(() => _player.insertAudioSources(at, [for (final e in usable) _source(e)]));
    } else {
      _queue.append(usable);
      await _edit(() => _player.addAudioSources([for (final e in usable) _source(e)]));
    }
  }

  @override
  Future<void> removeQueueItemAt(int index) async {
    if (index < 0 || index >= _queue.length) return;
    if (_queue.length == 1) return clear();
    final wasCurrent = index == _queue.index;
    _queue.removeAt(index);
    if (wasCurrent) {
      _publishQueue();
      await _load(Duration.zero, ++_wish);
      _save();
    } else {
      await _edit(() => _player.removeAudioSourceAt(index));
    }
  }

  Future<void> moveQueueItem(int from, int to) async {
    if (from < 0 || from >= _queue.length) return;
    to = to.clamp(0, _queue.length - 1);
    if (from == to) return;
    _queue.move(from, to);
    await _edit(() => _player.moveAudioSource(from, to));
  }

  /// Everything around the current song is laid out anew; the song itself plays on.
  Future<void> _relay(int was) => _edit(() async {
        final i = _queue.index, all = _queue.items, n = all.length;
        if (was + 1 < n) await _player.removeAudioSourceRange(was + 1, n);
        if (was > 0) await _player.removeAudioSourceRange(0, was);
        if (i + 1 < n) await _player.addAudioSources([for (final e in all.skip(i + 1)) _source(e)]);
        if (i > 0) await _player.insertAudioSources(0, [for (final e in all.take(i)) _source(e)]);
      });

  void _publishQueue() {
    queue.add([for (final e in _queue.items) e.track.toMediaItem().copyWith(artUri: CarLibrary.art(e.track.cover))]);
    _broadcast();
  }

  /// Remembers the queue on the server, so it is there again next time and on other devices.
  void _save() {
    _saveTimer?.cancel();
    _saveTimer = Timer(const Duration(seconds: 2), _saveNow);
  }

  Future<void> _saveNow() async {
    _saveTimer?.cancel();
    _saveTimer = null;
    if (!api.signedIn || _queue.isEmpty) return;
    // The server keeps 2000 songs: of a longer queue the part around the current one.
    final from = _queue.length <= 2000 ? 0 : (_queue.index - 200).clamp(0, _queue.length - 2000);
    try {
      await api.put('/api/music/queue', {'trackIds': [for (final e in _queue.items.skip(from).take(2000)) e.track.id], 'index': _queue.index - from, 'position': position.inMilliseconds / 1000});
    } catch (_) {
      // Saved again at the next change.
    }
  }

  /// The queue of a session that ended by itself, for when the same person signs in again.
  ({String account, List<Track> tracks, int index, Duration position})? _kept;
  String _account = '';

  /// Brings back the queue from last time, paused.
  Future<void> restore() => _restoring ??= _restore().whenComplete(() => _restoring = null);
  Future<void>? _restoring;
  Future<void> _restore() async {
    unawaited(PlayLog.instance.flush());
    if (!_queue.isEmpty || !api.signedIn) return;
    final wish = _wish, account = Account.key, kept = _kept;
    _kept = null;
    try {
      if (kept != null && kept.account == account) return await playTracks(kept.tracks, index: kept.index, position: kept.position, autoplay: false, shuffle: false);
      final q = await musicGet('/api/music/queue');
      // The user (or the car) started something in the meantime: that stays.
      if (wish != _wish || account != Account.key) return;
      await playTracks(tracksOf(q['items']), index: (q['index'] as num?)?.toInt() ?? 0, position: Duration(milliseconds: (numOf(q['position']) * 1000).round()), autoplay: false);
    } catch (_) {
      // No queue to restore; the app simply starts empty.
    }
  }

  // ---------------------------------------------------------------- playback
  @override
  Future<void> play() async {
    _interrupted = false;
    // The play button of a headset or the car, right after the app was started for it.
    if (_queue.isEmpty) await restore();
    if (_queue.isEmpty) return;
    _wantPlay = true;
    if (_recovering) return _retryNow();
    if (_gaveUp) {
      _gaveUp = false;
      _plan = RecoveryPlan();
      return unawaited(_recover());
    }
    if (_busy > 0 && _player.processingState != ProcessingState.ready) return; // starts when loaded
    _start();
  }

  @override
  Future<void> pause() async {
    _interrupted = false;
    _wantPlay = false;
    _cancelFade();
    await _player.pause();
    _broadcast();
    _save();
  }

  @override
  Future<void> seek(Duration position) async {
    _cancelFade();
    if (_queue.isEmpty) return;
    _lastPosition = position;
    // just_audio drops a seek while it is loading or without a source.
    if (_recovering || _gaveUp || _player.processingState == ProcessingState.loading) return _jump(_queue.index, position);
    await _player.seek(position);
    _save();
  }

  Future<void> _jump(int index, [Duration position = Duration.zero]) async {
    if (_queue.isEmpty) return;
    _cancelFade();
    final ready = !_recovering && !_gaveUp && _busy == 0 && _player.processingState != ProcessingState.loading;
    final wish = ++_wish;
    _queue.index = index;
    if (!ready) {
      _retryNow(); // whoever is waiting sees that the wish changed
      await _load(position, wish);
      return;
    }
    _lastPosition = position;
    _trackChanged();
    _busy++;
    try {
      await _player.seek(position, index: _queue.index);
    } catch (_) {
      // Reported through errorStream.
    } finally {
      await _settled();
    }
  }

  @override
  Future<void> skipToQueueItem(int index) async {
    if (index < 0 || index >= _queue.length) return;
    _wantPlay = true;
    await _jump(index);
    if (_wantPlay && !_recovering && !_gaveUp) _start();
  }

  @override
  Future<void> skipToNext() async {
    final n = _queue.nextIndex(loop: _loop != LoopMode.off);
    if (n != null) await _jump(n);
  }

  @override
  Future<void> skipToPrevious() async {
    // Like every player: back first restarts the track, twice goes to the one before.
    final p = _queue.previousIndex(loop: _loop != LoopMode.off);
    if (position > const Duration(seconds: 4) || p == null) return seek(Duration.zero);
    await _jump(p);
  }

  @override
  Future<void> stop() async {
    _wish++;
    _wantPlay = false;
    _retryNow();
    _recovering = false;
    problem.value = null;
    _cancelFade();
    _report();
    unawaited(_saveNow());
    await _player.stop();
    return super.stop();
  }

  /// Swiped away from the recent apps: music plays on, silence does not need a service.
  @override
  Future<void> onTaskRemoved() async {
    if (!_player.playing) await stop();
  }

  @override
  Future<void> setShuffleMode(AudioServiceShuffleMode shuffleMode) async {
    final on = shuffleMode != AudioServiceShuffleMode.none;
    if (on == _shuffle) return;
    _shuffle = on;
    if (_queue.isEmpty) return _broadcast();
    final was = _queue.index;
    on ? _queue.shuffle() : _queue.unshuffle();
    await _relay(was);
  }

  @override
  Future<void> setRepeatMode(AudioServiceRepeatMode repeatMode) async {
    _loop = switch (repeatMode) {
      AudioServiceRepeatMode.one => LoopMode.one,
      AudioServiceRepeatMode.all || AudioServiceRepeatMode.group => LoopMode.all,
      AudioServiceRepeatMode.none => LoopMode.off,
    };
    _cancelFade();
    _broadcast();
    await _player.setLoopMode(_loop);
  }

  // ---------------------------------------------------------------- following the player
  void _onEvent() {
    _follow();
    _broadcast();
  }

  /// The player moved on to the next song by itself.
  void _follow() {
    if (_busy > 0 || _recovering || _gaveUp || _queue.isEmpty) return;
    final e = _player.playbackEvent, i = e.currentIndex;
    if (i == null || i == _queue.index || i >= _queue.length || e.processingState == ProcessingState.idle || e.processingState == ProcessingState.loading) return;
    _queue.index = i;
    _trackChanged();
    _save();
  }

  /// Another song is the current one. Runs once per song, however often the player reports.
  void _trackChanged() {
    final e = _queue.current;
    if (e == null) return;
    if (e.uid != _playingUid) {
      _report();
      _playingUid = e.uid;
      _playing = e.track;
      mediaItem.add(e.track.toMediaItem());
    }
    if (_fadeTo != null && _fadeTo == e.uid) {
      _handOver(e.track);
    } else {
      _cancelFade();
      _applyVolume();
    }
    _broadcast();
    _reportState();
    if (_queue.index >= _queue.length - 1) _continueWithRadio();
  }

  void _onTick() {
    if (!_player.playing || _player.processingState != ProcessingState.ready || _busy > 0) return;
    _listened += 0.25;
    _heard = PlayLog.instance.now();
    _lastPosition = _player.position;
    if ((_steady += 0.25) >= 20) {
      _steady = 0;
      _plan.playedWell();
    }
    _maybeCrossfade();
  }

  Future<void> _onFinished() async {
    if (_queue.isEmpty || _recovering || _loop != LoopMode.off) return;
    _report();
    final wish = _wish, next = _queue.length;
    // Similar music may still be on its way.
    await _continueWithRadio();
    if (wish != _wish) return;
    if (_wantPlay && _queue.length > next) {
      await _jump(next);
      if (_wantPlay) _start();
      return;
    }
    _wantPlay = false;
    await _player.pause();
    if (wish == _wish) await _jump(0);
  }

  // ---------------------------------------------------------------- recovery
  /// Playing failed: the link of a day ran out, the server restarted, the
  /// network is gone, or the file is broken. Keeps the queue and the spot.
  Future<void> _recover() async {
    if (_recovering || _gaveUp || _queue.isEmpty) return;
    _recovering = true;
    _cancelFade();
    _steady = 0;
    final wish = _wish;
    bool mine() => wish == _wish && !_queue.isEmpty;
    // A failure while the server answers says something about the song; look there first.
    var suspect = true;
    _broadcast();
    while (mine()) {
      var reached = false, missing = const <QueueEntry>{};
      try {
        missing = await _link(_queue.items);
        reached = true;
      } on ApiException catch (e) {
        if (!mine()) return;
        if (!_unreachable(e)) return _giveUp(e.message);
        reached = _queue.current!.local && suspect;
      }
      if (!mine()) return;
      if (reached) {
        _plan.online();
        _quality = MusicPrefs.quality;
        final gone = missing.contains(_queue.current);
        if (suspect || gone) {
          final step = gone ? RecoveryStep.skip : _plan.failed(_queue.current!.uid, _lastPosition);
          if (step != RecoveryStep.retry) {
            final next = _queue.items.indexWhere((e) => !missing.contains(e), _queue.index + 1);
            if (step == RecoveryStep.stop || next < 0) return _giveUp('Dit nummer kan niet worden afgespeeld.');
            _queue.index = next;
            _lastPosition = Duration.zero;
          }
        }
        // Songs the server no longer has leave the queue.
        for (var i = _queue.length - 1; i >= 0; i--) {
          if (missing.contains(_queue[i])) _queue.removeAt(i);
        }
        _publishQueue();
        final ok = await _load(_lastPosition, wish, recover: false);
        if (!mine()) return;
        if (ok) {
          _recovering = false;
          problem.value = null;
          _broadcast();
          return;
        }
        suspect = true;
        continue;
      }
      suspect = false;
      problem.value = 'Geen verbinding. Kinoko probeert het opnieuw…';
      final wait = _plan.offline();
      if (wait == null) return _giveUp('Geen verbinding met de server. Tik op afspelen om het opnieuw te proberen.');
      // Rather something from the device than silence.
      if (_plan.waited > 3 && _wantPlay) {
        final next = _queue.items.indexWhere((e) => e.local, _queue.index + 1);
        if (next >= 0) {
          _queue.index = next;
          _lastPosition = Duration.zero;
          if (await _load(Duration.zero, wish, recover: false) && mine()) {
            _recovering = false;
            problem.value = null;
            _broadcast();
            return;
          }
          if (!mine()) return;
        }
      }
      _broadcast();
      final poke = _poke = Completer<void>();
      await Future.any([poke.future, Future<void>.delayed(wait)]);
    }
  }

  void _giveUp(String message) {
    _recovering = false;
    _gaveUp = true;
    _wantPlay = false;
    problem.value = message;
    _player.pause().ignore();
    _broadcast();
  }

  void _retryNow() {
    final p = _poke;
    _poke = null;
    if (p != null && !p.isCompleted) p.complete();
  }

  /// Wifi or mobile came, went or changed.
  void _onNetwork() {
    unawaited(PlayLog.instance.flush());
    if (_recovering) return _retryNow();
    // The songs still to come were asked for in the quality of the other network.
    _qualityTimer?.cancel();
    _qualityTimer = Timer(const Duration(seconds: 4), _refreshAhead);
  }

  late String _quality = MusicPrefs.quality;
  Future<void> _refreshAhead() async {
    final q = MusicPrefs.quality, wish = _wish;
    if (q == _quality || _queue.isEmpty || _recovering || _gaveUp || _busy > 0) return;
    final ahead = [for (final e in _queue.items.skip(_queue.index + 1)) if (!e.local) e];
    if (ahead.isEmpty) return;
    final fresh = [for (final e in ahead) QueueEntry(e.track)];
    try {
      await _link(fresh);
    } catch (_) {
      return; // the old links still work
    }
    if (wish != _wish || _busy > 0 || _recovering) return;
    _quality = q;
    for (var i = 0; i < ahead.length; i++) {
      if (fresh[i].uri != null) ahead[i].uri = fresh[i].uri;
    }
    await _relay(_queue.index);
  }

  // ---------------------------------------------------------------- audio focus
  bool _interrupted = false;
  double _duck = 1;

  /// A call or another player takes the sound, or a voice wants to be heard over it.
  Future<void> onInterruption(bool begin, AudioInterruptionType type) async {
    switch ((begin, type)) {
      case (true, AudioInterruptionType.duck):
        _duck = 0.3;
        _applyVolume();
      case (false, AudioInterruptionType.duck):
        _duck = 1;
        _applyVolume();
      case (true, _):
        final was = _wantPlay && !_gaveUp;
        await pause();
        // Another music app (unknown) keeps the sound; after a call we carry on.
        _interrupted = was && type == AudioInterruptionType.pause;
      case (false, _):
        if (_interrupted && type == AudioInterruptionType.pause) await play();
        _interrupted = false;
    }
  }

  // ---------------------------------------------------------------- volume, crossfade
  // Crossfade: a second player starts the next track underneath the end of this one.
  final _fader = AudioPlayer(handleInterruptions: false, handleAudioSessionActivation: false);
  Timer? _fadeTimer;
  int? _fadeTo;
  int _fade = 0;

  /// Volume levelling from ReplayGain: every track (or album) at about the same loudness.
  /// A player cannot go above full volume, so tracks that would need a boost stay as they are.
  static double level(Track? t) {
    final mode = MusicPrefs.normalize;
    if (t == null || mode == 'off') return 1;
    final gain = mode == 'album' ? (t.gainAlbum ?? t.gainTrack) : (t.gainTrack ?? t.gainAlbum);
    if (gain == null) return 1;
    return math.pow(10, gain / 20).toDouble().clamp(0.05, 1.0);
  }

  double _remoteVolume = 1;
  double _volumeOf(Track? t) => level(t) * _remoteVolume * _duck;
  void _applyVolume() {
    if (_fadeTimer == null) _player.setVolume(_volumeOf(current)).ignore(); // set again when the next source loads
  }

  /// A setting such as volume levelling changed.
  void refreshVolume() => _applyVolume();

  /// Called a few times a second: near the end of a track, start fading into the next.
  void _maybeCrossfade() {
    final seconds = MusicPrefs.crossfade;
    if (seconds <= 0 || _fadeTo != null || _loop == LoopMode.one) return;
    final d = _player.duration, n = _queue.nextIndex(loop: _loop == LoopMode.all);
    if (d == null || n == null || n == _queue.index) return;
    final left = d - _player.position;
    if (left > Duration(seconds: seconds) || left < const Duration(milliseconds: 800) || d < Duration(seconds: seconds * 3)) return;
    final a = _queue.current!.track, next = _queue[n], b = next.track;
    // Consecutive tracks of one album belong together (live albums, classical): those stay gapless.
    if (b.follows(a)) return;
    _fadeTo = next.uid;
    _startFade(a, next);
  }

  Future<void> _startFade(Track a, QueueEntry next) async {
    final fade = ++_fade;
    try {
      await _fader.setVolume(0);
      await _fader.setAudioSource(AudioSource.uri(next.uri!));
      if (fade != _fade) return; // cancelled while loading
      unawaited(_fader.play().catchError((Object _) {}));
    } catch (_) {
      if (fade == _fade) _cancelFade();
      return;
    }
    // Loading took a moment: fade over what is left now, or it would be cut off.
    final started = DateTime.now(), total = math.max(1, ((_player.duration ?? Duration.zero) - _player.position).inMilliseconds);
    _fadeTimer?.cancel();
    _fadeTimer = Timer.periodic(const Duration(milliseconds: 80), (_) {
      final k = (DateTime.now().difference(started).inMilliseconds / total).clamp(0.0, 1.0);
      _player.setVolume(_volumeOf(a) * (1 - k)).ignore();
      _fader.setVolume(_volumeOf(next.track) * k).ignore();
    });
  }

  /// The main player has moved on to the track the fader is already playing: jump to the same spot and take over.
  Future<void> _handOver(Track t) async {
    final fade = _fade;
    if (_fadeTimer == null || _fader.processingState != ProcessingState.ready) return _cancelFade(); // the fader never got going
    _fadeTimer?.cancel();
    try {
      await _player.setVolume(0);
      await _fader.setVolume(_volumeOf(t));
      // The jump itself takes time (buffering), so check where the fader is by then.
      var lead = const Duration(milliseconds: 120);
      for (var i = 0; i < 3; i++) {
        await _player.seek(_fader.position + lead);
        if (fade != _fade) return;
        final behind = _fader.position - _player.position;
        if (behind.abs() < const Duration(milliseconds: 150)) break;
        lead += behind;
      }
    } catch (_) {
      // Then it carries on from where the main player is.
    }
    if (fade == _fade) _cancelFade();
  }

  void _cancelFade() {
    if (_fadeTo == null && _fadeTimer == null) return;
    _fade++;
    _fadeTimer?.cancel();
    _fadeTimer = null;
    _fadeTo = null;
    _applyVolume();
    _fader.stop().ignore();
  }

  // ---------------------------------------------------------------- radio
  /// Replaces the queue with music that goes with the given track, artist or album.
  Future<void> startRadio({Track? track, int? artistId, int? albumId}) async {
    final q = track != null ? 'track=${track.id}' : artistId != null ? 'artist=$artistId' : 'album=$albumId';
    final wish = _wish;
    final more = tracksOf((await musicGet('/api/music/radio?$q&limit=40'))['items']);
    if (wish != _wish) return;
    final list = [if (track != null) track, ...more.where((t) => t.id != track?.id)];
    if (list.isEmpty) throw ApiException(404, 'Hier is geen radio voor te maken.');
    await playTracks(list, shuffle: false);
  }

  /// The last track of the queue has started: line up similar music behind it.
  Future<void>? _radio;
  Future<void> _continueWithRadio() => _radio ??= _fetchRadio().whenComplete(() => _radio = null);
  Future<void> _fetchRadio() async {
    if (!MusicPrefs.autoplay || _queue.isEmpty || !_wantPlay || _loop != LoopMode.off || !api.signedIn) return;
    final wish = _wish;
    try {
      final ids = [for (final e in _queue.items.reversed) e.track.id];
      // Only the most recent ones: the whole of a long queue does not fit in an address.
      final r = await musicGet('/api/music/radio?track=${ids.take(5).join(',')}&exclude=${ids.take(300).join(',')}&limit=20');
      final more = tracksOf(r['items']);
      if (more.isNotEmpty && wish == _wish && _queue.index >= _queue.length - 1) await addToQueue(more);
    } catch (_) {
      // No radio (offline, or nothing similar): the queue simply ends.
    }
  }

  // ---------------------------------------------------------------- Kinoko Connect
  int _widgetTurn = 0;

  /// The home-screen widget shows what plays, with the cover from the on-disk cache.
  Future<void> _updateWidget() async {
    final t = current, turn = ++_widgetTurn;
    final cover = t?.cover == null ? null : await CoverCache.get(api.abs(t!.cover)!);
    if (turn != _widgetTurn) return;
    await HomeWidget.update({'title': t?.title ?? '', 'subtitle': t?.artist ?? '', 'playing': playbackState.value.playing ? '1' : '0', 'cover': cover?.path ?? ''});
  }

  void _reportState() {
    unawaited(_updateWidget());
    final t = current;
    ServerEvents.instance.send({
      't': 'player',
      'state': {'trackId': t?.id, 'title': t?.title ?? '', 'artist': t?.artist ?? '', 'cover': t?.cover, 'playing': _player.playing, 'position': position.inMilliseconds / 1000, 'duration': t?.duration ?? 0},
    });
  }

  Future<void> _onRemote(Json m) async {
    if (m['t'] == 'hello') unawaited(PlayLog.instance.flush()); // the server can be reached (again)
    if (m['t'] != 'control') return;
    try {
      switch (m['cmd']) {
        case 'play':
          await play();
        case 'pause':
          await pause();
        case 'next':
          await skipToNext();
        case 'previous':
          await skipToPrevious();
        case 'seek':
          await seek(Duration(milliseconds: (numOf(m['position']) * 1000).round()));
        case 'volume':
          _remoteVolume = numOf(m['volume']).clamp(0.0, 1.0);
          _applyVolume();
        case 'load':
          await playTracks(tracksOf(m['items']), index: (m['index'] as num?)?.toInt() ?? 0, position: Duration(milliseconds: (numOf(m['position']) * 1000).round()), autoplay: m['play'] != false, shuffle: false);
      }
    } catch (_) {
      // A command that cannot be carried out here is dropped.
    }
    _reportState();
  }

  /// Tells the server how long the previous track was really listened to.
  void _report() {
    final id = _playing?.id, seconds = _listened;
    _listened = 0;
    // Of the account the music was started with, also when its session just ended.
    final account = _account.isNotEmpty ? _account : Account.key;
    if (id == null || seconds < 5 || account.isEmpty) return;
    PlayLog.instance.add(account: account, trackId: id, seconds: seconds, ended: _heard);
  }

  /// What the system is told. A failure is not "idle": that would end the
  /// foreground service, and with it any chance to recover in the background.
  AudioProcessingState get _systemState {
    if (_queue.isEmpty) return AudioProcessingState.idle;
    if (_gaveUp) return AudioProcessingState.error;
    if (_recovering || _wantPlay && _player.playbackEvent.errorCode != null) return AudioProcessingState.buffering;
    return switch (_player.processingState) {
      ProcessingState.idle => _busy > 0 ? AudioProcessingState.loading : AudioProcessingState.idle,
      ProcessingState.loading => AudioProcessingState.loading,
      ProcessingState.buffering => AudioProcessingState.buffering,
      ProcessingState.ready => AudioProcessingState.ready,
      ProcessingState.completed => AudioProcessingState.completed,
    };
  }

  void _broadcast() {
    final playing = !_gaveUp && (_player.playing || _wantPlay && (_recovering || _busy > 0)) && !_queue.isEmpty;
    playbackState.add(PlaybackState(
      controls: [MediaControl.skipToPrevious, if (playing) MediaControl.pause else MediaControl.play, MediaControl.skipToNext],
      systemActions: const {MediaAction.seek, MediaAction.seekForward, MediaAction.seekBackward, MediaAction.skipToQueueItem, MediaAction.playFromMediaId, MediaAction.playFromSearch, MediaAction.setShuffleMode, MediaAction.setRepeatMode},
      androidCompactActionIndices: const [0, 1, 2],
      processingState: _systemState,
      playing: playing,
      updatePosition: position,
      bufferedPosition: _player.bufferedPosition,
      speed: _player.speed,
      errorMessage: _gaveUp ? problem.value : null,
      queueIndex: currentIndex,
      shuffleMode: _shuffle ? AudioServiceShuffleMode.all : AudioServiceShuffleMode.none,
      repeatMode: switch (_loop) { LoopMode.one => AudioServiceRepeatMode.one, LoopMode.all => AudioServiceRepeatMode.all, LoopMode.off => AudioServiceRepeatMode.none },
    ));
  }

  /// Signing out on purpose: note where we were, then forget everything.
  Future<void> clear() async {
    _report();
    if (_saveTimer != null || _player.playing) await _saveNow().timeout(const Duration(seconds: 3), onTimeout: () {});
    await forget();
    _kept = null;
  }

  /// The session is gone or another one: nothing of the old account may play on.
  Future<void> forget() async {
    _report();
    if (!_queue.isEmpty && _account.isNotEmpty) _kept = (account: _account, tracks: tracks, index: _queue.index, position: position);
    _wish++;
    _wantPlay = _interrupted = _shuffle = false;
    _retryNow();
    _recovering = _gaveUp = false;
    problem.value = null;
    _saveTimer?.cancel();
    _saveTimer = null;
    _qualityTimer?.cancel();
    _cancelFade();
    _remoteVolume = 1;
    _queue.clear();
    car.clear();
    _playing = null;
    _playingUid = null;
    _listened = 0;
    _lastPosition = Duration.zero;
    queue.add(const []);
    mediaItem.add(null);
    _broadcast();
    _reportState();
    _busy++;
    try {
      await _player.stop();
      await _player.clearAudioSources();
    } catch (_) {
      // Nothing was loaded.
    } finally {
      await _settled();
    }
  }

  /// Lets go of everything that runs by itself. The app never needs it (the
  /// service lives as long as the process); tests do.
  @visibleForTesting
  void disposePlayer() {
    _wish++;
    _retryNow();
    for (final s in _subs) {
      s.cancel();
    }
    Net.changed.removeListener(_onNetwork);
    for (final t in [_tick, _saveTimer, _stateTimer, _fadeTimer, _qualityTimer]) {
      t?.cancel();
    }
    PlayLog.instance.reset();
    _fader.stop();
    _player.stop();
  }

  // ---------------------------------------------------------------- Android Auto
  /// The car shows no messages of ours, only the error of the player.
  Future<void> _tryInCar(Future<void> Function() action) async {
    try {
      if (!api.signedIn) throw ApiException(401, 'Log eerst in met de app op je telefoon.');
      await action();
    } catch (e) {
      final message = e is ApiException ? e.message : 'Dit kan nu niet worden afgespeeld.';
      playbackState.add(playbackState.value.copyWith(processingState: AudioProcessingState.error, errorMessage: message));
      // The music that was playing is still there.
      if (!_queue.isEmpty) Timer(const Duration(seconds: 4), _broadcast);
    }
  }

  @override
  Future<List<MediaItem>> getChildren(String parentMediaId, [Map<String, dynamic>? options]) => car.children(parentMediaId, current: current);

  @override
  Future<void> playFromMediaId(String mediaId, [Map<String, dynamic>? extras]) => _tryInCar(() async {
        final found = await car.find(mediaId);
        if (found == null) throw ApiException(404, 'Dit nummer is niet (meer) beschikbaar.');
        await playTracks(found.$1, index: found.$2, exact: true);
      });

  /// "Speel … af": what the voice assistant heard, as text.
  @override
  Future<void> playFromSearch(String query, [Map<String, dynamic>? extras]) => _tryInCar(() async {
        final q = query.trim();
        // Nothing specific asked ("speel muziek"): carry on, or play what the user likes.
        if (q.isEmpty) {
          if (_queue.isEmpty) await restore();
          if (!_queue.isEmpty) return play();
          final liked = await car.tracksOfContext('likes');
          return liked.isNotEmpty ? playTracks(liked, shuffle: true) : playTracks(await car.tracksOfContext('recent'));
        }
        final r = await musicGet('/api/music/search?q=${Uri.encodeQueryComponent(q)}');
        final found = tracksOf(r['tracks']), albums = listOf(r['albums']), artists = listOf(r['artists']);
        bool named(List<Json> l, String k) => l.isNotEmpty && l.first[k].toString().toLowerCase() == q.toLowerCase();
        // An artist or album by name plays that; otherwise the best matching songs.
        final list = named(artists, 'name')
            ? await car.tracksOfContext('artist:${artists.first['id']}')
            : named(albums, 'title') || found.isEmpty && albums.isNotEmpty
                ? await car.tracksOfContext('album:${albums.first['id']}')
                : found.isEmpty && artists.isNotEmpty
                    ? await car.tracksOfContext('artist:${artists.first['id']}')
                    : found;
        if (list.isEmpty) throw ApiException(404, 'Niets gevonden voor "$q".');
        await playTracks(list);
      });

  @override
  Future<List<MediaItem>> search(String query, [Map<String, dynamic>? extras]) async {
    if (query.trim().length < 2) return const [];
    return car.children('search:${query.trim()}');
  }
}
