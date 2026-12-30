import 'dart:ui' show lerpDouble;

import 'package:audio_service/audio_service.dart';
import 'package:flutter/material.dart';
import 'package:flutter/physics.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:just_audio/just_audio.dart' show LoopMode;
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';

import '../data/models.dart';
import '../player/handler.dart';
import '../widgets/common.dart';
import '../widgets/cover.dart';
import 'home.dart';
import 'library.dart';
import 'player.dart';
import 'search.dart';

/// The navigator inside the shell: pages open above the tabs but below the
/// mini player and the navigation bar, so both stay in reach.
final shellNavigator = GlobalKey<NavigatorState>();

_ShellState? _live;

/// Opens the big player; from the mini player when there is one.
void openPlayer(BuildContext context) {
  final shell = _live;
  shell == null ? Navigator.of(context).push(MusicRoute(const PlayerScreen())) : shell._move(true);
}

void closePlayer() => _live?._move(false);

/// Goes to a tab, for a button somewhere on a page.
void goToTab(int i) => _live?._go(i);

/// The song before (-1) or after (1) the current one, as swiping finds it.
Track? neighbour(int d) {
  final at = audio.currentIndex, all = audio.entries;
  if (at == null || all.length < 2) return null;
  final i = at + d;
  if (i >= 0 && i < all.length) return all[i].track;
  return audio.loopMode == LoopMode.off ? null : all[i < 0 ? all.length - 1 : 0].track;
}

/// Swiping always goes to the other song, also halfway one.
Future<void> step(int d) async {
  if (d > 0) return audio.skipToNext();
  if (audio.position > const Duration(seconds: 4)) await audio.seek(Duration.zero);
  await audio.skipToPrevious();
}

class Shell extends StatefulWidget {
  const Shell({super.key});
  @override
  State<Shell> createState() => _ShellState();
}

/// Where the big player is: put away, on its way under a finger, or open.
enum _Phase { closed, moving, open }

class _ShellState extends State<Shell> with TickerProviderStateMixin {
  /// The one place that knows which tab is open; bar and page both follow it.
  final _tab = ValueNotifier<int>(0);
  late final _tabFade = AnimationController(vsync: this, duration: const Duration(milliseconds: 180), value: 1);
  final _heroes = HeroController(createRectTween: (a, b) => RectTween(begin: a, end: b));
  static const _pages = [HomeScreen(), SearchScreen(), LibraryScreen()];

  /// 0: only the mini player, 1: the big player fills the screen.
  late final _open = AnimationController.unbounded(vsync: this, value: 0);
  final _phase = ValueNotifier(_Phase.closed);
  final _stack = GlobalKey(), _paper = GlobalKey(), _small = GlobalKey(), _big = GlobalKey();

  /// How high the bars at the bottom are, and the buttons of the player: messages stay above them.
  final _bars = ValueNotifier<double>(64), _controls = ValueNotifier<double>(0);

  @override
  void initState() {
    super.initState();
    _live = this;
  }

  @override
  void dispose() {
    if (_live == this) _live = null;
    for (final c in [_tab, _phase, _bars, _controls]) {
      c.dispose();
    }
    _tabFade.dispose();
    _open.dispose();
    _heroes.dispose();
    super.dispose();
  }

  void _go(int i) {
    shellNavigator.currentState?.popUntil((r) => r.isFirst);
    _show(i);
  }

  void _show(int i) {
    if (_tab.value == i) return;
    _tab.value = i;
    if (Motion.of(context) != MotionLevel.off) _tabFade.forward(from: 0);
  }

  /// Back: first the big player, then the page on top, then to Home, then out of the app (the music plays on).
  void _back() {
    final nav = shellNavigator.currentState;
    if (_phase.value != _Phase.closed && _target) {
      _move(false);
    } else if (nav != null && nav.canPop()) {
      nav.maybePop();
    } else if (_tab.value != 0) {
      _show(0);
    } else {
      SystemNavigator.pop();
    }
  }

  // --- the big player ---
  bool _target = false;

  /// Opens or closes from wherever it is now, at the speed the finger had.
  void _move(bool open, [double speed = 0]) {
    if (!open && _phase.value == _Phase.closed || open && audio.current == null) return;
    _target = open;
    final to = open ? 1.0 : 0.0;
    void done() {
      if (!mounted) return;
      _open.value = to;
      _phase.value = open ? _Phase.open : _Phase.closed;
    }

    if (Motion.of(context) == MotionLevel.off) return done();
    _phase.value = _Phase.moving;
    _open.animateWith(SpringSimulation(KMotion.openClose, _open.value, to, speed, snapToEnd: true)).then((_) => done());
  }

  double _from = 0;
  void _dragStart(DragStartDetails d) {
    if (audio.current == null) return;
    _open.stop();
    _from = _open.value.clamp(0.0, 1.0);
    _phase.value = _Phase.moving;
    _dragged = 0;
  }

  double _dragged = 0;
  double get _way => MediaQuery.sizeOf(context).height * .8;
  void _drag(DragUpdateDetails d) {
    if (_phase.value != _Phase.moving) return;
    _dragged += d.delta.dy;
    _open.value = (_from - _dragged / _way).clamp(0.0, 1.0);
  }

  void _dragEnd(DragEndDetails d) {
    if (_phase.value != _Phase.moving) return;
    final v = -d.velocity.pixelsPerSecond.dy;
    _move(v.abs() > 350 ? v > 0 : _open.value > .5, v / _way);
  }

  Rect? _rect(GlobalKey key, GlobalKey area) {
    final box = key.currentContext?.findRenderObject(), on = area.currentContext?.findRenderObject();
    if (box is! RenderBox || on is! RenderBox || !box.attached || !box.hasSize) return null;
    return MatrixUtils.transformRect(box.getTransformTo(on), Offset.zero & box.size);
  }

  static Animatable<double> _span(double a, double b) => Animatable.fromCallback((t) => ((t - a) / (b - a)).clamp(0.0, 1.0));
  late final Animation<double> _miniFade = _open.drive(_span(.33, 0)), _sheetFade = _open.drive(_span(0, .14)), _contentFade = _open.drive(_span(.35, .85));

  /// The cover on its way between the mini player and the big one. Only a transform moves it.
  Widget _flying(BuildContext context, double p) {
    final small = _rect(_small, _stack), big = _rect(_big, _paper), cover = audio.current?.cover;
    if (small == null) return const SizedBox.shrink();
    final to = big ?? small, size = big?.width ?? small.width;
    final at = Offset.lerp(small.topLeft, to.topLeft, p)!, scale = lerpDouble(small.width, to.width, p)! / size;
    return Positioned(
      left: 0,
      top: 0,
      child: IgnorePointer(
        child: Transform(
          transform: Matrix4.translationValues(at.dx, at.dy, 0)..scaleByDouble(scale, scale, 1, 1),
          child: ExcludeSemantics(child: Cover(cover, size: size, from: 44)),
        ),
      ),
    );
  }

  Widget _player(BuildContext context) => ValueListenableBuilder<_Phase>(
        valueListenable: _phase,
        builder: (context, phase, _) {
          if (phase == _Phase.closed) return const SizedBox.shrink();
          final screen = GestureDetector(
            onVerticalDragStart: _dragStart,
            onVerticalDragUpdate: _drag,
            onVerticalDragEnd: _dragEnd,
            onVerticalDragCancel: () => _phase.value == _Phase.moving && !_open.isAnimating ? _move(_target) : null,
            child: RepaintBoundary(key: _paper, child: PlayerScreen(onClose: () => _move(false), content: _contentFade, coverKey: _big, coverVisible: phase == _Phase.open, onControls: (h) => _controls.value = h)),
          );
          return AnimatedBuilder(
            animation: _open,
            child: FadeTransition(opacity: _sheetFade, child: screen),
            builder: (context, child) {
              final p = _open.value.clamp(0.0, 1.0);
              return Stack(children: [
                Positioned.fill(child: Transform.translate(offset: Offset(0, (1 - p) * (MediaQuery.sizeOf(context).height - _bars.value)), child: child)),
                if (phase == _Phase.moving) _flying(context, p),
              ]);
            },
          );
        },
      );

  Widget _inside() => ValueListenableBuilder<_Phase>(
        valueListenable: _phase,
        builder: (context, phase, child) {
          final open = phase == _Phase.open;
          return TickerMode(enabled: !open, child: Offstage(offstage: open, child: ExcludeFocus(excluding: phase != _Phase.closed, child: child!)));
        },
        child: Scaffold(
          extendBody: true, // lists go on under the mini player; they get its height as padding
          body: HeroControllerScope.none(
            child: Navigator(
              key: shellNavigator,
              observers: [_heroes],
              onGenerateRoute: (_) => MusicRoute(ValueListenableBuilder<int>(valueListenable: _tab, builder: (_, i, __) => FadeTransition(opacity: _tabFade, child: Material(type: MaterialType.transparency, child: IndexedStack(index: i, children: _pages))))),
            ),
          ),
          bottomNavigationBar: MeasuredHeight(
            onChange: (h) => _bars.value = h,
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              FadeTransition(
                opacity: _miniFade,
                child: ValueListenableBuilder<_Phase>(
                  valueListenable: _phase,
                  builder: (_, phase, __) => MiniPlayer(coverKey: _small, coverVisible: phase == _Phase.closed, onOpen: () => _move(true), onDragStart: _dragStart, onDrag: _drag, onDragEnd: _dragEnd),
                ),
              ),
              ValueListenableBuilder<int>(
                valueListenable: _tab,
                builder: (_, i, __) => KNavBar(const [('Home', Icons.home_outlined), ('Zoeken', Icons.search_rounded), ('Bibliotheek', Icons.library_music_outlined)], index: i, onChanged: _go),
              ),
            ]),
          ),
        ),
      );

  @override
  Widget build(BuildContext context) {
    final media = MediaQuery.of(context);
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _back();
      },
      // The outer one only carries the messages: over everything, and above the buttons at the bottom.
      child: Scaffold(
        resizeToAvoidBottomInset: false,
        extendBody: true,
        body: MediaQuery(data: media, child: Stack(key: _stack, fit: StackFit.expand, children: [_inside(), _player(context)])),
        bottomNavigationBar: ListenableBuilder(
          listenable: Listenable.merge([_bars, _controls, _phase]),
          builder: (_, __) {
            final h = _phase.value == _Phase.open ? _controls.value : _bars.value;
            return IgnorePointer(child: SizedBox(height: h > media.viewInsets.bottom ? h : media.viewInsets.bottom));
          },
        ),
      ),
    );
  }
}

/// Tells how high its child became, after every change.
class MeasuredHeight extends SingleChildRenderObjectWidget {
  final ValueChanged<double> onChange;
  const MeasuredHeight({super.key, required this.onChange, required super.child});
  @override
  RenderObject createRenderObject(BuildContext context) => RenderMeasured(onChange);
  @override
  void updateRenderObject(BuildContext context, RenderMeasured renderObject) => renderObject.onChange = onChange;
}

/// See [MeasuredHeight].
class RenderMeasured extends RenderProxyBox {
  ValueChanged<double> onChange;
  double? _was;
  RenderMeasured(this.onChange);
  @override
  void performLayout() {
    super.performLayout();
    if (size.height == _was) return;
    final h = _was = size.height;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (attached) onChange(h);
    });
  }
}

/// Above the navigation bar: what is playing. Tap or swipe up for the big player, sideways for another song.
class MiniPlayer extends StatefulWidget {
  final Key? coverKey;
  final bool coverVisible;
  final VoidCallback? onOpen;
  final GestureDragStartCallback? onDragStart;
  final GestureDragUpdateCallback? onDrag;
  final GestureDragEndCallback? onDragEnd;
  const MiniPlayer({super.key, this.coverKey, this.coverVisible = true, this.onOpen, this.onDragStart, this.onDrag, this.onDragEnd});
  @override
  State<MiniPlayer> createState() => _MiniPlayerState();
}

class _MiniPlayerState extends State<MiniPlayer> {
  double _x = 0;

  void _sideways(DragEndDetails d) {
    final v = d.velocity.pixelsPerSecond.dx;
    if (_x.abs() > 50 || v.abs() > 600) step((_x.abs() > 50 ? _x : v) < 0 ? 1 : -1);
    _x = 0;
  }

  Widget _text(Track t) => ValueListenableBuilder<String?>(
        valueListenable: audio.problem,
        builder: (_, p, __) => Column(key: ValueKey(t.id), crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
          Text(t.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.label.copyWith(fontSize: 14, height: 1.35)),
          Text(p ?? t.artist, maxLines: 1, overflow: TextOverflow.ellipsis, style: small.copyWith(color: p == null ? K.onImage : const Color(0xFFFFC2C6))),
        ]),
      );

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<MediaItem?>(
      stream: audio.mediaItem,
      builder: (context, snap) {
        final t = Track.ofItem(snap.data);
        if (t == null) return const SizedBox.shrink();
        return Align(
          heightFactor: 1,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 656),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
              child: Semantics(
                container: true,
                button: true,
                label: 'Speler openen',
                customSemanticsActions: {const CustomSemanticsAction(label: 'Volgende'): audio.skipToNext, const CustomSemanticsAction(label: 'Vorige'): audio.skipToPrevious},
                child: GestureDetector(
                  onTap: widget.onOpen ?? () => openPlayer(context),
                  onVerticalDragStart: widget.onDragStart,
                  onVerticalDragUpdate: widget.onDrag,
                  onVerticalDragEnd: widget.onDragEnd,
                  onHorizontalDragUpdate: (d) => _x += d.delta.dx,
                  onHorizontalDragEnd: _sideways,
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(K.rControl),
                    child: Stack(children: [
                      Positioned.fill(child: CoverTint(t.cover, builder: (_, c) => TintLayer(BoxDecoration(color: coverTint(c, KTint.album))))),
                      ConstrainedBox(
                        constraints: const BoxConstraints(minHeight: 60),
                        child: Padding(
                          padding: const EdgeInsets.fromLTRB(8, 6, 4, 6),
                          child: Row(children: [
                            Visibility.maintain(visible: widget.coverVisible, child: Cover(t.cover, key: widget.coverKey, size: 44, radius: 4)),
                            const SizedBox(width: 12),
                            Expanded(child: AnimatedSwitcher(duration: K.dur(context, KMotion.base), layoutBuilder: (now, old) => Stack(alignment: Alignment.centerLeft, children: [...old, if (now != null) now]), child: _text(t))),
                            LikeButton(t.id, color: K.text),
                            PlayingBuilder(
                              builder: (_, on) => IconButton(tooltip: on ? 'Pauzeren' : 'Afspelen', constraints: const BoxConstraints(minWidth: K.touch, minHeight: K.touch), icon: PlayPause(on, size: 30), onPressed: on ? audio.pause : audio.play),
                            ),
                            if (MediaQuery.sizeOf(context).width >= 600) IconButton(tooltip: 'Volgende', color: K.text, icon: const Icon(Icons.skip_next_rounded, size: 28), onPressed: audio.skipToNext),
                          ]),
                        ),
                      ),
                      Positioned(left: 8, right: 8, bottom: 0, child: _Line(t)),
                    ]),
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}

/// How far the song is, as a thin line; only the line itself is drawn again.
class _Line extends StatelessWidget {
  final Track track;
  const _Line(this.track);
  @override
  Widget build(BuildContext context) => RepaintBoundary(
        child: SizedBox(
          height: 2,
          child: ColoredBox(
            color: const Color(0x40FFFFFF),
            child: StreamBuilder<Duration>(
              stream: audio.positionStream,
              builder: (_, pos) => Transform.scale(
                scaleX: track.duration > 0 ? ((pos.data?.inMilliseconds ?? 0) / 1000 / track.duration).clamp(0.0, 1.0) : 0,
                alignment: Alignment.centerLeft,
                child: const ColoredBox(color: Colors.white),
              ),
            ),
          ),
        ),
      );
}
