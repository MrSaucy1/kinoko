import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';

import '../core/api.dart';
import '../core/theme.dart';
import '../services/device.dart';
import '../services/downloads.dart';
import '../services/events.dart';
import '../services/player_prefs.dart';
import '../services/progress.dart';
import '../services/room.dart';
import '../services/seasons.dart';
import 'engine.dart';
import 'request.dart';
import 'tracks.dart';

enum PlayPhase {
  /// Opening for the first time, or something else.
  loading,
  ready,

  /// The connection dropped; trying again by itself.
  recovering,

  /// Gave up; [PlaybackController.error] says why and [PlaybackController.retry] tries again.
  failed,
}

/// Everything the player does, without any widgets: loading, recovering from a
/// lost connection, progress, the next episode, carrying audio, subtitles and
/// quality over, seeking and Watch Together. The screen only shows its state.
///
/// Position changes several times a second and has its own notifier;
/// listeners of the controller itself only hear about real changes.
class PlaybackController extends ChangeNotifier {
  PlaybackController(this.req, this.engine, {DateTime Function()? now, WatchRoom Function(String code, String? guest)? room})
      : _now = now ?? DateTime.now,
        _makeRoom = room ?? ((code, guest) => WatchRoom(code, guest: guest)),
        roomCode = req.roomCode;

  final PlayRequest req;
  final MediaEngine engine;
  final DateTime Function() _now;
  final WatchRoom Function(String code, String? guest) _makeRoom;

  /// Playback is over (or was ended): the screen should close.
  VoidCallback? onExit;

  /// The admin ended this stream.
  void Function(String message)? onStopped;
  void Function(String emoji)? onReaction;

  // ------------------------------------------------------------------ state
  PlayPhase phase = PlayPhase.loading;
  String? error;
  String title = '';
  String subtitle = '';
  Json? detail;
  Json? episode;
  List<Json> versions = [];
  int? fileId;
  String quality = 'original';

  /// The server's answer for what plays now.
  Json? source;
  bool playing = false;
  bool buffering = true;
  final position = ValueNotifier<Duration>(Duration.zero);
  final duration = ValueNotifier<Duration>(Duration.zero);

  /// Where a jump is going, until the picture is there; null when not seeking.
  final seekTarget = ValueNotifier<double?>(null);
  bool inIntro = false;
  bool upNext = false;

  /// The countdown to the next episode runs (it stands still while paused).
  bool upNextRunning = false;
  static const upNextDelay = Duration(seconds: 8);
  String? toast;
  int subOffsetMs = 0;
  String? serverSubLabel;
  WatchRoom? room;
  String? roomCode;

  bool _want = true; // the viewer wants it to play, whatever the network makes of it
  bool _upNextDismissed = false;
  Timer? _upNextTimer, _toastTimer, _tick, _reportTimer, _voteTick, _offsetSave, _recoverTimer, _seekTimer, _roomNext;
  final _subs = <StreamSubscription<dynamic>>[];
  bool _closed = false;

  // The source that is open now
  int _gen = 0;
  bool _opening = false, _sawReset = false, _openDone = false, _loaded = false, _fetching = false;
  bool _everLoaded = false, _ended = false, _stale = false, _suspect = false, _openedPlaying = false;
  double _at = 0;
  DateTime? _openedAt, _pausedAt, _seekSentAt;
  ({int title, int episode})? _target; // whose progress the position belongs to
  int _attempt = 0, _stall = 0, _sameSpot = 0;
  int _early = 0;
  double? _brokeAt, _playedFrom;
  String? _lastError;
  bool _relay = false;
  bool _tracksDone = false, _sameFile = false;
  AudioWish? _audioWish;
  SubWish? _subWish;
  int _audioIndex = 0;
  bool _forcedOn = false;

  /// Subtitles that are pictures are drawn into the film by the server, which
  /// has to convert it for that. Only when asked for: without [_burnSet] the
  /// server decides, and it adds forced lines only to what it converts anyway.
  bool _burnSet = false;
  int? _burnSub;

  /// The language of the pictures the viewer chose, for the next episode too.
  String? _burnLang;

  /// Ways to get this file here ('direct', 'remux') that did not work.
  final _avoid = <String>{};
  int _badOpens = 0; // the server had an answer, the player could not open it

  /// The answer whose session on the server still has to be ended.
  Json? _held;
  Future<void>? _loadingAhead;
  ({bool playing, double position, DateTime at})? _roomState;
  DateTime? _roomLoadAt;
  bool _startRoom = false;
  bool _seekSent = false;

  static const _delays = [1, 2, 4, 8, 15, 30, 30, 30, 30, 30];
  static const _tickSeconds = 2;

  /// mpv plays about anything and picks its own sound track, so the original
  /// comes first. What to remux only matters when that failed.
  static const _caps = {
    'v': 2,
    'audioTracks': true,
    'remux': {
      'vcodecs': ['h264', 'hevc', 'av1', 'vp9'],
      'acodecs': ['aac', 'mp3', 'ac3', 'eac3', 'flac', 'opus'],
    },
  };

  /// The server itself may wait for a place, or for a linked server.
  static const _playTimeout = Duration(seconds: 60);

  bool get isLive => req.channel != null;
  bool get isExtra => req.extra != null;
  bool get isOffline => req.offline != null;
  bool get isGuest => req.guest != null;
  bool get isShow => detail?['kind'] == 'show' && !isGuest && !isOffline;
  bool get wantsToPlay => _want;
  bool get direct => source?['mode'] == 'direct';

  /// The original picture in another wrapping.
  bool get remuxed => source?['method'] == 'remux';
  PlayerPrefs get prefs => PlayerPrefs.instance;

  /// Picture subtitles the server can draw into the film.
  List<Json> get pictureSubs => isExtra ? const [] : listOf(source?['burnSubs']);

  /// The one in the picture now, chosen or added by the server.
  int? get burnedSub => (source?['burnSub'] as num?)?.toInt();
  bool get pictureChosen => burnedSub != null && _burnLang != null;

  /// What is in the file and can be shown here. The player cannot draw pictures;
  /// a server that can offers them itself.
  List<MediaTrack> get embeddedSubs => [for (final t in engine.subtitleTracks) if (!t.picture || isExtra || source?['burnSubs'] is! List) t];

  /// Older servers send none; a single one is no choice.
  List<Json> get chapters {
    final l = listOf(source?['chapters']);
    return l.length > 1 ? l : const [];
  }

  Json? get chapter => chapters.where((c) => seconds >= numOf(c['start']) && seconds < numOf(c['end'])).firstOrNull;

  /// The account's limit rules out the original file.
  bool get limited => source?['limited'] == true;
  Json get markers => (source?['markers'] as Json?) ?? (req.offline?.meta['markers'] as Json?) ?? const {};
  Json? get currentVersion => versions.where((v) => v['fileId'] == fileId).firstOrNull ?? versions.firstOrNull;
  List<String> get qualities => [for (final q in strings(currentVersion?['qualities'])) if (q != 'original' || !limited) q];
  int get audioIndex => _audioIndex;

  /// Where the viewer is, or is going.
  double get seconds => seekTarget.value ?? position.value.inMilliseconds / 1000;
  double get _total => math.max(duration.value.inMilliseconds / 1000, numOf(source?['duration'] ?? req.offline?.meta['duration']));

  void _notify() {
    if (!_closed) notifyListeners();
  }

  // ---------------------------------------------------------------- starting
  Future<void> start() async {
    _subs.addAll([
      ServerEvents.instance.stream.listen((m) {
        if (m['t'] != 'stopped' || room != null || isOffline || _closed) return;
        _gen++; // whatever fails from here on is meant to
        _loaded = false;
        _recoverTimer?.cancel();
        engine.pause();
        onStopped?.call((m['message'] ?? 'De beheerder heeft deze stream gestopt.').toString());
      }),
      engine.position.listen(_onPosition),
      engine.duration.listen(_onDuration),
      engine.playing.listen((p) {
        if (p == playing) return;
        playing = p;
        _notify();
      }),
      engine.buffering.listen((b) {
        if (b == buffering) return;
        buffering = b;
        _notify();
      }),
      engine.completed.listen((done) {
        if (done) _onCompleted();
      }),
      engine.error.listen(_onError),
      engine.tracks.listen((_) => _applyTracks()),
    ]);
    _tick = Timer.periodic(const Duration(seconds: _tickSeconds), (_) => _onTick());
    _reportTimer = Timer.periodic(const Duration(seconds: 10), (_) {
      if (_want && playing) _report();
    });
    prefs.addListener(_onPrefs);
    unawaited(prefs.load());
    await _boot();
  }

  void _onPrefs() {
    if (_closed) return;
    engine.setSubtitleLook(prefs);
    if (_loaded && _tracksDone && prefs.forcedSubs != _forcedOn && _nothingChosen) _showForced();
    if (upNext && prefs.autoNext != upNextRunning && _want) prefs.autoNext ? _runUpNext() : _stopUpNext();
    _notify();
  }

  Future<void> _boot() async {
    phase = PlayPhase.loading;
    error = null;
    _notify();
    try {
      var at = req.resume ?? 0;
      if (isLive) {
        title = (req.channel!['name'] ?? '').toString();
        unawaited(_loadEpg());
      } else if (isExtra) {
        title = (req.extra!['name'] ?? '').toString();
        subtitle = (req.extra!['label'] ?? '').toString();
      } else if (isOffline) {
        final m = req.offline!.meta;
        title = (m['title'] ?? '').toString();
        subtitle = (m['subtitle'] ?? '').toString();
        at = req.resume ?? resumePosition(_localProgress());
      } else if (roomCode != null) {
        final info = await api.get('/api/watch/$roomCode');
        if (_closed) return;
        if (info['fileId'] == null && info['vote'] != null) {
          // Watch Night: the room starts with a vote; the film loads when it is decided.
          title = 'Watch Night';
          subtitle = 'Stem samen op de film';
          _want = false;
          phase = PlayPhase.ready;
          buffering = false;
          if (room == null) _connectRoom();
          return _notify();
        }
        _want = false;
        await _enterRoomFile(info);
      } else {
        if (detail == null) await _loadDetail(req.titleId!, req.episodeId, season: req.season);
        if (_closed) return;
        fileId ??= req.fileId ?? (versions.firstOrNull?['fileId'] as num?)?.toInt();
        if (fileId == null) {
          final why = unavailableMessage(detail!) ?? 'Er is geen afspeelbare versie van deze titel.';
          detail = null; // trying again looks whether it is back
          throw ApiException(404, why);
        }
        quality = req.quality ?? carryQuality(await QualityPrefs.current(), strings(currentVersion?['qualities']));
        at = req.resume ?? resumePosition((episode ?? detail)?['progress'] as Json?);
      }
      if (_closed) return;
      final loading = _load(at: at);
      if (roomCode != null && room == null) _connectRoom();
      await loading;
    } catch (e) {
      _fail(_words(e));
    }
  }

  /// What went wrong, for the viewer.
  static String _words(Object e) => e is ApiException && e.status == 503 && e.message.contains('(503)') ? 'De server is nu te druk om dit af te spelen. Probeer het zo opnieuw.' : '$e';

  Json? _localProgress() {
    final m = req.offline!.meta;
    final p = Progress.instance.find((m['titleId'] as num).toInt(), (m['episodeId'] as num?)?.toInt() ?? 0);
    return p == null ? null : {'position': p.position, 'duration': p.duration};
  }

  Json? _known(Object? episodeId) => [for (final s in listOf(detail?['seasons'])) ...listOf(s['episodes'])].where((e) => e['id'] == episodeId).firstOrNull;

  Future<void> _loadDetail(int titleId, int? episodeId, {int? season}) async {
    var d = await api.get(titlePath(titleId, season: season));
    if (episodeId != null && listOf(d['seasons']).any(seasonMissing) && !listOf(d['seasons']).any((s) => listOf(s['episodes']).any((e) => e['id'] == episodeId))) {
      d = await api.get('/api/titles/$titleId'); // not in the season we thought
    }
    detail = d;
    title = (d['title'] ?? '').toString();
    if (d['kind'] == 'show') {
      final want = episodeId ?? (d['nextUp'] as Json?)?['episodeId'];
      _setEpisode(_known(want) ?? [for (final s in listOf(d['seasons'])) ...listOf(s['episodes'])].firstOrNull);
    } else {
      versions = listOf(d['versions']);
      subtitle = d['year']?.toString() ?? '';
    }
  }

  void _setEpisode(Json? e) {
    episode = e;
    versions = listOf(e?['versions']);
    subtitle = e == null ? '' : 'S${e['season']} · A${e['episode']} — ${e['name']}';
  }

  Future<void> _loadEpg() async {
    try {
      final p = listOf((await api.get('/api/iptv/${req.channel!['id']}/epg'))['programs']);
      if (p.isEmpty) return;
      subtitle = 'Nu: ${p[0]['title']}${p.length > 1 ? ' · Straks: ${p[1]['title']}' : ''}';
      _notify();
    } catch (_) {
      // No guide for this channel.
    }
  }

  // ---------------------------------------------------------------- the source
  /// Asks for something playable. Links expire and conversions are cleaned up,
  /// so this happens again on every (re)load.
  Future<Json> _fetch(double at) async {
    if (isLive) return _relay ? await api.post('/api/iptv/${req.channel!['id']}/live', const {}) : {'url': req.channel!['url']};
    if (isExtra) return api.post('/api/extras/${req.extra!['id']}/play', {'caps': _caps, if (_avoid.isNotEmpty) 'avoid': _avoid.toList(), 'position': at}, timeout: _playTimeout);
    if (isOffline) return {'mode': 'direct', 'url': Downloads.instance.fileOf(req.offline!).uri.toString(), 'markers': req.offline!.meta['markers'], 'duration': req.offline!.meta['duration']};
    final langs = [for (final a in listOf(currentVersion?['audio'])) a['lang']?.toString()];
    final pick = pickAudio(langs, wish: _audioWish, prefLang: _prefAudio, sameFile: _sameFile);
    if (pick >= 0) {
      _audioIndex = (listOf(currentVersion?['audio'])[pick]['index'] as num?)?.toInt() ?? pick;
    } else if (!_sameFile) {
      _audioIndex = 0;
    }
    if (langs.isNotEmpty) _settleAudio(pick);
    // With the position the first piece made is the one that is needed.
    final from = roomCode != null && _roomState != null ? _roomPosition() : at;
    Future<Json> ask() {
      final body = {'fileId': fileId, 'quality': quality, 'audio': _audioIndex, 'caps': _caps, if (_avoid.isNotEmpty) 'avoid': _avoid.toList(), if (_burnSet) 'burnSub': _burnSub, 'position': from};
      return roomCode != null ? api.post('/api/watch/$roomCode/play', body, headers: {if (req.guest != null) 'x-guest': req.guest!}, timeout: _playTimeout) : api.post('/api/play', body, timeout: _playTimeout);
    }

    final gen = _gen, got = await ask();
    if (_burnLang == null || _burnSet || gen != _gen || _closed) return got;
    // Another file: the pictures in the language that was chosen, if it has them.
    final again = listOf(got['burnSubs']).where((s) => s['lang'] == _burnLang).firstOrNull;
    if (again == null) return got;
    _burnSet = true;
    _burnSub = (again['index'] as num).toInt();
    if (got['burnSub'] == _burnSub) return got;
    _release(got);
    return ask();
  }

  /// From now on the wish points at a track of the file that is open.
  void _settleAudio(int pick) {
    final w = _audioWish;
    if (w != null && !_sameFile) _audioWish = AudioWish(w.lang, pick);
    _sameFile = true;
  }

  /// Another file: only languages carry over, not places in the list.
  void _otherFile() {
    _sameFile = false;
    _avoid.clear();
    _badOpens = 0;
    _burnSet = false;
    _burnSub = null;
    final s = _subWish;
    if (s != null) _subWish = SubWish(s.lang);
  }

  String get _prefAudio => isShow ? ((detail!['prefs'] as Json?)?['audioLang'] ?? '').toString() : '';
  SubWish get _wantedSub {
    if (_subWish != null) return _subWish!;
    final pref = isShow ? ((detail!['prefs'] as Json?)?['subLang'] ?? '').toString() : '';
    if (pref == 'off') return SubWish.off;
    // A choice made for this series wins over the last one made anywhere.
    return SubWish(normLang(pref.isNotEmpty ? pref : api.prefs.getString('sub_lang')));
  }

  /// Opens the current file at [at]. With [swap] what plays now stays until the
  /// new one is there, and a failure leaves it alone.
  Future<void> _load({double at = 0, bool swap = false}) async {
    final gen = ++_gen;
    _recoverTimer?.cancel();
    _recoverTimer = null;
    if (!swap) {
      _leaveSource(at);
      _drop(); // its place on the server is free for what comes
    }
    _fetching = true;
    _notify();
    final Json next;
    try {
      next = await _fetch(swap ? seconds : at);
    } catch (_) {
      _badOpens = 0;
      if (gen != _gen || _closed) return; // no longer what the viewer wants
      _fetching = false;
      rethrow;
    }
    if (gen != _gen || _closed) return _release(next); // closed or changed meanwhile
    _fetching = false;
    if (swap) {
      at = seconds;
      _leaveSource(at);
    }
    final old = _held;
    source = _held = next;
    if (!direct && next['audioIndex'] is num) _audioIndex = (next['audioIndex'] as num).toInt();
    if (next['fileId'] is num) fileId = (next['fileId'] as num).toInt();
    duration.value = Duration(milliseconds: (numOf(next['duration']) * 1000).round());
    subOffsetMs = (next['subOffsetMs'] as num?)?.toInt() ?? 0;
    final shared = next['state'] as Json?;
    if (roomCode != null && shared != null) {
      _roomState = (playing: shared['playing'] == true, position: numOf(shared['position']), at: _now());
      at = _roomPosition();
      _at = at;
      position.value = _dur(at);
    }
    _opening = true;
    _openedPlaying = _want;
    _notify();
    try {
      await engine.open(api.abs(next['url'])!, start: _dur(at), play: _want);
    } finally {
      if (old != null && old['sessionId'] != next['sessionId']) _release(old);
    }
    if (gen != _gen) return;
    _openDone = true;
  }

  static Duration _dur(double s) => Duration(milliseconds: (s * 1000).round());

  /// From here on nothing the engine says is about what the viewer sees next.
  void _leaveSource(double at) {
    if (_loaded && playing) engine.pause();
    _loaded = _opening = _sawReset = _openDone = _suspect = _stale = _ended = _tracksDone = false;
    _target = null;
    _stall = _early = 0;
    _playedFrom = null;
    _at = at;
    position.value = _dur(at);
    _clearSeek();
    _hideUpNext();
    inIntro = false;
    buffering = true;
    if (phase != PlayPhase.recovering) phase = PlayPhase.loading;
    error = null;
  }

  /// Ends the session of what was open; once, whoever asks.
  void _drop() {
    final h = _held;
    _held = null;
    if (h != null) _release(h);
  }

  void _release(Json play) {
    final id = play['sessionId'];
    if (id != null) api.delete('/api/hls/$id').catchError((_) => <String, dynamic>{});
  }

  void _onDuration(Duration d) {
    if (_closed || !(_loaded || _opening)) return;
    if (d <= Duration.zero) {
      _sawReset = true; // the engine let go of the previous file
      return;
    }
    if (!_loaded) {
      if (!_sawReset && !_openDone) return; // still about the previous file
      duration.value = d;
      _onLoaded();
    } else {
      duration.value = d;
    }
  }

  void _onLoaded() {
    _loaded = true;
    _everLoaded = true;
    _opening = false;
    _openedAt = _now();
    _pausedAt = _want ? null : _now();
    _lastError = null;
    _badOpens = 0;
    phase = PlayPhase.ready;
    final m = req.offline?.meta;
    final t = detail?['id'] ?? m?['titleId'];
    if (t is num && !isLive && !isExtra && !isGuest) _target = (title: t.toInt(), episode: ((episode?['id'] ?? m?['episodeId'] ?? 0) as num).toInt());
    engine.setSubtitleDelay(subOffsetMs);
    engine.setSubtitleLook(prefs);
    _applyTracks();
    if (nextEpisode == null) unawaited(_loadAhead());
    final to = seekTarget.value;
    if (to != null) (to - _at).abs() > 1 ? _sendSeek() : _clearSeek();
    if (_startRoom && room != null) {
      _startRoom = false;
      play();
    } else if (roomCode != null && _roomState != null) {
      _followRoom();
    } else if (_want != _openedPlaying) {
      _want ? engine.play() : engine.pause();
    }
    _notify();
  }

  /// Audio and subtitles, once the tracks in the file are known.
  void _applyTracks() {
    if (!_loaded || _closed) return;
    final audio = engine.audioTracks, subs = engine.subtitleTracks;
    if (_tracksDone) return _notify();
    if (direct && audio.isNotEmpty) {
      final i = pickAudio([for (final t in audio) t.language], wish: _audioWish, prefLang: _prefAudio, sameFile: _sameFile);
      if (i >= 0 && audio[i].id != engine.audioId) engine.setAudio(audio[i].id);
      _settleAudio(i);
    }
    final pick = pictureChosen ? const SubPick() : pickSubtitle(_wantedSub, isOffline ? const [] : listOf(source?['subtitles']), embeddedSubs, sameFile: _sameFile);
    if (pick.server != null) {
      _showServerSub(pick.server!);
    } else if (pick.embedded != null) {
      serverSubLabel = null;
      _forcedOn = false;
      engine.setSubtitle(pick.embedded!.id);
    } else {
      _showForced();
    }
    // Until the track list is in, do this again when it arrives.
    if (audio.isNotEmpty || subs.isNotEmpty) _tracksDone = true;
    _notify();
  }

  bool get _nothingChosen => serverSubLabel == null && (engine.subtitleId == null || _forcedOn);

  /// No subtitles, except the lines for the foreign parts of a film when the
  /// viewer wants those. When they are in the picture already, that is enough.
  void _showForced() {
    serverSubLabel = null;
    final id = source?['forcedSub'];
    final s = !prefs.forcedSubs || id == null || source?['burnSub'] != null ? null : listOf(source?['subtitles']).where((s) => s['id'] == id).firstOrNull;
    _forcedOn = s != null;
    s == null ? engine.setSubtitle(null) : engine.addSubtitle(api.abs(s['url'])!, title: s['label']?.toString(), language: s['lang']?.toString());
  }

  // ---------------------------------------------------------------- events
  void _onPosition(Duration p) {
    if (_closed) return;
    if (!_loaded) {
      // A live channel has no duration; the first picture says it is there.
      // Elsewhere the duration does, so a last word about the previous file
      // cannot be mistaken for it; a few positions near the start also will do.
      if (!_opening || p <= Duration.zero) return;
      final near = (p.inMilliseconds / 1000 - _at).abs() < 30;
      if (isLive || _total <= 0 ? !(_sawReset || _openDone) : !(_openDone && near && ++_early > 8)) return;
      _onLoaded();
    }
    final s = p.inMilliseconds / 1000, target = seekTarget.value;
    if (target != null && _seekSent) {
      // Positions from before the jump are still coming in.
      if ((s - target).abs() > 3 && _now().difference(_seekSentAt!) < const Duration(seconds: 3)) return;
      _clearSeek();
    }
    if (p != position.value) {
      _stall = 0;
      _suspect = false;
      _playedFrom ??= s;
      if (s - _playedFrom! > 10) _attempt = 0; // it really plays again
    }
    position.value = p;
    _checkMarkers(s);
  }

  void _checkMarkers(double s) {
    final wasIntro = inIntro;
    final intro = markers['intro'] as Json?;
    inIntro = !isLive && intro != null && s >= numOf(intro['start']) && s < numOf(intro['end']) - 1;
    final wasNext = upNext;
    final total = _total, credits = _creditsAt ?? total - 20;
    if (s < credits - 2) {
      _hideUpNext();
      _upNextDismissed = false;
    } else if (!upNext && !_upNextDismissed && _want && total > 60 && s >= credits && nextEpisode != null) {
      upNext = true;
      _runUpNext();
    }
    if (wasIntro != inIntro || wasNext != upNext) _notify();
  }

  double? get _creditsAt {
    final at = numOf((markers['credits'] as Json?)?['start']);
    return at > 0 ? at : null;
  }

  /// With "start by itself" off the card is there, but waits.
  void _runUpNext() {
    _upNextTimer?.cancel();
    if (!prefs.autoNext) return;
    upNextRunning = true;
    _upNextTimer = Timer(upNextDelay, () => goNext(auto: true));
  }

  void _stopUpNext() {
    _upNextTimer?.cancel();
    upNextRunning = false;
  }

  void _hideUpNext() {
    _stopUpNext();
    upNext = false;
  }

  /// "Aftiteling bekijken".
  void dismissUpNext() {
    _hideUpNext();
    _upNextDismissed = true;
    _notify();
  }

  void _onCompleted() {
    if (!_loaded || _ended || _closed) return;
    if (isLive) return _recover('De zender viel weg.');
    final at = position.value.inMilliseconds / 1000;
    if (isRealEnd(position: at, duration: _total, credits: _creditsAt)) return _finish();
    if (isOffline) return _fail('Dit bestand stopt hier. Verwijder de download en haal hem opnieuw op.');
    // Stopping twice at the same spot is the file, not the network.
    _sameSpot = _brokeAt != null && (at - _brokeAt!).abs() < 3 ? _sameSpot + 1 : 0;
    _brokeAt = at;
    if (_sameSpot >= 2) {
      final own = duration.value.inMilliseconds / 1000;
      if (at >= _total * 0.92 || (own > 0 && at >= own - 15)) return _finish();
      if (_tryOtherWay()) return _recover('Het bestand stopt hier.');
      return _fail('De video stopt steeds op dit punt. Mogelijk is het bestand beschadigd.');
    }
    _recover('De verbinding viel weg.');
  }

  void _finish() async {
    _ended = true;
    _report(watched: true);
    if (nextEpisode == null && _seasonAhead != null) {
      final gen = _gen;
      await _loadAhead();
      if (gen != _gen || _closed) return;
    }
    if (nextEpisode == null) {
      onExit?.call();
    } else if (prefs.autoNext) {
      unawaited(goNext(auto: true));
    } else {
      _want = false; // the viewer decides
      _pausedAt = _now();
      upNext = true;
      _notify();
    }
  }

  /// The film cannot be shown the way it came: asks for the next one, original
  /// in another wrapping and then converted. False when there is none left, or
  /// for a server that does not say which way it chose.
  bool _tryOtherWay() {
    final way = source?['method'];
    if (isOffline || isLive || way is! String || way == 'transcode' || !_avoid.add(way)) return false;
    _attempt = _badOpens = _sameSpot = 0;
    _brokeAt = null;
    return true;
  }

  void _onError(String e) {
    if (_closed) return;
    if (_loaded) {
      _suspect = true; // often harmless; matters when the picture stops as well
      if (cannotPlay(e)) _lastError = e;
      return;
    }
    if (!_opening || !(_sawReset || _openDone)) return;
    _lastError = e;
    if (isLive && !_relay) return _useRelay();
    // Once may be the connection; the server did have an answer, so twice is the file.
    if (cannotPlay(e) || ++_badOpens >= 2) _tryOtherWay();
    _recover(e);
  }

  /// Second attempt for a channel: the server pulls it and hands us plain HLS.
  void _useRelay() {
    _relay = true;
    _opening = false;
    _load().catchError((Object e) => _fail('$e'));
  }

  void _onTick() {
    if (_closed || phase == PlayPhase.failed || _recoverTimer != null || _fetching) return;
    if (_ended || (_loaded && !_want)) {
      _stall = 0;
      return;
    }
    if (!_loaded && !_opening) return;
    _stall += _tickSeconds;
    if (isLive && !_loaded) {
      if (!_relay && _stall >= 10) return _useRelay();
      if (_relay && _stall >= 20 && !_everLoaded) return _fail('Deze zender geeft op dit moment geen beeld.');
    }
    if (isOffline || seekTarget.value != null && !_seekSent) return;
    // A conversion may take 45 seconds for one segment, so ask before giving up.
    if (_stall >= 70 || (_suspect && _stall >= 10)) {
      if (_lastError != null && cannotPlay(_lastError!)) _tryOtherWay();
      return _recover(_lastError ?? 'De verbinding viel weg.');
    }
    if (_loaded && _stall == 20) _probe();
  }

  /// Is the server there, and does it still know what we are watching?
  Future<void> _probe() async {
    final gen = _gen, url = source?['url'];
    try {
      await api.get(source?['mode'] == 'hls' && url is String && url.startsWith('/') ? url : '/api/info');
    } catch (e) {
      if (gen == _gen && _loaded && _stall >= 20) _recover(e is ApiException && e.status > 0 ? 'De stream is verlopen.' : 'Geen verbinding met de server.');
    }
  }

  /// Tries again at the same place, waiting longer every time.
  void _recover(String why) {
    if (_closed || _recoverTimer != null) return;
    if (isOffline) return _fail('Dit bestand kan niet worden afgespeeld. ($why)');
    final at = _loaded ? seconds : (seekTarget.value ?? _at);
    if (_attempt >= (_everLoaded ? _delays.length : 2)) {
      return _fail(_everLoaded ? 'De verbinding met de server komt niet terug.' : isLive ? 'Deze zender geeft op dit moment geen beeld.' : 'Afspelen lukt niet: $why');
    }
    _gen++;
    _leaveSource(at);
    phase = _everLoaded ? PlayPhase.recovering : PlayPhase.loading;
    _recoverTimer = Timer(Duration(seconds: _delays[_attempt++]), () async {
      _recoverTimer = null;
      await _attemptLoad(seekTarget.value ?? _at);
    });
    _notify();
  }

  void _fail(String message) {
    if (_closed) return;
    final at = _loaded ? seconds : _at;
    _recoverTimer?.cancel();
    _recoverTimer = null;
    _gen++;
    _leaveSource(at);
    buffering = false;
    phase = PlayPhase.failed;
    error = message;
    _notify();
  }

  /// "Opnieuw proberen".
  Future<void> retry() async {
    _attempt = _sameSpot = 0;
    _brokeAt = null;
    _relay = isLive && _relay && _everLoaded;
    if (!_everLoaded) return _boot();
    phase = PlayPhase.loading;
    await _attemptLoad(_at);
  }

  Future<void> _attemptLoad(double at) async {
    try {
      await _load(at: at);
    } catch (e) {
      _loadFailed(e);
    }
  }

  /// A refusal is final; anything else may just be the network. A full server
  /// (503) has waited for a place already, so then the viewer decides.
  void _loadFailed(Object e) {
    const forGood = [400, 401, 403, 404, 409, 503];
    e is ApiException && forGood.contains(e.status) ? _fail(_words(e)) : _recover('$e');
  }

  // ---------------------------------------------------------------- progress
  void _report({bool watched = false, bool paused = false}) {
    final t = _target;
    if (t == null || !_loaded || (seconds <= 0 && !watched)) return;
    Progress.instance.report(
      titleId: t.title,
      episodeId: t.episode,
      position: seconds,
      duration: _total,
      watched: watched,
      paused: paused && room == null && !isOffline,
      keep: isOffline,
      fileId: isOffline ? null : fileId,
    );
  }

  // ---------------------------------------------------------------- controls
  void togglePlay() => _want && phase != PlayPhase.failed ? pause() : play();

  void play() {
    if (phase == PlayPhase.failed) {
      _want = true;
      retry();
      return;
    }
    _want = true;
    final away = _pausedAt == null ? Duration.zero : _now().difference(_pausedAt!);
    _pausedAt = null;
    if (_loaded) {
      // Links last 12 hours. A conversion is there as long; but older servers
      // (which don't name the method) clean it up after 15 quiet minutes.
      final hls = source?['mode'] == 'hls' && source?['method'] == null;
      final old = _openedAt != null && _now().difference(_openedAt!) > const Duration(hours: 11);
      if (!isOffline && (_stale || (isLive && away > const Duration(minutes: 1)) || (hls && away > const Duration(minutes: 12)) || (!isLive && old))) {
        _attemptLoad(seconds);
      } else {
        engine.play();
      }
    }
    if (upNext && !upNextRunning) _runUpNext();
    _tellRoom((r) => r.play(seconds));
    _notify();
  }

  void pause() {
    _hold(tell: true);
  }

  void _hold({required bool tell}) {
    final was = _want;
    _want = false;
    if (was) _pausedAt = _now();
    if (_suspect) _stale = true;
    _upNextTimer?.cancel();
    upNextRunning = false;
    engine.pause();
    if (tell) _tellRoom((r) => r.pause(seconds));
    if (was) _report(paused: true);
    _notify();
  }

  void _tellRoom(bool Function(WatchRoom) say) {
    final r = room;
    if (r == null) return;
    if (say(r)) {
      _roomState = (playing: _want, position: seconds, at: _now());
    } else {
      flash('Geen verbinding met de kijksessie: dit geldt nu alleen voor jou.');
    }
  }

  /// The app went to the background: the picture is gone, so stop and remember where.
  void background() {
    if (_want) _hold(tell: false);
  }

  /// Back in front: in a room the others went on.
  void foreground() {
    if (room != null && _roomState != null) _followRoom();
  }

  /// Seconds back or forward from where the last press was going, so quick
  /// presses add up. The jump itself follows once the presses stop.
  void jump(double delta) => _aim(seconds + delta, const Duration(milliseconds: 450));
  void seekTo(double to) {
    _aim(to, null);
    commitSeek();
  }

  void _aim(double to, Duration? sendAfter) {
    if (isLive || _closed) return;
    final total = _total;
    seekTarget.value = total > 0 ? to.clamp(0.0, math.max(0.0, total - 1)).toDouble() : math.max(0.0, to);
    _seekSent = false;
    _seekTimer?.cancel();
    if (sendAfter != null) _seekTimer = Timer(sendAfter, commitSeek);
  }

  /// The key was let go: jump now.
  void commitSeek() {
    _seekTimer?.cancel();
    if (seekTarget.value == null || _seekSent) return;
    _sendSeek();
    _tellRoom((r) => r.seek(seconds));
    _checkMarkers(seconds);
  }

  void _sendSeek() {
    if (!_loaded) return; // done once the source is there
    _ended = false;
    _seekSent = true;
    _seekSentAt = _now();
    _stall = 0;
    _playedFrom = null;
    engine.seek(_dur(seekTarget.value!));
  }

  void _clearSeek() {
    _seekTimer?.cancel();
    _seekSent = false;
    seekTarget.value = null;
  }

  void skipIntro() {
    final intro = markers['intro'] as Json?;
    if (intro == null) return;
    seekTo(numOf(intro['end']));
    flash('Intro overgeslagen');
  }

  void flash(String text) {
    if (_closed) return;
    _toastTimer?.cancel();
    toast = text;
    _toastTimer = Timer(const Duration(milliseconds: 2400), () {
      toast = null;
      _notify();
    });
    _notify();
  }

  // ---------------------------------------------------------------- next episode
  /// The first one after this that can be played. One in the file that is on
  /// now ("S01E01-E02") was seen with it.
  Json? get nextEpisode {
    if (episode == null || isOffline) return null;
    var past = false;
    for (final s in listOf(detail?['seasons'])) {
      if (past && seasonMissing(s)) return null; // known after _loadAhead
      for (final e in listOf(s['episodes'])) {
        final files = listOf(e['versions']);
        if (past && files.isNotEmpty && !files.any((v) => v['fileId'] == fileId)) return e;
        if (e['id'] == episode!['id']) past = true;
      }
    }
    return null;
  }

  /// The season to fetch before it is known what comes next.
  Json? get _seasonAhead {
    if (episode == null || isOffline || nextEpisode != null) return null;
    final seasons = listOf(detail?['seasons']);
    final now = seasons.indexWhere((s) => listOf(s['episodes']).any((e) => e['id'] == episode!['id']));
    return now < 0 ? null : seasons.skip(now + 1).where(seasonMissing).firstOrNull;
  }

  Future<void> _loadAhead() => _loadingAhead ??= _fetchAhead().whenComplete(() => _loadingAhead = null);
  Future<void> _fetchAhead() async {
    try {
      for (var s = _seasonAhead; s != null && !_closed; s = _seasonAhead) {
        await loadSeason((detail!['id'] as num).toInt(), s);
      }
      _notify();
    } catch (_) {
      // Asked again at the end of the episode.
    }
  }

  /// [auto]: this one was finished. Skipping ahead by hand only counts it as
  /// watched when the credits are already rolling.
  Future<void> goNext({bool auto = false}) async {
    final next = nextEpisode;
    if (next == null || _closed) return;
    if (!_ended) _report(watched: auto || (_loaded && isRealEnd(position: seconds, duration: _total, credits: _creditsAt)));
    _hideUpNext();
    final version = listOf(next['versions']).first, id = (version['fileId'] as num).toInt();
    if (roomCode != null) {
      // Everyone, including us, follows the room's "load". At the end of an
      // episode one member asks for it; the others only if that one doesn't.
      final r = room;
      if (r == null) return;
      if (!auto || r.leader) {
        _tellRoom((r) => r.load(id));
      } else {
        final now = fileId;
        _roomNext?.cancel();
        _roomNext = Timer(const Duration(seconds: 5), () {
          if (!_closed && fileId == now) r.load(id);
        });
      }
      return;
    }
    _target = null; // the position still showing is not this episode's
    _otherFile();
    _setEpisode(next);
    fileId = id;
    quality = carryQuality(quality, strings(version['qualities']));
    _want = true;
    _upNextDismissed = false;
    await _attemptLoad(0);
  }

  // ---------------------------------------------------------------- choices
  Future<void> _swap(VoidCallback undo) async {
    try {
      await _load(swap: true);
    } catch (e) {
      undo();
      flash('$e');
    }
  }

  Future<void> setQuality(String q) {
    final was = quality;
    quality = q;
    if (q == 'original') _avoid.clear(); // asked for by hand: once more
    return _swap(() => quality = was);
  }

  Future<void> setVersion(int id) async {
    if (room != null) return _tellRoom((r) => r.load(id));
    final was = (fileId, quality, _sameFile, _audioWish, _subWish, _burnSet, _burnSub);
    fileId = id;
    _otherFile();
    quality = carryQuality(quality, strings(currentVersion?['qualities']));
    await _swap(() {
      fileId = was.$1;
      quality = was.$2;
      _sameFile = was.$3;
      _audioWish = was.$4;
      _subWish = was.$5;
      _burnSet = was.$6;
      _burnSub = was.$7;
    });
  }

  /// Audio straight from the file.
  void setAudioTrack(MediaTrack t) {
    final lang = normLang(t.language);
    _audioWish = AudioWish(lang, engine.audioTracks.indexWhere((x) => x.id == t.id));
    engine.setAudio(t.id);
    _savePref({'audioLang': lang});
  }

  /// Audio of a converted stream: the server has to start over with it.
  Future<void> setServerAudio(Json a) {
    final was = (_audioWish, _audioIndex);
    final lang = normLang(a['lang']);
    _audioWish = AudioWish(lang, listOf(currentVersion?['audio']).indexWhere((x) => x['index'] == a['index']));
    _sameFile = true;
    _savePref({'audioLang': lang});
    return _swap(() {
      _audioWish = was.$1;
      _audioIndex = was.$2;
    });
  }

  void subtitlesOff() {
    if (burnedSub != null) {
      _unburn(SubWish.off, 'off');
      return;
    }
    _burnLang = null;
    _showForced();
    _rememberSub(SubWish.off, 'off');
  }

  /// Pictures: the server starts over, with them in the film.
  Future<void> setPictureSub(Json s) => _burn((s['index'] as num).toInt(), (s['lang'] ?? 'und').toString(), null, () => api.prefs.setString('sub_lang', ''));

  /// The film without pictures in it, the usual way again, and [wish] over it.
  Future<void> _unburn(SubWish wish, String pref) => _burn(null, null, wish, () => _rememberSub(wish, pref));

  Future<void> _burn(int? index, String? lang, SubWish? wish, VoidCallback done) async {
    final was = (_burnSet, _burnSub, _burnLang, _subWish);
    _burnSet = true;
    _burnSub = index;
    _burnLang = lang;
    _subWish = wish;
    var ok = true;
    await _swap(() {
      ok = false;
      _burnSet = was.$1;
      _burnSub = was.$2;
      _burnLang = was.$3;
      _subWish = was.$4;
    });
    // Not when something else was chosen meanwhile.
    if (ok && !_closed && _burnSub == index && identical(_subWish, wish)) done();
  }

  void setEmbeddedSub(MediaTrack t) {
    _burnLang = null;
    engine.setSubtitle(t.id);
    serverSubLabel = null;
    _forcedOn = false;
    final lang = normLang(t.language);
    _rememberSub(SubWish(lang, embeddedId: t.id), lang);
  }

  void setServerSub(Json s) {
    final lang = normLang(s['lang']), wish = SubWish(lang, label: s['label']?.toString());
    if (burnedSub != null) {
      _unburn(wish, lang);
      return;
    }
    _burnLang = null;
    _showServerSub(s);
    _rememberSub(wish, lang);
  }

  void _showServerSub(Json s) {
    engine.addSubtitle(api.abs(s['url'])!, title: s['label']?.toString(), language: s['lang']?.toString());
    serverSubLabel = s['label']?.toString();
    _forcedOn = false;
  }

  void _rememberSub(SubWish wish, String pref) {
    _subWish = wish;
    api.prefs.setString('sub_lang', wish.lang);
    if (pref.isNotEmpty) _savePref({'subLang': pref});
    _notify();
  }

  void _savePref(Json body) {
    if (!isShow) return;
    detail!['prefs'] = {...?(detail!['prefs'] as Json?), ...body};
    api.put('/api/titles/${detail!['id']}/prefs', body).catchError((_) => <String, dynamic>{});
  }

  /// 0 puts the timing back.
  void shiftSubs(int ms) {
    subOffsetMs = ms == 0 ? 0 : (subOffsetMs + ms).clamp(-600000, 600000);
    engine.setSubtitleDelay(subOffsetMs);
    _offsetSave?.cancel();
    if (fileId == null || isGuest || isOffline || isLive || isExtra) return;
    final id = fileId, value = subOffsetMs;
    _offsetSave = Timer(const Duration(milliseconds: 800), () => api.put('/api/files/$id/sub-offset', {'offsetMs': value}).catchError((_) => <String, dynamic>{}));
  }

  Future<List<Json>> searchSubtitles() async {
    flash('Ondertitels zoeken…');
    try {
      final results = listOf((await api.get('/api/files/$fileId/subtitles/search?langs=nl,en'))['results']);
      if (results.isEmpty) flash('Geen ondertitels gevonden voor deze titel');
      return results;
    } catch (e) {
      flash('$e');
      return const [];
    }
  }

  Future<void> addFoundSubtitle(Json s) async {
    final id = fileId;
    try {
      final sub = (await api.post('/api/files/$id/subtitles/download', {'url': s['url'], 'lang': s['lang']}))['subtitle'] as Json;
      if (_closed || id != fileId) return;
      source!['subtitles'] = [...listOf(source!['subtitles']), sub];
      setServerSub(sub);
      flash('Ondertitel toegevoegd');
    } catch (e) {
      flash('$e');
    }
  }

  // ---------------------------------------------------------------- watch together
  /// Opens a room around what plays now; the picture simply stays.
  Future<bool> openRoom() async {
    if (room != null) return true;
    try {
      final r = await api.post('/api/watch', {'fileId': fileId, 'position': seconds});
      if (_closed) return false;
      pause();
      roomCode = r['code'] as String;
      _connectRoom();
      _notify();
      return true;
    } catch (e) {
      flash('$e');
      return false;
    }
  }

  Future<void> _enterRoomFile(Json info) async {
    fileId = (info['fileId'] as num?)?.toInt();
    final t = info['title'] as Json?, e = info['episode'] as Json?;
    if (t != null && !isGuest && detail?['id'] != t['id']) {
      try {
        await _loadDetail((t['id'] as num).toInt(), (e?['id'] as num?)?.toInt(), season: (e?['season'] as num?)?.toInt());
      } catch (_) {
        // Room info alone is enough to watch along.
      }
    } else if (e != null) {
      var known = _known(e['id']);
      final there = known != null ? null : listOf(detail?['seasons']).where((s) => s['season'] == e['season'] && seasonMissing(s)).firstOrNull;
      if (there != null) {
        try {
          await loadSeason((detail!['id'] as num).toInt(), there);
          known = _known(e['id']);
        } catch (_) {
          // As above.
        }
      }
      if (known != null) _setEpisode(known);
    }
    if (t != null) title = (t['title'] ?? '').toString();
    subtitle = e != null ? 'S${e['season']} · A${e['episode']} — ${e['name']}' : (t?['year']?.toString() ?? '');
    quality = carryQuality(req.quality ?? (_everLoaded ? quality : await QualityPrefs.current()), strings(currentVersion?['qualities']));
  }

  double _roomPosition() {
    final s = _roomState!;
    return s.playing ? s.position + _now().difference(s.at).inMilliseconds / 1000 : s.position;
  }

  void _followRoom() {
    if (!_loaded) return; // applied when the source is there
    final at = _roomPosition();
    if ((seconds - at).abs() > 1.5) {
      _aim(at, null);
      _sendSeek();
    }
    _want = _roomState!.playing;
    _pausedAt = _want ? null : (_pausedAt ?? _now());
    _want ? engine.play() : engine.pause();
    _notify();
  }

  void _connectRoom() {
    final r = room = _makeRoom(roomCode!, req.guest);
    r.onState = (playing, position, by, action) {
      _roomState = (playing: playing, position: position, at: _now());
      _followRoom();
      if (by != null) flash('$by ${action == 'play' ? 'speelt af' : action == 'pause' ? 'pauzeert' : 'spoelt naar ${fmtTime(position)}'}');
    };
    r.onLoad = _onRoomLoad;
    r.onReaction = (emoji) => onReaction?.call(emoji);
    r.addListener(_onRoomChange);
    r.connect();
  }

  bool _roomWasClosed = false;
  void _onRoomChange() {
    final r = room;
    if (r == null || _closed) return;
    if (r.closed && !_roomWasClosed) {
      _roomWasClosed = true;
      flash(r.log.last.text);
    }
    // The vote shows the seconds that are left.
    if (r.vote == null) {
      _voteTick?.cancel();
      _voteTick = null;
    } else {
      _voteTick ??= Timer.periodic(const Duration(seconds: 1), (_) => _notify());
    }
    _notify();
  }

  Future<void> _onRoomLoad(Json info, {required bool mine, required bool voted}) async {
    final id = (info['fileId'] as num?)?.toInt();
    if (id == null) return;
    _roomNext?.cancel();
    // One of us gets it going for everybody.
    final starter = mine || (voted && room?.leader == true);
    final repeat = id == fileId && _roomLoadAt != null && _now().difference(_roomLoadAt!) < const Duration(seconds: 6);
    if (id == fileId && !mine && !voted && !repeat && _loaded) return; // back after a hiccup: nothing changed
    if (repeat) {
      // Several members asked for the same; every request put the room back to paused.
      if (starter) _loaded ? play() : _startRoom = true;
      return;
    }
    _roomLoadAt = _now();
    if (!_ended) _report();
    _gen++;
    _leaveSource(0);
    _otherFile();
    _startRoom = starter;
    _roomState = null;
    _want = false;
    final gen = _gen;
    await _enterRoomFile(info);
    if (gen != _gen || _closed) return;
    await _attemptLoad(0);
  }

  // ---------------------------------------------------------------- the end
  /// The screen is closing: report where we were right away, before other
  /// screens refresh, and stop the sound.
  void leave() {
    if (_closed) return;
    _report();
    _closed = true;
    _gen++;
    engine.pause();
    for (final t in [_upNextTimer, _toastTimer, _tick, _reportTimer, _voteTick, _offsetSave, _recoverTimer, _seekTimer, _roomNext]) {
      t?.cancel();
    }
    for (final s in _subs) {
      s.cancel();
    }
    prefs.removeListener(_onPrefs);
    _drop();
  }

  @override
  void dispose() {
    leave();
    room?.removeListener(_onRoomChange);
    room?.dispose();
    engine.dispose();
    position.dispose();
    duration.dispose();
    seekTarget.dispose();
    super.dispose();
  }
}
