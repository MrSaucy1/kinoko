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
import '../widgets/common.dart';

export '../player/request.dart';

/// Completes when the player is closed again and the last position has reached
/// the server, so whoever refreshes afterwards shows where the viewer stopped.
Future<void> openPlayer(BuildContext context, PlayRequest req) async {
  await Navigator.of(context, rootNavigator: true).push(PageRouteBuilder<void>(
    pageBuilder: (_, __, ___) => PlayerScreen(req),
    transitionsBuilder: (_, a, __, child) => FadeTransition(opacity: a, child: child),
    transitionDuration: const Duration(milliseconds: 320),
  ));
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
  double? _dragging;
  int _repeats = 0;
  bool _intro = false, _next = false;
  late final AnimationController _countdown = AnimationController(vsync: this, duration: PlaybackController.upNextDelay);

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
      if (mounted) Navigator.of(context).maybePop();
    };
    c.onStopped = (message) {
      if (!mounted) return;
      final nav = Navigator.of(context), messenger = ScaffoldMessenger.maybeOf(context), route = ModalRoute.of(context);
      nav.popUntil((r) => r == route); // an open sheet first
      nav.maybePop();
      messenger?.showSnackBar(SnackBar(content: Text(message)));
    };
    c.onReaction = _react;
    _audioFocus = AudioFocus(c);
    c.addListener(_onChange);
    c.start().then((_) {
      if (mounted) _wake();
    });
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
    _hideTimer = Timer(const Duration(seconds: 4), () {
      if (!mounted || !c.wantsToPlay || c.phase != PlayPhase.ready || _roomPanel || c.room?.vote != null) return;
      final inside = _controlsFocus.hasFocus; // hidden buttons cannot keep it
      setState(() => _controls = false);
      if (inside || !_next && !_intro) (Device.isTv && _next ? _nextFocus : Device.isTv && _intro ? _skipFocus : _rootFocus).requestFocus();
    });
  }

  void _togglePlay() {
    c.togglePlay();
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
      Navigator.of(context).maybePop();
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
  Future<void> _sheet(String title, List<Widget> Function(BuildContext) children) {
    _hideTimer?.cancel();
    return showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      constraints: BoxConstraints(maxWidth: 520, maxHeight: MediaQuery.sizeOf(context).height * 0.86),
      builder: (ctx) => SafeArea(
        child: ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(12, 16, 12, 16), children: [
          Padding(padding: const EdgeInsets.fromLTRB(10, 0, 10, 8), child: Text(title, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800))),
          ...children(ctx),
        ]),
      ),
    ).whenComplete(_wake);
  }

  Widget _option(BuildContext ctx, String label, {String? trailing, bool selected = false, IconData? icon, required VoidCallback onTap, bool autofocus = false}) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Tappable(
        autofocus: autofocus,
        radius: 10,
        focusScale: 1.02,
        onTap: () {
          Navigator.pop(ctx);
          onTap();
        },
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
          decoration: BoxDecoration(color: selected ? K.violet.withValues(alpha: 0.18) : Colors.transparent, borderRadius: BorderRadius.circular(10)),
          child: Row(children: [
            if (icon != null) ...[Icon(icon, size: 20, color: K.muted), const SizedBox(width: 10)],
            Expanded(child: Text(label, style: TextStyle(fontWeight: selected ? FontWeight.w700 : FontWeight.w500, color: selected ? K.orchid : K.text))),
            if (trailing != null) Text(trailing, style: const TextStyle(color: K.faint, fontSize: 13)),
            if (selected) const Padding(padding: EdgeInsets.only(left: 8), child: Icon(Icons.check_rounded, color: K.orchid, size: 20)),
          ]),
        ),
      ),
    );
  }

  Widget _heading(String text) => Padding(
        padding: const EdgeInsets.fromLTRB(12, 14, 12, 4),
        child: Text(text.toUpperCase(), style: const TextStyle(fontSize: 11.5, letterSpacing: 1.2, color: K.faint, fontWeight: FontWeight.w700)),
      );

  void _openSubtitles() {
    final embedded = c.embeddedSubs, pictures = c.pictureSubs;
    final current = c.serverSubLabel == null ? c.engine.subtitleId : null;
    final server = _isOffline ? const <Json>[] : listOf(c.source?['subtitles']);
    _sheet('Ondertitels', (ctx) => [
          _option(ctx, 'Uit', selected: current == null && c.serverSubLabel == null && !c.pictureChosen, autofocus: true, onTap: c.subtitlesOff),
          if (embedded.isNotEmpty) _heading('In het bestand'),
          for (final t in embedded) _option(ctx, t.label, selected: current == t.id, onTap: () => c.setEmbeddedSub(t)),
          if (server.isNotEmpty) _heading('Van de server'),
          for (final s in server) _option(ctx, s['label'].toString(), selected: c.serverSubLabel == s['label'], onTap: () => c.setServerSub(s)),
          if (pictures.isNotEmpty) ...[
            _heading('Als plaatjes'),
            for (final s in pictures) _option(ctx, pictureLabel(s), selected: c.burnedSub == s['index'], onTap: () => c.setPictureSub(s)),
            const Padding(padding: EdgeInsets.fromLTRB(12, 2, 12, 0), child: Text('De server moet de film hiervoor omzetten. Dat kan even duren.', style: TextStyle(color: K.faint, fontSize: 12.5))),
          ],
          if (!_isLive) ...[
            _heading('Weergave'),
            _option(ctx, 'Grootte, kleur en plaats', icon: Icons.text_fields_rounded, onTap: _openLooks),
            if (!_isOffline)
              _option(ctx, 'Vertaal anderstalige stukken, ook als ondertitels uit staan', selected: c.prefs.forcedSubs, onTap: () => c.prefs.set('forcedSubs', !c.prefs.forcedSubs)),
            _heading('Timing'),
            StatefulBuilder(
              builder: (ctx, set) => Padding(
                padding: const EdgeInsets.fromLTRB(12, 4, 12, 4),
                child: Row(children: [
                  KButton('−0,1 s', onTap: () => set(() => c.shiftSubs(-100))),
                  Expanded(child: Text(c.subOffsetMs == 0 ? 'Gelijk' : '${c.subOffsetMs > 0 ? '+' : '−'}${(c.subOffsetMs.abs() / 1000).toStringAsFixed(1).replaceAll('.', ',')} s', textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.w700))),
                  KButton('+0,1 s', onTap: () => set(() => c.shiftSubs(100))),
                  const SizedBox(width: 8),
                  KButton('Herstel', onTap: c.subOffsetMs == 0 ? null : () => set(() => c.shiftSubs(0))),
                ]),
              ),
            ),
            const Padding(padding: EdgeInsets.fromLTRB(12, 2, 12, 0), child: Text('Komen de ondertitels te vroeg? Kies +. Te laat? Kies −.', style: TextStyle(color: K.faint, fontSize: 12.5))),
          ],
          if (!_isOffline && !_isLive && !_isExtra) ...[
            _heading('Meer'),
            _option(ctx, 'Online zoeken (Nederlands & Engels)', icon: Icons.travel_explore_rounded, onTap: _searchSubtitles),
          ],
        ]);
  }

  /// Stays open while choosing, so the difference can be seen behind it.
  void _openLooks() => _sheet('Weergave van ondertitels', (ctx) => [
        StatefulBuilder(
          builder: (ctx, set) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            for (final look in PlayerPrefs.looks.entries) ...[
              _heading(look.value.$1),
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 4, 12, 4),
                child: Wrap(spacing: 8, runSpacing: 8, children: [
                  for (final o in look.value.$2.entries)
                    Pill(o.value, selected: c.prefs[look.key] == o.key, autofocus: Device.isTv && look.key == 'subSize' && c.prefs[look.key] == o.key, onTap: () {
                      c.prefs.set(look.key, o.key);
                      set(() {});
                    }),
                ]),
              ),
            ],
            const Padding(padding: EdgeInsets.fromLTRB(12, 10, 12, 0), child: Text('Geldt voor je account, op al je apparaten.', style: TextStyle(color: K.faint, fontSize: 12.5))),
          ]),
        ),
      ]);

  void _openChapters() {
    final now = c.chapter;
    _sheet('Hoofdstukken', (ctx) => [
          for (final x in c.chapters)
            _option(ctx, (x['title'] ?? '').toString(), trailing: fmtTime(numOf(x['start'])), selected: identical(x, now), autofocus: now == null ? identical(x, c.chapters.first) : identical(x, now), onTap: () => c.seekTo(numOf(x['start']))),
        ]);
  }

  Future<void> _searchSubtitles() async {
    final results = await c.searchSubtitles();
    if (!mounted || results.isEmpty) return;
    _sheet('Gevonden ondertitels', (ctx) => [
          for (final s in results) _option(ctx, s['label'].toString(), icon: Icons.download_rounded, autofocus: s == results.first, onTap: () => c.addFoundSubtitle(s)),
        ]);
  }

  void _openQuality() {
    final cur = c.currentVersion;
    final direct = c.direct;
    final audioTracks = direct ? c.engine.audioTracks : const <MediaTrack>[];
    final playing = direct ? 'original' : c.source?['quality']?.toString();
    _sheet('Versie en kwaliteit', (ctx) => [
          if (c.versions.length > 1 && !_isGuest) ...[
            _heading('Versie'),
            for (final v in c.versions)
              _option(ctx, '${v['resolution']} · ${fmtBitrate(v['bitrate'] as num?)}${v['best'] == true ? '  ★ beste' : ''}', trailing: (v['server'] as Json)['name'].toString(), selected: v['fileId'] == c.fileId, onTap: () => c.setVersion((v['fileId'] as num).toInt())),
          ],
          if (cur != null) ...[
            _heading('Kwaliteit'),
            for (final q in c.qualities)
              _option(ctx, qualityLabels[q] ?? q, trailing: q == 'original' ? fmtBitrate(cur['bitrate'] as num?) : 'omgezet op de server', selected: playing == q, autofocus: playing == q, onTap: () => c.setQuality(q)),
          ],
          if (audioTracks.length > 1) ...[
            _heading('Audio'),
            for (final t in audioTracks) _option(ctx, t.label, selected: c.engine.audioId == t.id, onTap: () => c.setAudioTrack(t)),
          ] else if (!direct && cur != null && listOf(cur['audio']).length > 1) ...[
            _heading('Audio'),
            for (final a in listOf(cur['audio']))
              _option(ctx, '${(a['lang'] ?? 'und').toString().toUpperCase()} · ${(a['codec'] ?? '').toString().toUpperCase()}', selected: a['index'] == c.audioIndex, onTap: () => c.setServerAudio(a)),
          ],
          if (c.isShow) ...[
            _heading('Volgende aflevering'),
            _option(ctx, 'Vanzelf starten', selected: c.prefs.autoNext, onTap: () => c.prefs.set('autoNext', !c.prefs.autoNext)),
          ],
          if (cur != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 14, 12, 0),
              child: Text('Bron: ${(cur['server'] as Json)['name']}${direct ? ' · direct afgespeeld' : c.remuxed ? ' · origineel beeld, in een andere verpakking' : ' · wordt live omgezet'}', style: const TextStyle(color: K.faint, fontSize: 12.5)),
            ),
        ]);
  }

  // ---------------------------------------------------------------- watch together
  Widget _voteView(Json v) {
    final options = listOf(v['options']);
    final counts = (v['counts'] as Json?) ?? const {};
    final left = math.max(0, ((numOf(v['endsAt']) - DateTime.now().millisecondsSinceEpoch) / 1000).round());
    return ColoredBox(
      color: const Color(0xF207050C),
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Text('Welke film wordt het?', style: TextStyle(fontSize: 24, fontWeight: FontWeight.w800)),
            const SizedBox(height: 6),
            Text('Iedereen stemt. Bij een meerderheid of als de tijd om is start de winnaar · ${left > 0 ? 'nog $left s' : 'de stemmen worden geteld…'}', textAlign: TextAlign.center, style: const TextStyle(color: K.muted)),
            const SizedBox(height: 18),
            Row(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              for (final o in options)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  child: Tappable(
                    radius: 14,
                    focusScale: 1.06,
                    autofocus: Device.isTv && o == options.first,
                    onTap: () => c.room?.castVote((o['id'] as num).toInt()),
                    child: Container(
                      width: Device.isTv ? 170 : 120,
                      padding: const EdgeInsets.all(8),
                      decoration: BoxDecoration(color: K.surface, borderRadius: BorderRadius.circular(14), border: Border.all(color: c.room?.myVote == o['id'] ? K.orchid : K.line, width: 2)),
                      child: Column(children: [
                        AspectRatio(aspectRatio: 2 / 3, child: ClipRRect(borderRadius: BorderRadius.circular(8), child: NetImage(o['poster'], fallbackText: (o['title'] ?? '').toString()))),
                        const SizedBox(height: 6),
                        Text((o['title'] ?? '').toString(), maxLines: 2, textAlign: TextAlign.center, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13)),
                        Text('${counts['${o['id']}'] ?? 0} ${(counts['${o['id']}'] ?? 0) == 1 ? 'stem' : 'stemmen'}', style: const TextStyle(color: K.lilac, fontWeight: FontWeight.w700, fontSize: 12.5)),
                      ]),
                    ),
                  ),
                ),
            ]),
            const SizedBox(height: 18),
            Row(mainAxisSize: MainAxisSize.min, children: [
              if (!_isGuest) KButton('Uitnodigen', icon: Icons.link_rounded, onTap: _showInvite),
              const SizedBox(width: 10),
              KButton('Sluiten', onTap: () => Navigator.maybePop(context)),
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
    showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Nodig iemand uit'),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('Stuur de link, of laat de ander deze code invullen in de Kinoko-app bij Profiel → Samen kijken.', style: TextStyle(color: K.muted)),
          const SizedBox(height: 16),
          Center(child: Text(code, style: const TextStyle(fontSize: 38, fontWeight: FontWeight.w800, letterSpacing: 6))),
          const SizedBox(height: 12),
          SelectableText(link, style: const TextStyle(color: K.orchid, fontSize: 13)),
        ]),
        actions: [
          TextButton(
            autofocus: true,
            onPressed: () {
              Clipboard.setData(ClipboardData(text: link));
              Navigator.pop(ctx);
              c.flash('Link gekopieerd');
            },
            child: const Text('Kopieer link'),
          ),
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Sluiten')),
        ],
      ),
    );
  }

  // ---------------------------------------------------------------- build
  @override
  Widget build(BuildContext context) {
    return PopScope(
      onPopInvokedWithResult: (popped, _) {
        if (popped) c.leave();
      },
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

  Widget _layout(Widget picture) {
    final failed = c.phase == PlayPhase.failed;
    final trick = c.source?['trickplay'];
    return Row(children: [
      Expanded(
        child: Stack(fit: StackFit.expand, children: [
          picture,
          if (failed) _errorView() else ...[
            if (c.phase != PlayPhase.ready || c.buffering)
              Center(
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  const SizedBox(width: 54, height: 54, child: CircularProgressIndicator(strokeWidth: 4, color: K.orchid)),
                  if (c.phase == PlayPhase.recovering) const Padding(padding: EdgeInsets.only(top: 16), child: Text('Verbinding herstellen…')),
                ]),
              ),
            IgnorePointer(
              ignoring: !_controls,
              child: ExcludeFocus(
                excluding: !_controls,
                child: AnimatedOpacity(opacity: _controls ? 1 : 0, duration: const Duration(milliseconds: 300), child: Focus(focusNode: _controlsFocus, child: _controlsView())),
              ),
            ),
            if (trick is Map)
              Positioned(
                left: 0,
                right: 0,
                bottom: Device.isTv ? 150 : 110,
                child: Center(
                  child: IgnorePointer(
                    child: ValueListenableBuilder(
                      valueListenable: c.seekTarget,
                      builder: (_, to, __) => (_dragging ?? to) == null ? const SizedBox.shrink() : _TrickThumb(trick.cast<String, dynamic>(), _dragging ?? to!),
                    ),
                  ),
                ),
              ),
            if (c.room?.vote != null) Positioned.fill(child: _voteView(c.room!.vote!)),
            if (c.inIntro) _skipIntro(),
            if (c.upNext) _upNextCard(),
            for (final r in _reactions) _reactionView(r),
            if (c.toast != null)
              Positioned(
                top: 24,
                left: 0,
                right: 0,
                child: Center(
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 9),
                    decoration: BoxDecoration(color: K.surface.withValues(alpha: 0.92), borderRadius: BorderRadius.circular(99), border: Border.all(color: K.line)),
                    child: Text(c.toast!, style: const TextStyle(fontSize: 13.5)),
                  ),
                ),
              ),
          ],
        ]),
      ),
      if (c.room != null && _roomPanel) _roomPanelView(),
    ]);
  }

  Widget _errorView() => Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Icon(Icons.error_outline_rounded, size: 48, color: K.bad),
            const SizedBox(height: 12),
            Text(c.error ?? '', textAlign: TextAlign.center),
            const SizedBox(height: 18),
            Wrap(spacing: 10, runSpacing: 10, alignment: WrapAlignment.center, children: [
              KButton('Opnieuw proberen', icon: Icons.refresh_rounded, autofocus: true, onTap: c.play),
              KButton('Terug', onTap: () => Navigator.of(context).maybePop()),
            ]),
          ]),
        ),
      );

  /// Times and the bar. Follows the position by itself, without the rest of the screen.
  Widget _timeline() {
    final intro = c.markers['intro'] as Json?;
    return ListenableBuilder(
      listenable: Listenable.merge([c.position, c.duration, c.seekTarget, _barFocus]),
      builder: (context, _) {
        final d = math.max(1.0, c.duration.value.inMilliseconds / 1000);
        final value = (_dragging ?? c.seconds).clamp(0.0, d).toDouble();
        final focused = _barFocus.hasFocus;
        return Row(children: [
          Text(fmtTime(value), style: const TextStyle(fontFeatures: [FontFeature.tabularFigures()], fontSize: 13)),
          Expanded(
            child: Stack(alignment: Alignment.center, children: [
              if (intro != null)
                Positioned.fill(
                  child: IgnorePointer(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 24),
                      child: LayoutBuilder(builder: (_, box) {
                        final from = (numOf(intro['start']) / d).clamp(0.0, 1.0), to = (numOf(intro['end']) / d).clamp(0.0, 1.0);
                        return Stack(children: [
                          Positioned(left: box.maxWidth * from, width: math.max(3, box.maxWidth * (to - from)), top: box.maxHeight / 2 - 2, height: 4, child: const ColoredBox(color: K.gold)),
                        ]);
                      }),
                    ),
                  ),
                ),
              SliderTheme(
                data: SliderTheme.of(context).copyWith(trackHeight: focused ? 7 : 4, activeTrackColor: K.orchid, inactiveTrackColor: Colors.white24, thumbColor: focused ? K.lilac : Colors.white, overlayColor: K.violet.withValues(alpha: 0.3)),
                child: Focus(
                  focusNode: _barFocus,
                  canRequestFocus: Device.isTv,
                  onKeyEvent: _onBarKey,
                  child: ExcludeFocus(
                    child: Slider(
                      value: value,
                      max: d,
                      onChangeStart: (v) => _hideTimer?.cancel(),
                      onChanged: (v) => setState(() => _dragging = v),
                      onChangeEnd: (v) {
                        setState(() => _dragging = null);
                        c.seekTo(v);
                        _wake();
                      },
                    ),
                  ),
                ),
              ),
            ]),
          ),
          Text(fmtTime(d), style: const TextStyle(fontFeatures: [FontFeature.tabularFigures()], fontSize: 13, color: K.muted)),
        ]);
      },
    );
  }

  Widget _controlsView() {
    return DecoratedBox(
      decoration: const BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xCC000000), Colors.transparent, Colors.transparent, Color(0xE6000000)], stops: [0, 0.25, 0.6, 1])),
      child: SafeArea(
        child: Padding(
          padding: EdgeInsets.symmetric(horizontal: Device.isTv ? 40 : 14, vertical: Device.isTv ? 26 : 8),
          child: Column(children: [
            Row(children: [
              RoundIcon(Icons.arrow_back_rounded, tooltip: 'Terug', onTap: () => Navigator.of(context).maybePop()),
              const SizedBox(width: 14),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(c.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
                  if (c.subtitle.isNotEmpty) Text(c.subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: K.muted, fontSize: 13.5)),
                ]),
              ),
              if (c.room != null) ...[
                if (!_isGuest) RoundIcon(Icons.person_add_alt_1_rounded, tooltip: 'Uitnodigen', onTap: _showInvite),
                const SizedBox(width: 8),
                RoundIcon(Icons.forum_rounded, tooltip: 'Chat', active: _roomPanel, onTap: () => setState(() => _roomPanel = !_roomPanel)),
              ] else if (!_isLive && !_isOffline && !_isExtra && c.fileId != null)
                RoundIcon(Icons.groups_rounded, tooltip: 'Samen kijken', onTap: _startRoom),
            ]),
            const Spacer(),
            if (!_isLive) ...[_timeline(), const SizedBox(height: 4)],
            // Upright or in split screen there may be no room for all of them.
            FittedBox(
              fit: BoxFit.scaleDown,
              child: Row(children: [
                if (!_isLive) ...[
                  RoundIcon(Icons.replay_10_rounded, tooltip: '10 seconden terug', onTap: () => _jump(-10)),
                  const SizedBox(width: 14),
                ],
                Semantics(
                  button: true,
                  label: c.wantsToPlay ? 'Pauzeren' : 'Afspelen',
                  child: Tappable(
                    focusNode: _playFocus,
                    onTap: _togglePlay,
                    radius: 40,
                    focusScale: 1.1,
                    child: Container(
                      width: 64,
                      height: 64,
                      decoration: const BoxDecoration(shape: BoxShape.circle, color: K.lilac),
                      child: Icon(c.wantsToPlay ? Icons.pause_rounded : Icons.play_arrow_rounded, size: 38, color: const Color(0xFF150B28)),
                    ),
                  ),
                ),
                if (!_isLive) ...[
                  const SizedBox(width: 14),
                  RoundIcon(Icons.forward_10_rounded, tooltip: '10 seconden vooruit', onTap: () => _jump(10)),
                  if (c.nextEpisode != null) ...[const SizedBox(width: 14), RoundIcon(Icons.skip_next_rounded, tooltip: 'Volgende aflevering', onTap: c.goNext)],
                  const SizedBox(width: 28),
                  if (!Device.isTv && c.room == null && !_isOffline && !_isExtra && c.fileId != null) ...[
                    RoundIcon(Icons.cast_rounded, tooltip: 'Afspelen op…', onTap: () => showCastSheet(context, {'fileId': c.fileId, 'quality': c.quality, 'position': c.seconds}, onStarted: c.pause)),
                    const SizedBox(width: 14),
                  ],
                  if (c.chapters.isNotEmpty) ...[RoundIcon(Icons.format_list_bulleted_rounded, tooltip: 'Hoofdstukken', onTap: _openChapters), const SizedBox(width: 14)],
                  RoundIcon(Icons.subtitles_rounded, tooltip: 'Ondertitels', onTap: _openSubtitles),
                  if (!_isOffline && !_isExtra) ...[const SizedBox(width: 14), RoundIcon(Icons.tune_rounded, tooltip: 'Versie en kwaliteit', onTap: _openQuality)],
                ],
              ]),
            ),
          ]),
        ),
      ),
    );
  }

  Widget _skipIntro() {
    return Positioned(
      right: Device.isTv ? 48 : 20,
      bottom: Device.isTv ? 150 : 110,
      child: TweenAnimationBuilder<double>(
        tween: Tween(begin: 0, end: 1),
        duration: const Duration(milliseconds: 380),
        curve: K.ease,
        builder: (_, v, child) => Opacity(opacity: v, child: Transform.translate(offset: Offset(30 * (1 - v), 0), child: child)),
        child: Tappable(
          focusNode: _skipFocus,
          radius: 14,
          onTap: c.skipIntro,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 14),
            decoration: BoxDecoration(color: K.lilac, borderRadius: BorderRadius.circular(14)),
            child: const Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(Icons.fast_forward_rounded, color: Color(0xFF150B28)),
              SizedBox(width: 8),
              Text('Intro overslaan', style: TextStyle(color: Color(0xFF150B28), fontWeight: FontWeight.w800, fontSize: 15)),
            ]),
          ),
        ),
      ),
    );
  }

  Widget _upNextCard() {
    final next = c.nextEpisode;
    if (next == null) return const SizedBox.shrink();
    return Positioned(
      right: Device.isTv ? 48 : 20,
      bottom: Device.isTv ? 150 : 100,
      width: math.min(380, MediaQuery.sizeOf(context).width - 40),
      child: TweenAnimationBuilder<double>(
        tween: Tween(begin: 0, end: 1),
        duration: const Duration(milliseconds: 600),
        curve: Curves.easeOutBack,
        builder: (_, v, child) => Opacity(opacity: v.clamp(0, 1).toDouble(), child: Transform.translate(offset: Offset(0, 40 * (1 - v)), child: Transform.scale(scale: 0.9 + 0.1 * v, alignment: Alignment.bottomRight, child: child))),
        child: Container(
          clipBehavior: Clip.antiAlias,
          decoration: BoxDecoration(color: K.surface.withValues(alpha: 0.96), borderRadius: BorderRadius.circular(18), border: Border.all(color: K.line), boxShadow: const [BoxShadow(color: Colors.black87, blurRadius: 40)]),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            if (!Device.isTv || MediaQuery.sizeOf(context).height > 500) SizedBox(height: 96, width: double.infinity, child: NetImage(next['still'], alignment: Alignment.topCenter)),
            Padding(
              padding: const EdgeInsets.all(14),
              child: Row(children: [
                Tappable(
                  focusNode: _nextFocus,
                  onTap: () => c.goNext(auto: true),
                  radius: 40,
                  focusScale: 1.12,
                  child: SizedBox(
                    width: 58,
                    height: 58,
                    child: AnimatedBuilder(
                      animation: _countdown,
                      builder: (_, __) => CustomPaint(
                        painter: _RingPainter(_countdown.value),
                        child: Center(child: c.prefs.autoNext ? Text('${(8 * (1 - _countdown.value)).ceil()}', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)) : const Icon(Icons.play_arrow_rounded, size: 30)),
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    const Text('VOLGENDE AFLEVERING', style: TextStyle(color: K.orchid, fontSize: 11, letterSpacing: 1, fontWeight: FontWeight.w800)),
                    Text('S${next['season']} · A${next['episode']} — ${next['name']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
                    const SizedBox(height: 6),
                    Tappable(
                      radius: 8,
                      onTap: () {
                        c.dismissUpNext();
                        if (_controls) _wake(focus: _playFocus);
                      },
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                        decoration: BoxDecoration(color: K.surface3, borderRadius: BorderRadius.circular(8)),
                        child: const Text('Aftiteling bekijken', style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
                      ),
                    ),
                  ]),
                ),
              ]),
            ),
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
      color: const Color(0xFF0D0916),
      child: SafeArea(
        left: false,
        child: Column(children: [
          Padding(
            padding: const EdgeInsets.all(14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [const Expanded(child: Text('Samen kijken', style: TextStyle(fontWeight: FontWeight.w800))), Badge2(room.code)]),
              const SizedBox(height: 10),
              Wrap(spacing: 6, runSpacing: 6, children: [
                for (final m in room.members)
                  Container(
                    width: 30,
                    height: 30,
                    alignment: Alignment.center,
                    decoration: BoxDecoration(gradient: K.gradient, borderRadius: BorderRadius.circular(9)),
                    child: Text((m['name'] ?? '?').toString().characters.first.toUpperCase(), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 13)),
                  ),
              ]),
            ]),
          ),
          const Divider(height: 1, color: K.line),
          Expanded(
            child: ListView(reverse: true, padding: const EdgeInsets.all(14), children: [
              for (final m in room.log.reversed)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: m.system
                      ? Text(m.text, textAlign: TextAlign.center, style: const TextStyle(color: K.faint, fontSize: 12.5))
                      : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(m.from, style: const TextStyle(color: K.orchid, fontSize: 12.5, fontWeight: FontWeight.w700)), Text(m.text)]),
                ),
            ]),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 8),
            child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
              for (final e in const ['😂', '😱', '😍', '👏', '🔥', '😢'])
                Tappable(radius: 10, focusScale: 1.2, onTap: () => room.react(e), child: Padding(padding: const EdgeInsets.all(6), child: Text(e, style: const TextStyle(fontSize: 22)))),
            ]),
          ),
          if (!Device.isTv)
            Padding(
              padding: const EdgeInsets.all(10),
              child: TextField(
                controller: _chat,
                textInputAction: TextInputAction.send,
                decoration: const InputDecoration(hintText: 'Bericht…', isDense: true),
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

class _RingPainter extends CustomPainter {
  final double t;
  _RingPainter(this.t);

  @override
  void paint(Canvas canvas, Size size) {
    final c = size.center(Offset.zero), r = size.width / 2 - 3;
    canvas.drawCircle(c, r, Paint()..style = PaintingStyle.stroke..strokeWidth = 4..color = Colors.white24);
    canvas.drawArc(
      Rect.fromCircle(center: c, radius: r),
      -math.pi / 2,
      2 * math.pi * t,
      false,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 4
        ..strokeCap = StrokeCap.round
        ..shader = const SweepGradient(colors: [Color(0xFFA855F7), Color(0xFFE879F9), Color(0xFFA855F7)]).createShader(Rect.fromCircle(center: c, radius: r)),
    );
  }

  @override
  bool shouldRepaint(covariant _RingPainter old) => old.t != t;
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
        decoration: BoxDecoration(color: Colors.black, borderRadius: BorderRadius.circular(10), border: Border.all(color: Colors.white70, width: 2)),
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
        child: Text(fmtTime(seconds), style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13)),
      ),
    ]);
  }
}
