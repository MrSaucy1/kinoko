import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:kinoko_core/cast.dart';

import '../core/api.dart';
import '../core/theme.dart';
import '../player/audio_focus.dart';
import '../player/controller.dart';
import '../player/engine.dart';
import '../player/media_kit_engine.dart';
import '../player/request.dart';
import '../player/tracks.dart';
import '../services/orientation.dart';
import '../services/player_prefs.dart';
import '../services/progress.dart';
import '../services/seasons.dart';
import '../widgets/common.dart';
import '../widgets/page_head.dart';

export '../player/request.dart';

/// Completes when the player is closed again and the last position has reached
/// the server, so whoever refreshes afterwards shows where the viewer stopped.
Future<void> openPlayer(BuildContext context, PlayRequest req) async {
  final nav = Navigator.of(context, rootNavigator: true), time = K.dur(context, KMotion.wide);
  PlayRequest? next = req;
  // A player that closes with another request had an episode picked from its list.
  while (next != null) {
    final now = next;
    next = await nav.push(PageRouteBuilder<PlayRequest>(
      pageBuilder: (_, __, ___) => PlayerScreen(now),
      transitionsBuilder: (_, a, __, child) => FadeTransition(opacity: a, child: child),
      transitionDuration: time,
      reverseTransitionDuration: time,
    ));
  }
  await Progress.instance.settled();
}

/// Shows a [PlaybackController]: picture, buttons, sheets and the remote's keys.
class PlayerScreen extends StatefulWidget {
  /// How many players are on screen; other parts of the app stay quiet meanwhile.
  static int open = 0;

  /// The same for downloads: those play on when the session has ended.
  static int offline = 0;

  /// Replaced in tests, which have no libmpv.
  static MediaEngine Function() engine = MediaKitEngine.new;

  final PlayRequest req;
  const PlayerScreen(this.req, {super.key});
  @override
  State<PlayerScreen> createState() => _PlayerScreenState();
}

class _PlayerScreenState extends State<PlayerScreen> with TickerProviderStateMixin, WidgetsBindingObserver {
  late final PlaybackController c = PlaybackController(widget.req, PlayerScreen.engine());
  late final Widget _picture = c.engine.view();
  late final AudioFocus _audioFocus;
  final _rootFocus = FocusNode(debugLabel: 'player-root');
  final _controlsFocus = FocusNode(debugLabel: 'controls', canRequestFocus: false, skipTraversal: true);
  final _playFocus = FocusNode(debugLabel: 'play-button');
  final _barFocus = FocusNode(debugLabel: 'time-bar');
  final _skipFocus = FocusNode(debugLabel: 'skip-intro');
  final _nextFocus = FocusNode(debugLabel: 'next-episode');

  bool _controls = true;
  Timer? _hideTimer;
  final _dragging = ValueNotifier<double?>(null); // where the finger is on the bar
  int _repeats = 0;
  int _toggles = 0; // each one shows its sign in the middle for a moment
  bool _intro = false, _next = false;
  late final AnimationController _countdown = AnimationController(vsync: this, duration: PlaybackController.upNextDelay, animationBehavior: AnimationBehavior.preserve);

  bool _roomPanel = false;
  final _chat = TextEditingController();
  final _reactions = <_Reaction>[];

  bool get _isLive => c.isLive;
  bool get _isExtra => c.isExtra;
  bool get _isOffline => c.isOffline;
  bool get _isGuest => c.isGuest;

  @override
  void initState() {
    super.initState();
    PlayerScreen.open++;
    if (_isOffline) PlayerScreen.offline++;
    WidgetsBinding.instance.addObserver(this);
    enterPlayerOrientation();
    c.onExit = () {
      if (mounted) _leave();
    };
    c.onStopped = (message) {
      if (!mounted) return;
      final messenger = ScaffoldMessenger.maybeOf(context);
      _leave();
      messenger?.showSnackBar(SnackBar(content: Text(message)));
    };
    c.onReaction = _react;
    _audioFocus = AudioFocus(c);
    c.addListener(_onChange);
    c.start().then((_) {
      if (mounted) _wake();
    });
  }

  /// Out of the player, with whatever is open on top of it.
  void _leave([PlayRequest? next]) {
    final nav = Navigator.of(context), route = ModalRoute.of(context);
    nav.popUntil((r) => r == route || r.isFirst);
    if ((route?.isCurrent ?? false) && nav.canPop()) nav.pop(next);
  }

  @override
  void dispose() {
    PlayerScreen.open--;
    if (_isOffline) PlayerScreen.offline--;
    WidgetsBinding.instance.removeObserver(this);
    _hideTimer?.cancel();
    c.removeListener(_onChange);
    _audioFocus.dispose();
    c.dispose();
    for (final r in _reactions) {
      r.anim.dispose();
    }
    _countdown.dispose();
    _dragging.dispose();
    for (final f in [_rootFocus, _controlsFocus, _playFocus, _barFocus, _skipFocus, _nextFocus]) {
      f.dispose();
    }
    _chat.dispose();
    // Another player may already be there: then the screen stays as it is.
    if (PlayerScreen.open == 0) leavePlayerOrientation();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.detached) c.background();
    if (state == AppLifecycleState.resumed) c.foreground();
  }

  /// What the state change asks of focus and animations; the rest is build().
  void _onChange() {
    if (!mounted) return;
    if (c.upNextRunning && !_countdown.isAnimating) {
      _countdown.forward(from: 0);
    } else if (!c.upNextRunning && _countdown.value > 0) {
      _countdown.reset();
    }
    if (c.upNext != _next || c.inIntro != _intro) {
      final appeared = c.upNext && !_next ? _nextFocus : c.inIntro && !_intro ? _skipFocus : null;
      _next = c.upNext;
      _intro = c.inIntro;
      if (Device.isTv) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!mounted) return;
          if (appeared != null) {
            appeared.requestFocus();
          } else if (!_controls && !_next && !_intro) {
            _rootFocus.requestFocus(); // the button that had it is gone
          }
        });
      }
    }
    if (!c.wantsToPlay) _hideTimer?.cancel();
  }

  void _react(String emoji) {
    if (!mounted) return;
    final r = _Reaction(emoji, 0.15 + math.Random().nextDouble() * 0.6, AnimationController(vsync: this, duration: const Duration(milliseconds: 2600)));
    setState(() => _reactions.add(r));
    r.anim.forward().whenComplete(() {
      if (!mounted) return;
      setState(() => _reactions.remove(r));
      r.anim.dispose();
    });
  }

  // ---------------------------------------------------------------- controls
  /// Shows the buttons for a moment. On a tv something in them gets focus:
  /// [focus], or the play button when nothing useful has it yet.
  void _wake({FocusNode? focus}) {
    if (!mounted) return;
    final shown = _controls;
    if (!shown) setState(() => _controls = true);
    // Choosing on a card (next episode, intro, vote) goes on undisturbed.
    final choosing = !shown && _rootFocus.hasFocus && !_rootFocus.hasPrimaryFocus;
    if (Device.isTv && (focus != null || (!shown && !choosing) || _rootFocus.hasPrimaryFocus)) {
      final to = focus ?? (_next ? _nextFocus : _intro ? _skipFocus : _playFocus);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _controls) to.requestFocus();
      });
    }
    _hideTimer?.cancel();
    _hideTimer = Timer(const Duration(seconds: 3), () {
      if (!mounted || MediaQuery.accessibleNavigationOf(context) || !c.wantsToPlay || c.phase != PlayPhase.ready || _roomPanel || c.room?.vote != null) return;
      final inside = _controlsFocus.hasFocus; // hidden buttons cannot keep it
      setState(() => _controls = false);
      if (inside || !_next && !_intro) (Device.isTv && _next ? _nextFocus : Device.isTv && _intro ? _skipFocus : _rootFocus).requestFocus();
    });
  }

  /// Puts the buttons away before their time; the picture gets the remote back.
  void _hide() {
    _hideTimer?.cancel();
    setState(() => _controls = false);
    (_next ? _nextFocus : _intro ? _skipFocus : _rootFocus).requestFocus();
  }

  void _togglePlay() {
    c.togglePlay();
    setState(() => _toggles++);
    _wake();
  }

  void _jump(double by) {
    c.jump(by);
    _wake();
  }

  static final _wakeOnly = {LogicalKeyboardKey.arrowUp, LogicalKeyboardKey.arrowDown, LogicalKeyboardKey.arrowLeft, LogicalKeyboardKey.arrowRight};

  /// Left and right: small steps at first, bigger while the key is held. The
  /// picture jumps when the key is let go.
  KeyEventResult _seekKey(KeyEvent event, double direction, {double? step}) {
    if (_isLive) return KeyEventResult.ignored;
    if (event is KeyUpEvent) {
      if (_repeats > 0) c.commitSeek();
      _repeats = 0;
      return KeyEventResult.handled;
    }
    _repeats = event is KeyRepeatEvent ? _repeats + 1 : 0;
    c.jump(direction * math.max(step ?? 0, seekStep(_repeats)));
    _wake(focus: _barFocus);
    return KeyEventResult.handled;
  }

  /// The focused time bar.
  KeyEventResult _onBarKey(FocusNode node, KeyEvent event) {
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.arrowLeft) return _seekKey(event, -1);
    if (key == LogicalKeyboardKey.arrowRight) return _seekKey(event, 1);
    if (key == LogicalKeyboardKey.select || key == LogicalKeyboardKey.enter) {
      if (event is KeyDownEvent) _togglePlay();
      return KeyEventResult.handled;
    }
    // Above the bar there is only the picture.
    if (key == LogicalKeyboardKey.arrowUp && event is KeyDownEvent && c.wantsToPlay && !_next && !_intro) {
      _hide();
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  KeyEventResult _onKey(FocusNode node, KeyEvent event) {
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.mediaFastForward) return _seekKey(event, 1, step: 30);
    if (key == LogicalKeyboardKey.mediaRewind) return _seekKey(event, -1, step: 30);
    // With the buttons hidden the arrows seek, unless there is something on
    // screen to choose from.
    final bare = !_controls && !_next && !_intro && c.room?.vote == null && c.phase != PlayPhase.failed;
    if (bare && !_isLive) {
      if (key == LogicalKeyboardKey.arrowLeft) return _seekKey(event, -1);
      if (key == LogicalKeyboardKey.arrowRight) return _seekKey(event, 1);
    }
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) return KeyEventResult.ignored;
    final first = event is KeyDownEvent;
    if (key == LogicalKeyboardKey.mediaPlayPause || key == LogicalKeyboardKey.space) {
      if (first) _togglePlay();
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.mediaPlay || key == LogicalKeyboardKey.mediaPause) {
      if (c.wantsToPlay != (key == LogicalKeyboardKey.mediaPlay)) _togglePlay();
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.mediaStop) {
      _leave();
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.mediaTrackNext && c.nextEpisode != null) {
      if (first) c.goNext();
      return KeyEventResult.handled;
    }
    if ((key == LogicalKeyboardKey.select || key == LogicalKeyboardKey.enter) && node.hasPrimaryFocus) {
      if (first) _togglePlay();
      return KeyEventResult.handled;
    }
    final hidden = !_controls;
    _wake();
    // The press that brings the buttons back does nothing else.
    return hidden && bare && _wakeOnly.contains(key) ? KeyEventResult.handled : KeyEventResult.ignored;
  }

  // ---------------------------------------------------------------- sheets
  Future<void> _sheet(String title, List<Widget> Function(BuildContext) children, {double maxWidth = 560, bool clear = false}) {
    _hideTimer?.cancel();
    return showKSheet<void>(context, title: title, maxWidth: maxWidth, clear: clear, children: children).whenComplete(_wake);
  }

  /// A sheet that stays open while choosing, and always shows what is chosen now.
  Future<void> _panel(String title, List<Widget> Function(BuildContext, VoidCallback refresh) children, {double maxWidth = 560}) => _sheet(title, maxWidth: maxWidth, clear: true, (_) => [
        StatefulBuilder(
          builder: (ctx, set) {
            void refresh() {
              set(() {});
              // The engine needs a moment before it says which track it uses.
              Future<void>.delayed(const Duration(milliseconds: 250), () {
                if (ctx.mounted) set(() {});
              });
            }

            return ListenableBuilder(listenable: Listenable.merge([c, c.prefs]), builder: (ctx, _) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: children(ctx, refresh)));
          },
        ),
      ]);

  Widget _option(String label, {String sub = '', bool selected = false, IconData? icon, required VoidCallback onTap, bool autofocus = false, bool chevron = false}) => KRow(
        label,
        sub: sub,
        icon: icon,
        divider: false,
        autofocus: autofocus && Device.isTv,
        trailing: selected ? const Icon(Icons.check_rounded, color: K.orchid) : chevron ? const Icon(Icons.chevron_right_rounded, color: K.muted) : null,
        onTap: onTap,
      );

  /// The same, for what closes the sheet: the film starts anew or something else opens.
  Widget _choice(BuildContext ctx, String label, {String sub = '', bool selected = false, IconData? icon, required VoidCallback onTap, bool autofocus = false}) => _option(label, sub: sub, selected: selected, icon: icon, autofocus: autofocus, chevron: icon != null, onTap: () {
        Navigator.pop(ctx);
        onTap();
      });

  Widget _hint(String text) => Padding(padding: const EdgeInsets.only(top: 4), child: Text(text, style: K.small(Device.isTv)));

  void _openSubtitles() => _panel('Ondertiteling en geluid', maxWidth: 860, (ctx, refresh) {
        final subs = _subtitleChoices(ctx, refresh), sound = _soundChoices(refresh);
        return MediaQuery.sizeOf(ctx).width < 700
            ? [...subs, ...sound]
            : [
                Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Expanded(child: FocusTraversalGroup(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: subs))),
                  const SizedBox(width: 32),
                  Expanded(child: FocusTraversalGroup(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: sound))),
                ]),
              ];
      });

  List<Widget> _subtitleChoices(BuildContext ctx, VoidCallback refresh) {
    final embedded = c.embeddedSubs, pictures = c.pictureSubs;
    final current = c.serverSubLabel == null ? c.engine.subtitleId : null;
    final server = _isOffline ? const <Json>[] : listOf(c.source?['subtitles']);
    VoidCallback stay(VoidCallback f) => () {
          f();
          refresh();
        };
    return [
      const KGroup('Ondertitels'),
      _option('Uit', selected: current == null && c.serverSubLabel == null && !c.pictureChosen, autofocus: true, onTap: stay(c.subtitlesOff)),
      for (final t in embedded) _option(t.label, sub: server.isEmpty ? '' : 'In het bestand', selected: current == t.id, onTap: stay(() => c.setEmbeddedSub(t))),
      for (final s in server) _option(s['label'].toString(), sub: embedded.isEmpty ? '' : 'Van de server', selected: c.serverSubLabel == s['label'], onTap: stay(() => c.setServerSub(s))),
      if (pictures.isNotEmpty) ...[
        const KGroup('Als plaatjes'),
        for (final s in pictures) _choice(ctx, pictureLabel(s), selected: c.burnedSub == s['index'], onTap: () => c.setPictureSub(s)),
        _hint('De server moet de film hiervoor omzetten. Dat kan even duren.'),
      ],
      if (!_isOffline && !_isLive && !_isExtra) _choice(ctx, 'Online zoeken', sub: 'Nederlands en Engels', icon: Icons.travel_explore_rounded, onTap: _searchSubtitles),
    ];
  }

  List<Widget> _soundChoices(VoidCallback refresh) {
    final direct = c.direct, cur = c.currentVersion;
    final tracks = direct || _isOffline ? c.engine.audioTracks : const <MediaTrack>[], converted = direct || cur == null ? const <Json>[] : listOf(cur['audio']);
    return [
      if (tracks.length > 1) ...[
        const KGroup('Geluid'),
        for (final t in tracks)
          _option(t.label, selected: c.engine.audioId == t.id, onTap: () {
            c.setAudioTrack(t);
            refresh();
          }),
      ] else if (converted.length > 1) ...[
        const KGroup('Geluid'),
        for (final a in converted)
          _option('${(a['lang'] ?? 'und').toString().toUpperCase()}, ${(a['codec'] ?? '').toString().toUpperCase()}', selected: a['index'] == c.audioIndex, onTap: () {
            c.setServerAudio(a);
            refresh();
          }),
      ],
      if (!_isLive) ...[
        const KGroup('Weergave van ondertitels'),
        // The sheet lies over the real ones.
        ExcludeSemantics(
          child: Container(
            height: 72,
            margin: const EdgeInsets.only(top: 4),
            alignment: c.prefs['subPosition'] == 'high' ? Alignment.topCenter : Alignment.bottomCenter,
            padding: const EdgeInsets.all(6),
            decoration: BoxDecoration(color: const Color(0xFF4A5560), borderRadius: BorderRadius.circular(K.rImage)),
            child: Builder(builder: (_) {
              final look = subtitleLook(c.prefs).style;
              return FittedBox(fit: BoxFit.scaleDown, child: Text('Zo zien ze eruit', textScaler: TextScaler.noScaling, style: look.copyWith(fontSize: look.fontSize! * .42)));
            }),
          ),
        ),
        for (final look in PlayerPrefs.looks.entries)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(look.value.$1, style: K.label),
              Wrap(spacing: 8, children: [for (final o in look.value.$2.entries) Pill(o.value, selected: c.prefs[look.key] == o.key, onTap: () => c.prefs.set(look.key, o.key))]),
            ]),
          ),
        const KGroup('Loopt de tekst niet gelijk?'),
        Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          KButton('Eerder', onTap: () {
            c.shiftSubs(-100);
            refresh();
          }),
          KButton('Later', onTap: () {
            c.shiftSubs(100);
            refresh();
          }),
          if (c.subOffsetMs != 0)
            KButton('Herstel', quiet: true, onTap: () {
              c.shiftSubs(0);
              refresh();
            }),
          Text(c.subOffsetMs == 0 ? 'Loopt gelijk' : '${(c.subOffsetMs.abs() / 1000).toStringAsFixed(1).replaceAll('.', ',')} seconde ${c.subOffsetMs > 0 ? 'later' : 'eerder'}', style: K.label),
        ]),
        if (!_isOffline) ...[
          const SizedBox(height: 8),
          KSwitchRow('Anderstalige stukken vertalen', sub: 'Ook als ondertitels uit staan.', divider: false, value: c.prefs.forcedSubs, onChanged: (v) => c.prefs.set('forcedSubs', v)),
        ],
        _hint('De weergave geldt voor je account, op al je apparaten.'),
      ],
    ];
  }

  void _openChapters() {
    final now = c.chapter;
    _sheet('Hoofdstukken', (ctx) => [
          for (final x in c.chapters)
            _choice(ctx, (x['title'] ?? '').toString(), sub: fmtTime(numOf(x['start'])), selected: identical(x, now), autofocus: now == null ? identical(x, c.chapters.first) : identical(x, now), onTap: () => c.seekTo(numOf(x['start']))),
        ]);
  }

  /// All episodes, a season at a time. Another one opens in a player of its own.
  void _openEpisodes() {
    final titleId = (c.detail!['id'] as num).toInt(), seasons = listOf(c.detail!['seasons']);
    var shown = (c.episode?['season'] as num?)?.toInt() ?? (seasons.first['season'] as num).toInt();
    String? failed;
    _sheet('Afleveringen', maxWidth: 640, (ctx) => [
          StatefulBuilder(builder: (ctx, set) {
            final season = seasons.where((s) => s['season'] == shown).first;
            Future<void> load() async {
              try {
                await loadSeason(titleId, season);
                failed = null;
              } catch (e) {
                failed = '$e';
              }
              if (ctx.mounted) set(() {});
            }

            return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              if (seasons.length > 1)
                Wrap(spacing: 8, children: [
                  for (final s in seasons)
                    Pill(seasonName(s['season']), selected: s['season'] == shown, onTap: () {
                      set(() {
                        shown = (s['season'] as num).toInt();
                        failed = null;
                      });
                      if (seasonMissing(s)) load();
                    }),
                ]),
              if (seasonMissing(season))
                failed == null ? const KSkeleton(child: KSkeletonList(rows: 3)) : KEmpty('Dit seizoen laadt niet', failed!, padding: const EdgeInsets.symmetric(vertical: 16), actions: [KButton('Opnieuw proberen', icon: Icons.refresh_rounded, onTap: load)])
              else
                for (final e in listOf(season['episodes']))
                  KRow(
                    '${e['episode']}. ${e['name']}',
                    sub: [if (numOf(e['duration']) > 0) '${(numOf(e['duration']) / 60).round()} min', if ((e['progress'] as Json?)?['watched'] == true) 'gezien', if (e['id'] == c.episode?['id']) 'speelt nu'].join(', '),
                    divider: false,
                    selected: e['id'] == c.episode?['id'],
                    autofocus: Device.isTv && e['id'] == c.episode?['id'],
                    leading: SizedBox(width: 96, height: 54, child: ClipRRect(borderRadius: BorderRadius.circular(K.rImage), child: NetImage(e['still'] ?? c.detail!['backdrop']))),
                    onTap: () {
                      if (e['id'] == c.episode?['id']) return Navigator.pop(ctx);
                      _leave(PlayRequest(titleId: titleId, episodeId: (e['id'] as num).toInt(), season: shown, quality: c.quality));
                    },
                  ),
            ]);
          }),
        ]);
  }

  Future<void> _searchSubtitles() async {
    final results = await c.searchSubtitles();
    if (!mounted || results.isEmpty) return;
    _sheet('Gevonden ondertitels', (ctx) => [
          for (final s in results) _choice(ctx, s['label'].toString(), autofocus: s == results.first, onTap: () => c.addFoundSubtitle(s)),
        ]);
  }

  void _openQuality() {
    final cur = c.currentVersion, direct = c.direct;
    final playing = direct ? 'original' : c.source?['quality']?.toString();
    _panel('Kwaliteit', (ctx, _) => [
          if (c.versions.length > 1 && !_isGuest) ...[
            const KGroup('Versie'),
            for (final v in c.versions)
              _choice(ctx, '${v['resolution']}${v['hdr'] == true ? ' HDR' : ''}, ${fmtBitrate(v['bitrate'] as num?)}', sub: 'op ${(v['server'] as Json)['name']}${v['best'] == true ? ', de beste' : ''}', selected: v['fileId'] == c.fileId, onTap: () => c.setVersion((v['fileId'] as num).toInt())),
          ],
          if (cur != null) ...[
            const KGroup('Kwaliteit'),
            for (final q in c.qualities) _choice(ctx, qualityLabels[q] ?? q, sub: q == 'original' ? [fmtBitrate(cur['bitrate'] as num?), 'zoals het is'].where((x) => x.isNotEmpty).join(', ') : 'de server zet om', selected: playing == q, autofocus: playing == q, onTap: () => c.setQuality(q)),
          ],
          if (c.isShow) ...[
            const KGroup('Volgende aflevering'),
            KSwitchRow('Vanzelf starten', divider: false, value: c.prefs.autoNext, onChanged: (v) => c.prefs.set('autoNext', v)),
          ],
          if (cur != null) _hint('Komt van ${(cur['server'] as Json)['name']}, ${direct ? 'zonder omzetten.' : c.remuxed ? 'met het originele beeld in een andere verpakking.' : 'en wordt tijdens het kijken omgezet.'}'),
        ]);
  }

  // ---------------------------------------------------------------- watch together
  Widget _voteView(Json v) {
    final options = listOf(v['options']);
    final counts = (v['counts'] as Json?) ?? const {};
    final left = math.max(0, ((numOf(v['endsAt']) - DateTime.now().millisecondsSinceEpoch) / 1000).round());
    return ColoredBox(
      color: const Color(0xF2000000),
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Text('Welke film wordt het?', textAlign: TextAlign.center, style: K.page),
            const SizedBox(height: 8),
            Text('Iedereen stemt. Bij een meerderheid, of als de tijd om is, start de winnaar. ${left > 0 ? 'Nog $left s.' : 'De stemmen worden geteld…'}', textAlign: TextAlign.center, style: const TextStyle(color: K.muted, fontFeatures: K.digits)),
            const SizedBox(height: 24),
            Row(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              for (final o in options)
                Flexible(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                    child: Semantics(
                      button: true,
                      selected: c.room?.myVote == o['id'],
                      child: Tappable(
                        autofocus: Device.isTv && o == options.first,
                        onTap: () => c.room?.castVote((o['id'] as num).toInt()),
                        child: SizedBox(
                          width: Device.isTv ? 150 : 120,
                          child: Column(children: [
                            AspectRatio(
                              aspectRatio: 2 / 3,
                              child: Stack(fit: StackFit.expand, children: [
                                ClipRRect(borderRadius: BorderRadius.circular(K.rImage), child: NetImage(o['poster'], fallbackText: (o['title'] ?? '').toString())),
                                if (c.room?.myVote == o['id']) const Align(alignment: Alignment.topRight, child: Padding(padding: EdgeInsets.all(8), child: DecoratedBox(decoration: BoxDecoration(color: K.violet, shape: BoxShape.circle), child: Padding(padding: EdgeInsets.all(4), child: Icon(Icons.check_rounded, size: 20))))),
                              ]),
                            ),
                            const SizedBox(height: 8),
                            Text((o['title'] ?? '').toString(), maxLines: 2, textAlign: TextAlign.center, overflow: TextOverflow.ellipsis, style: K.label.copyWith(fontSize: 14)),
                            Text('${counts['${o['id']}'] ?? 0} ${(counts['${o['id']}'] ?? 0) == 1 ? 'stem' : 'stemmen'}', style: K.small(Device.isTv)),
                          ]),
                        ),
                      ),
                    ),
                  ),
                ),
            ]),
            const SizedBox(height: 24),
            Wrap(spacing: 8, runSpacing: 8, alignment: WrapAlignment.center, children: [
              if (!_isGuest) KButton('Uitnodigen', icon: Icons.link_rounded, onTap: _showInvite),
              KButton('Sluiten', onTap: () => _leave()),
            ]),
          ]),
        ),
      ),
    );
  }

  Future<void> _startRoom() async {
    if (await c.openRoom()) {
      if (mounted) setState(() => _roomPanel = true);
      _showInvite();
    }
  }

  void _showInvite() {
    final code = c.room?.code;
    if (code == null || !mounted) return;
    final link = '${api.serverUrl}/w/$code';
    showKDialog<void>(
      context,
      title: 'Nodig iemand uit',
      text: 'Stuur de link, of laat de ander deze code invullen in de Kinoko-app, bij Profiel en dan Samen kijken.',
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Center(child: FittedBox(child: Text(code, semanticsLabel: code.split('').join(' '), style: const TextStyle(fontSize: 38, fontWeight: FontWeight.w700, letterSpacing: 6)))),
        const SizedBox(height: 12),
        SelectableText(link, style: K.small(Device.isTv).copyWith(color: K.orchid)),
      ]),
      actions: (ctx) => [
        KButton('Sluiten', onTap: () => Navigator.pop(ctx)),
        KButton('Link kopiëren', icon: Icons.copy_rounded, primary: true, autofocus: Device.isTv, onTap: () {
          Clipboard.setData(ClipboardData(text: link));
          Navigator.pop(ctx);
          c.flash('Link gekopieerd');
        }),
      ],
    );
  }

  // ---------------------------------------------------------------- build
  @override
  Widget build(BuildContext context) {
    return PopScope(
      // On a tv back first puts the buttons away.
      canPop: !(Device.isTv && _controls && c.wantsToPlay && c.phase == PlayPhase.ready && c.room?.vote == null),
      onPopInvokedWithResult: (popped, _) => popped ? c.leave() : _hide(),
      child: Scaffold(
        backgroundColor: Colors.black,
        body: Focus(
          focusNode: _rootFocus,
          autofocus: true,
          onKeyEvent: _onKey,
          // The picture is outside the builder: it never has to be rebuilt.
          child: ListenableBuilder(listenable: c, builder: (context, picture) => _layout(picture!), child: _gestures()),
        ),
      ),
    );
  }

  Widget _gestures() => GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () => _controls ? setState(() => _controls = false) : _wake(),
        onDoubleTapDown: _isLive
            ? null
            : (d) {
                final left = d.localPosition.dx < MediaQuery.sizeOf(context).width / 2;
                _jump(left ? -10 : 10);
                c.flash(left ? '−10 seconden' : '+10 seconden');
              },
        onDoubleTap: () {},
        child: _picture,
      );

  double get _above => (Device.isTv ? 136 : 120) + MediaQuery.paddingOf(context).bottom; // clear of the bar and the buttons

  Widget _layout(Widget picture) {
    final failed = c.phase == PlayPhase.failed, waiting = c.phase != PlayPhase.ready || c.buffering;
    final trick = c.source?['trickplay'], level = Motion.of(context);
    return Row(children: [
      Expanded(
        child: Stack(fit: StackFit.expand, children: [
          picture,
          if (failed) _errorView() else ...[
            IgnorePointer(
              ignoring: !_controls,
              child: ExcludeFocus(
                excluding: !_controls,
                child: ExcludeSemantics(
                  excluding: !_controls,
                  child: AnimatedOpacity(opacity: _controls ? 1 : 0, duration: level == MotionLevel.simple ? KMotion.fast : K.dur(context, KMotion.base), child: Focus(focusNode: _controlsFocus, child: _controlsView(level))),
                ),
              ),
            ),
            if (waiting) IgnorePointer(child: _Waiting(recovering: c.phase == PlayPhase.recovering, converting: c.source != null && !c.direct && !c.remuxed && !_isLive)),
            if (level == MotionLevel.full && _toggles > 0 && Device.isTv) IgnorePointer(child: Center(child: _Sign(c.wantsToPlay ? Icons.play_arrow_rounded : Icons.pause_rounded, key: ValueKey(_toggles)))),
            if (trick is Map)
              Positioned(
                left: Device.isTv ? 48 : 16,
                right: Device.isTv ? 48 : 16,
                bottom: _above,
                child: IgnorePointer(
                  child: ListenableBuilder(
                    listenable: Listenable.merge([c.seekTarget, _dragging, c.duration]),
                    builder: (_, __) {
                      final to = _dragging.value ?? c.seekTarget.value;
                      if (to == null) return const SizedBox.shrink();
                      return Align(alignment: Alignment((to / math.max(1, c.duration.value.inMilliseconds / 1000)).clamp(0, 1) * 2 - 1, 0), heightFactor: 1, child: _Appear(rise: 8, child: _TrickThumb(trick.cast<String, dynamic>(), to)));
                    },
                  ),
                ),
              ),
            if (c.room?.vote != null) Positioned.fill(child: _voteView(c.room!.vote!)),
            if (c.inIntro) Positioned(right: Device.isTv ? 48 : 16 + MediaQuery.paddingOf(context).right, bottom: _above, child: _Appear(aside: 40, child: KButton('Intro overslaan', icon: Icons.fast_forward_rounded, focusNode: _skipFocus, onTap: c.skipIntro))),
            if (c.upNext) _upNextCard(),
            for (final r in _reactions) _reactionView(r),
            if (c.toast != null)
              Positioned(
                top: MediaQuery.paddingOf(context).top + (Device.isTv ? 27 : 64),
                left: 16,
                right: 16,
                child: Center(
                  child: Semantics(
                    liveRegion: true,
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                      decoration: BoxDecoration(color: K.text, borderRadius: BorderRadius.circular(K.rControl)),
                      child: Text(c.toast!, textAlign: TextAlign.center, style: const TextStyle(color: Color(0xFF17151A), fontWeight: FontWeight.w500)),
                    ),
                  ),
                ),
              ),
          ],
        ]),
      ),
      if (c.room != null && _roomPanel) _roomPanelView(),
    ]);
  }

  Widget _errorView() => ColoredBox(
        color: const Color(0xCC000000),
        child: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 480),
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(24),
                child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('Afspelen lukt niet', style: K.heading.copyWith(fontSize: 20)),
                  const SizedBox(height: 8),
                  Text(c.error ?? '', style: const TextStyle(color: K.onImage)),
                  const SizedBox(height: 24),
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    KButton('Opnieuw proberen', icon: Icons.refresh_rounded, primary: true, autofocus: true, onTap: c.play),
                    KButton('Terug', onTap: () => _leave()),
                  ]),
                ]),
              ),
            ),
          ),
        ),
      );

  /// Times and the bar. Follows the position by itself, without the rest of the screen.
  Widget _timeline() {
    final all = Listenable.merge([c.position, c.duration, c.seekTarget, _barFocus, _dragging]);
    double total() => math.max(1.0, c.duration.value.inMilliseconds / 1000);
    double at() => (_dragging.value ?? c.seconds).clamp(0.0, total()).toDouble();
    const style = TextStyle(fontSize: 14, height: 1.3, fontFeatures: K.digits);
    void seekBy(double by) {
      c.seekTo((at() + by).clamp(0, total()));
      _wake();
    }

    return Row(children: [
      ListenableBuilder(listenable: all, builder: (_, __) => Text(fmtTime(at()), style: style)),
      const SizedBox(width: 12),
      Expanded(
        child: Focus(
          focusNode: _barFocus,
          canRequestFocus: Device.isTv,
          onKeyEvent: _onBarKey,
          child: ListenableBuilder(
            listenable: all,
            builder: (_, bar) => Semantics(
              slider: true,
              label: 'Tijdbalk',
              value: '${fmtTime(at())} van ${fmtTime(total())}',
              increasedValue: fmtTime((at() + 10).clamp(0, total())),
              decreasedValue: fmtTime((at() - 10).clamp(0, total())),
              onIncrease: () => seekBy(10),
              onDecrease: () => seekBy(-10),
              child: bar,
            ),
            child: LayoutBuilder(builder: (context, box) {
              double value(double x) => (x / box.maxWidth).clamp(0.0, 1.0) * total();
              void done() {
                final to = _dragging.value;
                _dragging.value = null;
                if (to != null) c.seekTo(to);
                _wake();
              }

              return GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTapUp: (d) {
                  c.seekTo(value(d.localPosition.dx));
                  _wake();
                },
                onHorizontalDragStart: (d) {
                  _hideTimer?.cancel();
                  _dragging.value = value(d.localPosition.dx);
                },
                onHorizontalDragUpdate: (d) => _dragging.value = value(d.localPosition.dx),
                onHorizontalDragEnd: (_) => done(),
                onHorizontalDragCancel: done,
                child: RepaintBoundary(
                  child: CustomPaint(
                    size: const Size(double.infinity, K.touch),
                    painter: _BarPainter(all, at: () => at() / total(), large: () => _dragging.value != null || _barFocus.hasFocus, focused: () => _barFocus.hasFocus, parts: () => [
                          for (final name in const ['intro', 'credits'])
                            if (c.markers[name] case {'start': final num from, 'end': final num to}) (from / total(), to / total()),
                        ]),
                  ),
                ),
              );
            }),
          ),
        ),
      ),
      const SizedBox(width: 12),
      ListenableBuilder(listenable: all, builder: (_, __) => Text('nog ${fmtTime(total() - at())}', style: style)),
    ]);
  }

  Widget _controlsView(MotionLevel level) {
    final tv = Device.isTv;
    // The edges move out a little while they fade.
    Widget edge(double by, Widget child) => TweenAnimationBuilder<double>(
          tween: Tween(end: _controls || level != MotionLevel.full ? 0 : by),
          duration: K.dur(context, const Duration(milliseconds: 240)),
          curve: K.ease,
          builder: (_, y, child) => Transform.translate(offset: Offset(0, y), child: child),
          child: child,
        );
    return DecoratedBox(
      decoration: const BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xB3000000), Color(0x00000000), Color(0x00000000), Color(0xE6000000)], stops: [0, 0.25, 0.55, 1])),
      child: Stack(fit: StackFit.expand, children: [
        // Beside the card with the next episode, when that would lie over it.
        if (!tv) Padding(padding: !c.upNext ? EdgeInsets.zero : MediaQuery.sizeOf(context).width >= 700 ? const EdgeInsets.only(right: 416) : const EdgeInsets.only(bottom: 240), child: Center(child: _middle())),
        SafeArea(
          child: Padding(
            padding: tv ? const EdgeInsets.symmetric(horizontal: 48, vertical: 27) : const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
            child: Column(children: [
              edge(-12, _top()),
              const Spacer(),
              edge(12, Column(children: [
                if (!_isLive) Padding(padding: EdgeInsets.symmetric(horizontal: tv ? 0 : 12), child: _timeline()),
                _buttons(),
              ])),
            ]),
          ),
        ),
      ]),
    );
  }

  String get _where {
    final e = c.episode;
    return e == null || _isExtra ? c.subtitle : 'Seizoen ${e['season']}, aflevering ${e['episode']}: ${e['name']}';
  }

  Widget _top() => Row(children: [
        if (!Device.isTv) ...[RoundIcon(Icons.arrow_back_rounded, tooltip: 'Terug', onTap: () => _leave()), const SizedBox(width: 8)],
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(c.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.heading.copyWith(fontSize: Device.isTv ? 20 : 17)),
            if (_where.isNotEmpty) Text(_where, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.small(Device.isTv).copyWith(color: K.onImage)),
          ]),
        ),
        if (!Device.isTv) ...[
          for (final t in _company()) t,
          if (c.room == null && !_isLive && !_isOffline && !_isExtra && c.fileId != null)
            _Tool(Icons.cast_rounded, 'Afspelen op…', word: 'Afspelen op', onTap: () => showCastSheet(context, {'fileId': c.fileId, 'quality': c.quality, 'position': c.seconds}, onStarted: c.pause)),
        ],
      ]);

  /// Watching with others: start it, or invite and talk.
  List<Widget> _company() => [
        if (c.room != null) ...[
          if (!_isGuest) _Tool(Icons.person_add_alt_1_outlined, 'Uitnodigen', onTap: _showInvite),
          _Tool(Icons.chat_bubble_outline_rounded, 'Chat', active: _roomPanel, onTap: () => setState(() => _roomPanel = !_roomPanel)),
        ] else if (!_isLive && !_isOffline && !_isExtra && c.fileId != null)
          _Tool(Icons.group_outlined, 'Samen kijken', word: Device.isTv ? null : 'Samen kijken', onTap: _startRoom),
      ];

  Widget _playButton(double size) => RoundIcon(c.wantsToPlay ? Icons.pause_rounded : Icons.play_arrow_rounded, tooltip: c.wantsToPlay ? 'Pauzeren' : 'Afspelen', size: size, iconSize: size * .72, focusNode: _playFocus, onTap: _togglePlay);

  /// Phone: what a thumb needs most, large in the middle.
  Widget _middle() => Row(mainAxisSize: MainAxisSize.min, children: [
        if (!_isLive) ...[_Jump(Icons.replay_10_rounded, '10 seconden terug', back: true, size: 64, onTap: () => _jump(-10)), const SizedBox(width: 32)],
        _playButton(80),
        if (!_isLive) ...[const SizedBox(width: 32), _Jump(Icons.forward_10_rounded, '10 seconden vooruit', size: 64, onTap: () => _jump(10))],
      ]);

  Widget _buttons() {
    final tv = Device.isTv;
    final first = [
      if (tv) ...[
        _playButton(56),
        if (!_isLive) ...[
          _Jump(Icons.replay_10_rounded, '10 seconden terug', back: true, onTap: () => _jump(-10)),
          _Jump(Icons.forward_10_rounded, '10 seconden vooruit', onTap: () => _jump(10)),
        ],
      ],
      if (c.nextEpisode != null && !_isLive) _Tool(Icons.skip_next_rounded, 'Volgende aflevering', word: tv ? null : 'Volgende', onTap: c.goNext),
      if (tv) ..._company(),
    ];
    final last = [
      if (!_isLive) ...[
        if (c.isShow && c.room == null && !_isExtra && listOf(c.detail?['seasons']).isNotEmpty) _Tool(Icons.video_library_outlined, 'Afleveringen', word: 'Afleveringen', onTap: _openEpisodes),
        if (c.chapters.isNotEmpty) _Tool(Icons.format_list_bulleted_rounded, 'Hoofdstukken', word: 'Hoofdstukken', onTap: _openChapters),
        _Tool(Icons.subtitles_rounded, 'Ondertiteling en geluid', word: 'Ondertiteling en geluid', onTap: _openSubtitles),
        if (!_isOffline && !_isExtra) _Tool(Icons.tune_rounded, 'Kwaliteit', word: 'Kwaliteit', onTap: _openQuality),
      ],
    ];
    if (first.isEmpty && last.isEmpty) return const SizedBox(height: 8);
    return FocusTraversalGroup(
      // Never more than fits, also with words and large letters.
      child: LayoutBuilder(
        builder: (_, box) => FittedBox(
          fit: BoxFit.scaleDown,
          child: ConstrainedBox(constraints: BoxConstraints(minWidth: box.maxWidth), child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [Row(children: first), Row(children: last)])),
        ),
      ),
    );
  }

  Widget _upNextCard() {
    final next = c.nextEpisode;
    if (next == null) return const SizedBox.shrink();
    final wide = math.min(400.0, MediaQuery.sizeOf(context).width - (_roomPanel ? 320 : 0) - 32);
    final roomy = wide / MediaQuery.textScalerOf(context).scale(1) > 300;
    final now = KButton('Nu kijken', primary: true, expand: true, focusNode: _nextFocus, onTap: () => c.goNext(auto: true));
    final credits = KButton('Aftiteling kijken', expand: true, onTap: () {
      c.dismissUpNext();
      if (_controls) _wake(focus: _playFocus);
    });
    return Positioned(
      right: Device.isTv ? 48 : 16 + MediaQuery.paddingOf(context).right,
      bottom: _above,
      width: wide,
      child: _Appear(
        aside: 40,
        child: Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(color: K.surface, borderRadius: BorderRadius.circular(K.rPanel), boxShadow: Motion.simple(context) ? null : const [BoxShadow(color: Color(0xA6000000), offset: Offset(0, 16), blurRadius: 48)]),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              SizedBox(
                width: 136,
                height: 76,
                child: Stack(fit: StackFit.expand, children: [
                  ClipRRect(borderRadius: BorderRadius.circular(K.rImage), child: NetImage(next['still'] ?? c.detail?['backdrop'])),
                  if (c.upNextRunning)
                    Center(
                      child: AnimatedBuilder(
                        animation: _countdown,
                        builder: (context, _) => CustomPaint(
                          painter: _RingPainter(Motion.of(context) == MotionLevel.off ? null : _countdown.value),
                          child: SizedBox(width: 50, height: 50, child: Center(child: Text('${(8 * (1 - _countdown.value)).ceil()}', textScaler: TextScaler.noScaling, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700, fontFeatures: K.digits)))),
                        ),
                      ),
                    ),
                ]),
              ),
              const SizedBox(width: 16),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(c.upNextRunning ? 'Straks' : 'Volgende aflevering', style: K.small(Device.isTv)),
                  Text('${next['season'] != c.episode?['season'] ? 'S${next['season']} ' : ''}${next['episode']}. ${next['name']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: K.label),
                ]),
              ),
            ]),
            const SizedBox(height: 12),
            if (roomy) Row(children: [Expanded(child: now), const SizedBox(width: 8), Expanded(child: credits)]) else ...[now, const SizedBox(height: 8), credits],
          ]),
        ),
      ),
    );
  }

  Widget _reactionView(_Reaction r) => AnimatedBuilder(
        animation: r.anim,
        builder: (context, _) {
          final size = MediaQuery.sizeOf(context);
          return Positioned(
            left: size.width * r.x,
            bottom: 100 + size.height * 0.45 * Curves.easeOut.transform(r.anim.value),
            child: Opacity(opacity: 1 - r.anim.value, child: Transform.scale(scale: 1 + r.anim.value * 0.5, child: Text(r.emoji, style: const TextStyle(fontSize: 44)))),
          );
        },
      );

  Widget _roomPanelView() {
    final room = c.room!;
    return Container(
      width: math.min(320, MediaQuery.sizeOf(context).width * 0.42),
      color: K.surface,
      child: SafeArea(
        left: false,
        child: Column(children: [
          Padding(
            padding: const EdgeInsets.all(14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [const Expanded(child: Text('Samen kijken', style: K.heading)), Badge2(room.code)]),
              const SizedBox(height: 10),
              Wrap(spacing: 6, runSpacing: 6, children: [
                for (final m in room.members) Tooltip(message: (m['name'] ?? '').toString(), child: Avatar(32, name: (m['name'] ?? '?').toString())),
              ]),
            ]),
          ),
          const Divider(),
          Expanded(
            child: ListView(reverse: true, padding: const EdgeInsets.all(14), children: [
              for (final m in room.log.reversed)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: m.system
                      ? Text(m.text, textAlign: TextAlign.center, style: K.small(false))
                      : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(m.from, style: K.small(false).copyWith(color: K.orchid, fontWeight: FontWeight.w600)), Text(m.text)]),
                ),
            ]),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 8),
            child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
              for (final e in const ['😂', '😱', '😍', '👏', '🔥', '😢'])
                Flexible(child: Tappable(radius: 10, onTap: () => room.react(e), child: SizedBox(height: K.touch, child: Center(child: FittedBox(child: Text(e, textScaler: TextScaler.noScaling, style: const TextStyle(fontSize: 22))))))),
            ]),
          ),
          if (!Device.isTv)
            Padding(
              padding: const EdgeInsets.all(10),
              child: TextField(
                controller: _chat,
                textInputAction: TextInputAction.send,
                decoration: const InputDecoration(hintText: 'Bericht', isDense: true),
                onSubmitted: (v) {
                  if (v.trim().isNotEmpty) room.chat(v.trim());
                  _chat.clear();
                },
              ),
            ),
        ]),
      ),
    );
  }
}

class _Reaction {
  final String emoji;
  final double x;
  final AnimationController anim;
  _Reaction(this.emoji, this.x, this.anim);
}

/// Counts down around the picture of the next episode; null only gives the number a dark ground.
class _RingPainter extends CustomPainter {
  final double? t;
  _RingPainter(this.t);

  @override
  void paint(Canvas canvas, Size size) {
    final c = size.center(Offset.zero), r = size.width / 2 - 2;
    canvas.drawCircle(c, r + 2, Paint()..color = const Color(0xB3000000));
    if (t == null) return;
    canvas.drawArc(Rect.fromCircle(center: c, radius: r), -math.pi / 2, 2 * math.pi * t!, false, Paint()..style = PaintingStyle.stroke..strokeWidth = 3..strokeCap = StrokeCap.round..color = K.orchid);
  }

  @override
  bool shouldRepaint(covariant _RingPainter old) => old.t != t;
}

/// The bar itself. Only this is drawn again while the film runs.
class _BarPainter extends CustomPainter {
  final double Function() at;
  final bool Function() large, focused;
  final List<(double, double)> Function() parts;
  _BarPainter(Listenable changes, {required this.at, required this.large, required this.focused, required this.parts}) : super(repaint: changes);

  @override
  void paint(Canvas canvas, Size size) {
    final y = size.height / 2, h = large() ? 8.0 : 5.0, x = size.width * at();
    RRect line(double from, double to) => RRect.fromLTRBR(from, y - h / 2, to, y + h / 2, Radius.circular(h / 2));
    canvas.save();
    canvas.clipRRect(line(0, size.width));
    canvas.drawRect(Offset.zero & size, Paint()..color = K.track);
    canvas.drawRect(Rect.fromLTRB(0, 0, x, size.height), Paint()..color = K.orchid);
    // Intro and credits: a lighter piece of the same bar.
    for (final (from, to) in parts()) {
      canvas.drawRect(Rect.fromLTRB(size.width * from.clamp(0, 1), 0, size.width * to.clamp(0, 1), size.height), Paint()..color = const Color(0x66FFFFFF));
    }
    canvas.restore();
    canvas.drawCircle(Offset(x, y), large() ? 10 : 8, Paint()..color = Colors.white);
    if (focused()) canvas.drawCircle(Offset(x, y), 15, Paint()..style = PaintingStyle.stroke..strokeWidth = 3..color = Colors.white);
  }

  @override
  bool shouldRepaint(covariant _BarPainter old) => true;
}

/// A button of the player: an icon, with its word where there is room.
class _Tool extends StatefulWidget {
  final IconData icon;
  final String name;
  final String? word;
  final bool active;
  final VoidCallback onTap;
  const _Tool(this.icon, this.name, {this.word, this.active = false, required this.onTap});
  @override
  State<_Tool> createState() => _ToolState();
}

class _ToolState extends State<_Tool> {
  bool _on = false;
  @override
  Widget build(BuildContext context) {
    final word = widget.word != null && MediaQuery.sizeOf(context).width >= 900, color = _on ? Colors.black : widget.active ? K.orchid : K.text;
    return Semantics(
      button: true,
      label: widget.name,
      excludeSemantics: true,
      onTap: widget.onTap,
      child: Tappable(
        look: FocusLook.own,
        pressScale: .95,
        onFocus: (f) => setState(() => _on = f),
        onTap: widget.onTap,
        child: Container(
          height: K.touch,
          constraints: const BoxConstraints(minWidth: K.touch),
          padding: EdgeInsets.symmetric(horizontal: word ? 12 : 0),
          decoration: BoxDecoration(color: _on ? Colors.white : null, borderRadius: BorderRadius.circular(K.rControl)),
          child: Row(mainAxisSize: MainAxisSize.min, mainAxisAlignment: MainAxisAlignment.center, children: [
            Icon(widget.icon, size: 24, color: color),
            if (word) ...[const SizedBox(width: 8), Text(widget.word!, style: K.label.copyWith(color: color))],
          ]),
        ),
      ),
    );
  }
}

/// Ten seconds back or on; the arrow gives a turn.
class _Jump extends StatefulWidget {
  final IconData icon;
  final String name;
  final bool back;
  final double size;
  final VoidCallback onTap;
  const _Jump(this.icon, this.name, {this.back = false, this.size = K.touch, required this.onTap});
  @override
  State<_Jump> createState() => _JumpState();
}

class _JumpState extends State<_Jump> with SingleTickerProviderStateMixin {
  late final AnimationController _turn = AnimationController(vsync: this, duration: const Duration(milliseconds: 250), value: 1);

  @override
  void dispose() {
    _turn.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
        animation: _turn,
        builder: (_, child) => Transform.rotate(angle: (widget.back ? -1 : 1) * 40 / 180 * math.pi * (1 - KMotion.spring.transform(_turn.value)), child: child),
        child: RoundIcon(widget.icon, tooltip: widget.name, size: widget.size, iconSize: widget.size * (widget.size > K.touch ? .66 : .58), onTap: () {
          if (Motion.of(context) == MotionLevel.full) _turn.forward(from: 0);
          widget.onTap();
        }),
      );
}

/// Comes from below or from the side while it appears.
class _Appear extends StatelessWidget {
  final double rise, aside;
  final Widget child;
  const _Appear({this.rise = 0, this.aside = 0, required this.child});
  @override
  Widget build(BuildContext context) => TweenAnimationBuilder<double>(
        tween: Tween(begin: 0, end: 1),
        duration: Motion.simple(context) ? Duration.zero : KMotion.wide,
        curve: KMotion.soft,
        builder: (_, v, child) => Opacity(opacity: v.clamp(0, 1), child: Transform.translate(offset: Offset(aside * (1 - v), rise * (1 - v)), child: child)),
        child: child,
      );
}

/// Play or pause, for a moment in the middle of a tv.
class _Sign extends StatelessWidget {
  final IconData icon;
  const _Sign(this.icon, {super.key});
  @override
  Widget build(BuildContext context) => TweenAnimationBuilder<double>(
        tween: Tween(begin: 0, end: 1),
        duration: KMotion.hero,
        curve: K.ease,
        builder: (_, v, child) => Opacity(opacity: 1 - v, child: Transform.scale(scale: .8 + .55 * v, child: child)),
        child: DecoratedBox(decoration: const BoxDecoration(color: Color(0x99000000), shape: BoxShape.circle), child: SizedBox(width: 96, height: 96, child: Icon(icon, size: 64, color: Colors.white))),
      );
}

/// Nothing at first: most waits are over before you notice. Then a ring, and after a while the reason.
class _Waiting extends StatefulWidget {
  final bool recovering, converting;
  const _Waiting({required this.recovering, required this.converting});
  @override
  State<_Waiting> createState() => _WaitingState();
}

class _WaitingState extends State<_Waiting> {
  bool _ring = false, _reason = false;
  late final _timers = [Timer(const Duration(milliseconds: 500), () => setState(() => _ring = true)), Timer(const Duration(seconds: 4), () => setState(() => _reason = true))];

  @override
  void initState() {
    super.initState();
    _timers.length; // starts them
  }

  @override
  void dispose() {
    for (final t in _timers) {
      t.cancel();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final text = widget.recovering
        ? 'Verbinding herstellen…'
        : !_reason
            ? null
            : widget.converting
                ? 'De server zet de film om, dit duurt even.'
                : 'Het laden duurt langer dan normaal.';
    return Stack(alignment: Alignment.center, children: [
      if (_ring || widget.recovering) const SizedBox(width: 88, height: 88, child: CircularProgressIndicator(strokeWidth: 3, color: K.orchid, semanticsLabel: 'Laden')),
      if (text != null)
        Transform.translate(
          offset: const Offset(0, 76),
          child: Semantics(liveRegion: true, child: Container(padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6), decoration: BoxDecoration(color: const Color(0xB3000000), borderRadius: BorderRadius.circular(K.rControl)), child: Text(text, textAlign: TextAlign.center))),
        ),
    ]);
  }
}

/// One thumbnail out of the server's preview sheets, for the position being sought.
class _TrickThumb extends StatelessWidget {
  final Json info;
  final double seconds;
  const _TrickThumb(this.info, this.seconds);

  @override
  Widget build(BuildContext context) {
    final w = numOf(info['width']), h = numOf(info['height']);
    final cols = (info['cols'] as num).toInt(), rows = (info['rows'] as num).toInt();
    final count = math.max(1, (info['count'] as num).toInt()), interval = math.max(1.0, numOf(info['interval']));
    final idx = math.min(count - 1, seconds ~/ interval), per = cols * rows, pos = idx % per;
    final url = api.abs('${info['base']}${idx ~/ per + 1}.jpg')!;
    return Column(mainAxisSize: MainAxisSize.min, children: [
      Container(
        width: w,
        height: h,
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(color: Colors.black, borderRadius: BorderRadius.circular(K.rImage)),
        // The sheet is drawn at full size and shifted so only the wanted cell shows.
        child: OverflowBox(
          alignment: Alignment.topLeft,
          minWidth: w * cols,
          maxWidth: w * cols,
          minHeight: h * rows,
          maxHeight: h * rows,
          child: Transform.translate(
            offset: Offset(-(pos % cols) * w, -(pos ~/ cols) * h),
            child: Image.network(url, width: w * cols, height: h * rows, fit: BoxFit.fill, gaplessPlayback: true, errorBuilder: (_, __, ___) => const SizedBox.shrink()),
          ),
        ),
      ),
      const SizedBox(height: 6),
      Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        decoration: BoxDecoration(color: Colors.black87, borderRadius: BorderRadius.circular(6)),
        child: Text(fmtTime(seconds), style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14, fontFeatures: K.digits)),
      ),
    ]);
  }
}
