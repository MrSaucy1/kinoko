import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'api.dart';
import 'cover_image.dart';
import 'theme.dart';

export 'controls.dart';
export 'tint.dart';

/// Where the focus of a remote or keyboard shows on something you can press.
enum FocusLook {
  /// A white line around it; inside a [FocusRingArea] one line that glides along.
  ring,

  /// The child shows it itself, with [Tappable.onFocus].
  own,
}

/// Anything you can press. It gives way a little under a finger; with a remote or keyboard a white line
/// shows where you are.
class Tappable extends StatefulWidget {
  final Widget child;
  final VoidCallback? onTap;
  final VoidCallback? onLongPress;
  final ValueChanged<bool>? onFocus;
  final bool autofocus;
  final double radius;
  final double pressScale;
  final FocusLook look;

  /// Whether the page scrolls to it when it gets the focus.
  final bool reveal;
  final FocusNode? focusNode;

  const Tappable({
    super.key,
    required this.child,
    required this.onTap,
    this.onLongPress,
    this.onFocus,
    this.autofocus = false,
    this.radius = K.rImage,
    this.pressScale = 0.97,
    this.look = FocusLook.ring,
    this.reveal = true,
    this.focusNode,
  });

  @override
  State<Tappable> createState() => _TappableState();
}

class _TappableState extends State<Tappable> {
  bool _focused = false;
  bool _pressed = false;
  Timer? _hold;
  FocusRingAreaState? _area; // the one that shows this has the focus

  static const _keys = {
    SingleActivator(LogicalKeyboardKey.select, includeRepeats: false): ActivateIntent(),
    SingleActivator(LogicalKeyboardKey.enter, includeRepeats: false): ActivateIntent(),
    SingleActivator(LogicalKeyboardKey.gameButtonA, includeRepeats: false): ActivateIntent(),
  };
  static final _ok = {LogicalKeyboardKey.select, LogicalKeyboardKey.enter, LogicalKeyboardKey.gameButtonA};

  /// Only when there is something to hold for: OK acts on letting go, and holding it is a long press.
  KeyEventResult _onKey(FocusNode node, KeyEvent event) {
    if (!_ok.contains(event.logicalKey)) return KeyEventResult.ignored;
    if (event is KeyDownEvent) {
      _hold?.cancel();
      _hold = Timer(const Duration(milliseconds: 550), () => widget.onLongPress?.call());
    } else if (event is KeyUpEvent) {
      final short = _hold?.isActive ?? false;
      _hold?.cancel();
      _hold = null;
      if (short) widget.onTap?.call();
    }
    return KeyEventResult.handled;
  }

  @override
  void dispose() {
    _hold?.cancel();
    _area?.release(this);
    super.dispose();
  }

  void _setFocus(bool f) {
    if (f == _focused) return;
    if (!f) _hold?.cancel();
    setState(() => _focused = f);
    final area = FocusRingArea.maybeOf(context);
    if (f && widget.look == FocusLook.ring) {
      _area = area?..show(this, widget.radius);
    } else if (f) {
      area?.hide();
    } else {
      _area?.release(this);
      _area = null;
    }
    widget.onFocus?.call(f);
    if (f && widget.reveal) {
      final part = context.getInheritedWidgetOfExactType<_Part>()?.context;
      Scrollable.ensureVisible(part ?? context, alignment: part == null ? 0.5 : 0, duration: K.dur(context, KMotion.base), curve: K.ease);
    }
  }

  void _press(bool down) {
    if (_pressed != down) setState(() => _pressed = down);
  }

  @override
  Widget build(BuildContext context) {
    if (widget.onLongPress == null) return _detector();
    return Focus(canRequestFocus: false, skipTraversal: true, onKeyEvent: _onKey, child: _detector());
  }

  Widget _detector() {
    final ring = _focused && _area == null && widget.look == FocusLook.ring;
    return FocusableActionDetector(
      focusNode: widget.focusNode,
      autofocus: widget.autofocus,
      enabled: widget.onTap != null,
      onShowFocusHighlight: _setFocus,
      mouseCursor: SystemMouseCursors.click,
      // With a long press [_onKey] decides; a shortcut here would be first.
      shortcuts: widget.onLongPress != null ? const {} : _keys,
      actions: {
        ActivateIntent: CallbackAction<ActivateIntent>(onInvoke: (_) {
          widget.onTap?.call();
          return null;
        }),
      },
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: widget.onTap,
        onLongPress: widget.onLongPress,
        onTapDown: widget.onTap == null ? null : (_) => _press(true),
        onTapUp: (_) => _press(false),
        onTapCancel: () => _press(false),
        child: AnimatedScale(
          scale: _pressed && Motion.of(context) != MotionLevel.off ? widget.pressScale : 1,
          duration: K.dur(context, _pressed ? KMotion.press : KMotion.base),
          curve: _pressed ? K.ease : KMotion.spring,
          child: CustomPaint(foregroundPainter: ring ? _RingPainter.still(widget.radius) : null, child: widget.child),
        ),
      ),
    );
  }
}

/// A part of a page that belongs together: focus on anything in it scrolls to the top of the part.
class FocusPart extends StatelessWidget {
  final Widget child;
  const FocusPart({super.key, required this.child});
  @override
  Widget build(BuildContext context) => _Part(context, child: child);
}

class _Part extends InheritedWidget {
  final BuildContext context;
  const _Part(this.context, {required super.child});
  @override
  bool updateShouldNotify(_Part old) => false;
}

/// One white line for all [Tappable]s in [child]: it glides from the one to the next and stays around the
/// one that has the focus, also while the page moves under it.
class FocusRingArea extends StatefulWidget {
  final Widget child;
  const FocusRingArea({super.key, required this.child});

  static FocusRingAreaState? maybeOf(BuildContext context) => context.getInheritedWidgetOfExactType<_RingScope>()?.state;

  @override
  State<FocusRingArea> createState() => FocusRingAreaState();
}

class _RingScope extends InheritedWidget {
  final FocusRingAreaState state;
  const _RingScope(this.state, {required super.child});
  @override
  bool updateShouldNotify(_RingScope old) => false;
}

class FocusRingAreaState extends State<FocusRingArea> with SingleTickerProviderStateMixin {
  late final AnimationController _glide = AnimationController(vsync: this, value: 1);
  final _moved = ValueNotifier(0);
  final _paper = GlobalKey();
  State? _on;
  double _radius = 0;
  Curve _curve = KMotion.spring;
  Rect? _from, _last;

  void show(State target, double radius) {
    _on = target;
    _radius = radius;
    _from = _last;
    final to = _where(), from = _from, level = Motion.of(context);
    final neighbour = to != null && from != null && (to.top - from.top).abs() < 12 && (to.left - from.left).abs() < from.width * 1.7;
    if (from == null || level == MotionLevel.off || (level == MotionLevel.simple && !neighbour)) {
      _glide.value = 1;
    } else {
      _curve = level == MotionLevel.simple ? K.ease : (neighbour ? KMotion.spring : KMotion.soft);
      _glide
        ..duration = level == MotionLevel.simple ? KMotion.fast : const Duration(milliseconds: 220)
        ..forward(from: 0);
    }
    _moved.value++;
  }

  /// [target] lost the focus; when nothing in here gets it, the line goes too.
  void release(State target) {
    if (_on != target) return;
    _on = null;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _on == null) hide();
    });
  }

  void hide() {
    _on = null;
    _from = _last = null;
    _moved.value++;
  }

  /// For movement that is not scrolling.
  void follow() => _moved.value++;

  Rect? _where() {
    final target = _on, area = _paper.currentContext?.findRenderObject();
    if (target == null || !target.mounted || area is! RenderBox) return null;
    final box = target.context.findRenderObject();
    if (box is! RenderBox || !box.attached || !box.hasSize) return null;
    return MatrixUtils.transformRect(box.getTransformTo(area), Offset.zero & box.size);
  }

  /// Where the line is in this frame.
  Rect? _now() {
    final to = _where(), from = _from;
    if (to == null) return null;
    return _last = _glide.isAnimating && from != null ? Rect.lerp(from, to, _curve.transform(_glide.value)) : to;
  }

  @override
  void dispose() {
    _glide.dispose();
    _moved.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => _RingScope(
        this,
        child: NotificationListener<ScrollNotification>(
          onNotification: (_) {
            _moved.value++;
            return false;
          },
          child: Stack(fit: StackFit.passthrough, children: [
            widget.child,
            Positioned.fill(child: IgnorePointer(child: RepaintBoundary(child: CustomPaint(key: _paper, painter: _RingPainter(this))))),
          ]),
        ),
      );
}

class _RingPainter extends CustomPainter {
  final FocusRingAreaState? area;
  final double radius;
  _RingPainter(FocusRingAreaState this.area)
      : radius = 0,
        super(repaint: Listenable.merge([area._glide, area._moved]));
  const _RingPainter.still(this.radius) : area = null;

  static const width = 3.0, gap = 3.0;

  @override
  void paint(Canvas canvas, Size size) {
    final around = area == null ? Offset.zero & size : area!._now();
    if (around == null) return;
    final r = area?._radius ?? radius;
    canvas.drawRRect(RRect.fromRectAndRadius(around.inflate(gap + width / 2), Radius.circular(math.min(r + gap + width / 2, around.shortestSide))), Paint()..color = Colors.white..style = PaintingStyle.stroke..strokeWidth = width);
  }

  @override
  bool shouldRepaint(covariant _RingPainter old) => old.area != area || old.radius != radius;
}

/// Whether the child has the focus of a remote or keyboard, for things that show it themselves.
class _Focusing extends StatefulWidget {
  final VoidCallback? onTap;
  final bool autofocus;
  final FocusNode? node;
  final double radius;
  final Widget Function(BuildContext, bool focused) builder;
  const _Focusing({required this.onTap, required this.builder, this.autofocus = false, this.node, this.radius = K.rControl});
  @override
  State<_Focusing> createState() => _FocusingState();
}

class _FocusingState extends State<_Focusing> {
  bool _on = false;
  @override
  Widget build(BuildContext context) => Tappable(
        onTap: widget.onTap,
        autofocus: widget.autofocus,
        focusNode: widget.node,
        radius: widget.radius,
        pressScale: 0.95,
        look: FocusLook.own,
        onFocus: (f) => setState(() => _on = f),
        child: AnimatedScale(
          scale: _on && Device.isTv && Motion.of(context) == MotionLevel.full ? 1.05 : 1,
          duration: K.dur(context, KMotion.base),
          curve: KMotion.spring,
          child: widget.builder(context, _on),
        ),
      );
}

const _ink = Color(0xFF0B0A0D); // on white

/// A button that says what it does. [primary]: the one main button of a screen. [quiet]: only purple text.
/// With the focus of a remote it is white with black text.
class KButton extends StatelessWidget {
  final String label;
  final IconData? icon;
  final VoidCallback? onTap;
  final bool primary, quiet;

  /// Takes something away: red text.
  final bool danger;
  final bool autofocus;
  final bool busy;
  final bool expand;
  final FocusNode? focusNode;

  const KButton(this.label, {super.key, this.icon, required this.onTap, this.primary = false, this.quiet = false, this.danger = false, this.autofocus = false, this.busy = false, this.expand = false, this.focusNode});

  @override
  Widget build(BuildContext context) => Semantics(
        button: true,
        enabled: onTap != null && !busy,
        child: Opacity(
          opacity: onTap == null ? 0.5 : 1,
          child: _Focusing(
            onTap: busy ? null : onTap,
            autofocus: autofocus,
            node: focusNode,
            builder: (context, focused) {
              final fg = focused ? _ink : primary ? Colors.white : danger ? K.bad : quiet ? K.orchid : K.text;
              return Container(
                constraints: const BoxConstraints(minHeight: K.touch, minWidth: K.touch),
                padding: EdgeInsets.symmetric(horizontal: quiet && !Device.isTv ? 8 : 20, vertical: 8),
                decoration: BoxDecoration(borderRadius: BorderRadius.circular(K.rControl), color: focused ? Colors.white : primary ? K.violet : quiet ? Colors.transparent : K.surface2),
                child: Row(mainAxisSize: expand ? MainAxisSize.max : MainAxisSize.min, mainAxisAlignment: MainAxisAlignment.center, children: [
                  if (busy)
                    SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2.4, color: fg))
                  else if (icon != null)
                    Icon(icon, size: 22, color: fg),
                  if (busy || icon != null) const SizedBox(width: 8),
                  Flexible(child: Text(label, maxLines: 2, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: K.label.copyWith(color: fg, height: 1.2, fontSize: Device.isTv ? 16 : 15))),
                ]),
              );
            },
          ),
        ),
      );
}

/// A button with only an icon: back, close, more and the fixed buttons of a player. [tooltip] is its name.
class RoundIcon extends StatelessWidget {
  final IconData icon;
  final VoidCallback? onTap;
  final String tooltip;
  final bool active;

  /// On a dark disc, for over a picture.
  final bool filled;
  final double size;
  final double? iconSize;
  final bool autofocus;
  final FocusNode? focusNode;
  const RoundIcon(this.icon, {super.key, required this.onTap, required this.tooltip, this.active = false, this.filled = false, this.size = K.touch, this.iconSize, this.autofocus = false, this.focusNode});

  @override
  Widget build(BuildContext context) => Semantics(
        button: true,
        enabled: onTap != null,
        label: tooltip,
        child: _Focusing(
          onTap: onTap,
          autofocus: autofocus,
          node: focusNode,
          radius: size,
          builder: (_, focused) => Container(
            width: size,
            height: size,
            decoration: BoxDecoration(shape: BoxShape.circle, color: focused ? Colors.white : filled ? const Color(0xB3121114) : Colors.transparent),
            child: Icon(icon, size: iconSize ?? 26, color: focused ? _ink : onTap == null ? K.line : active ? K.orchid : K.text),
          ),
        ),
      );
}

/// A choice in a row of choices: white when chosen. Drawn 36 high, pressed on 48.
class Pill extends StatelessWidget {
  final String label;
  final IconData? icon;
  final bool selected;
  final bool autofocus;
  final VoidCallback? onTap;
  const Pill(this.label, {super.key, this.icon, this.selected = false, this.autofocus = false, this.onTap});

  @override
  Widget build(BuildContext context) => Semantics(
        button: true,
        selected: selected,
        child: Tappable(
          onTap: onTap,
          autofocus: autofocus,
          radius: 18,
          pressScale: 0.95,
          look: FocusLook.own,
          child: Builder(builder: (context) {
            final focused = Focus.of(context).hasPrimaryFocus && FocusManager.instance.highlightMode == FocusHighlightMode.traditional;
            final fg = selected ? _ink : K.text;
            return Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              // Chosen is white here, so the focus is the line around it.
              child: CustomPaint(
                foregroundPainter: focused ? const _RingPainter.still(18) : null,
                child: Container(
                  constraints: const BoxConstraints(minHeight: 36, minWidth: 36),
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                  decoration: BoxDecoration(color: selected ? K.text : K.surface2, borderRadius: BorderRadius.circular(18)),
                  child: Row(mainAxisSize: MainAxisSize.min, mainAxisAlignment: MainAxisAlignment.center, children: [
                    if (icon != null) ...[Icon(icon, size: 18, color: fg), const SizedBox(width: 6)],
                    Flexible(child: Text(label, style: K.label.copyWith(fontWeight: FontWeight.w500, height: 1.3, color: fg))),
                  ]),
                ),
              ),
            );
          }),
        ),
      );
}

/// A small fact: a resolution, "Dit apparaat". [best]: the one that stands out.
class Badge2 extends StatelessWidget {
  final String label;
  final bool best;
  final Color? color;
  const Badge2(this.label, {super.key, this.best = false, this.color});

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        decoration: BoxDecoration(color: best ? K.violetTint : K.surface3, borderRadius: BorderRadius.circular(K.rImage)),
        child: Text(label, style: TextStyle(fontSize: Device.isTv ? 14 : 13, height: 1.4, fontWeight: FontWeight.w600, color: color ?? (best ? K.orchid : K.text))),
      );
}

/// How far along: 4 high, without moving by itself.
class KProgress extends StatelessWidget {
  final double value, height;
  const KProgress(this.value, {super.key, this.height = 4});
  @override
  Widget build(BuildContext context) => ClipRRect(
        borderRadius: BorderRadius.circular(height / 2),
        child: SizedBox(
          height: height,
          width: double.infinity,
          child: ColoredBox(color: K.track, child: FractionallySizedBox(alignment: Alignment.centerLeft, widthFactor: value.isFinite ? value.clamp(0.0, 1.0) : 0, child: const ColoredBox(color: K.orchid))),
        ),
      );
}

/// Where something is going to be. Breathes quietly, and only shows after a moment of waiting.
class KSkeleton extends StatefulWidget {
  final Widget child;
  const KSkeleton({super.key, required this.child});

  /// One grey block.
  static Widget block({double? width, double? height, double radius = K.rImage}) =>
      SizedBox(width: width, height: height, child: DecoratedBox(decoration: BoxDecoration(color: K.surface2, borderRadius: BorderRadius.circular(radius))));

  @override
  State<KSkeleton> createState() => _KSkeletonState();
}

class _KSkeletonState extends State<KSkeleton> with SingleTickerProviderStateMixin {
  // First the 200 ms of waiting, then in and out for as long as it takes.
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 200));
  bool _breathing = false;

  @override
  void initState() {
    super.initState();
    _c.forward().then((_) {
      if (!mounted) return;
      setState(() => _breathing = true);
      if (Motion.of(context) == MotionLevel.off) return;
      _c
        ..duration = const Duration(milliseconds: 1200)
        ..repeat(reverse: true);
    }, onError: (_) {});
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Semantics(
        label: 'Laden',
        child: ExcludeSemantics(child: FadeTransition(opacity: _breathing ? _c.drive(Tween(begin: 0.55, end: 1.0)) : const AlwaysStoppedAnimation(0), child: widget.child)),
      );
}

/// Lines of text to come; what a [Loader] shows when it is not told better.
class KSkeletonList extends StatelessWidget {
  final int rows;
  const KSkeletonList({super.key, this.rows = 6});
  @override
  Widget build(BuildContext context) => ListView(
        physics: const NeverScrollableScrollPhysics(),
        shrinkWrap: true,
        padding: EdgeInsets.all(K.pad(Device.isTv)),
        children: [
          for (var i = 0; i < rows; i++)
            Padding(
              padding: const EdgeInsets.only(bottom: 16),
              child: Row(children: [
                KSkeleton.block(width: 48, height: 48),
                const SizedBox(width: 12),
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [FractionallySizedBox(widthFactor: .6, child: KSkeleton.block(height: 14)), const SizedBox(height: 8), FractionallySizedBox(widthFactor: .4, child: KSkeleton.block(height: 12))])),
              ]),
            ),
        ],
      );
}

/// Nothing here, something went wrong, or not now: what it is, and what to do about it.
class KEmpty extends StatelessWidget {
  final String title, text;
  final List<Widget> actions;
  final EdgeInsets? padding;
  const KEmpty(this.title, this.text, {super.key, this.actions = const [], this.padding});

  @override
  Widget build(BuildContext context) => Align(
        alignment: Alignment.topLeft,
        child: SingleChildScrollView(
          padding: padding ?? EdgeInsets.fromLTRB(K.pad(Device.isTv), 24, K.pad(Device.isTv), 24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 480),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              if (title.isNotEmpty) Semantics(header: true, child: Text(title, style: K.heading.copyWith(fontSize: 20))),
              if (title.isNotEmpty && text.isNotEmpty) const SizedBox(height: 8),
              if (text.isNotEmpty) Text(text, style: const TextStyle(color: K.muted)),
              if (actions.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 16), child: Wrap(spacing: 8, runSpacing: 8, children: actions)),
            ]),
          ),
        ),
      );
}

/// Pictures dissolve into place; what is there already is not shown twice.
class NetImage extends StatelessWidget {
  final String? path;
  final BoxFit fit;
  final String? fallbackText;
  final Alignment alignment;

  /// Decoded no wider than this many real pixels, for a large picture on a small machine.
  final double? most;
  const NetImage(this.path, {super.key, this.fit = BoxFit.cover, this.fallbackText, this.alignment = Alignment.center, this.most});

  @override
  Widget build(BuildContext context) {
    final url = api.abs(path);
    final placeholder = Container(
      color: K.surface2,
      alignment: Alignment.center,
      padding: const EdgeInsets.all(8),
      child: fallbackText == null ? null : Text(fallbackText!, textAlign: TextAlign.center, maxLines: 4, overflow: TextOverflow.ellipsis, style: K.label.copyWith(fontSize: 14)),
    );
    if (url == null) return placeholder;
    return LayoutBuilder(builder: (context, box) {
      ImageProvider<Object> image = NetworkImage(url);
      if (box.hasBoundedWidth && box.hasBoundedHeight && !box.biggest.isEmpty) {
        final real = box.biggest * MediaQuery.devicePixelRatioOf(context);
        image = CoverImage(image, most == null ? real : real * math.min(1, most! / real.width));
      }
      return Image(
        image: image,
        fit: fit,
        alignment: alignment,
        gaplessPlayback: true,
        semanticLabel: fallbackText,
        excludeFromSemantics: fallbackText == null,
        errorBuilder: (_, __, ___) => placeholder,
        frameBuilder: (_, child, frame, sync) {
          if (sync) return child;
          return Stack(fit: StackFit.passthrough, children: [
            // Under the picture only until it is there; the label then comes from the picture.
            Positioned.fill(child: ExcludeSemantics(excluding: frame != null, child: placeholder)),
            AnimatedOpacity(opacity: frame == null ? 0 : 1, duration: K.dur(context, const Duration(milliseconds: 280)), child: child),
          ]);
        },
      );
    });
  }
}

class Logo extends StatelessWidget {
  final double size;
  const Logo({super.key, this.size = 22});

  @override
  Widget build(BuildContext context) {
    return Row(mainAxisSize: MainAxisSize.min, children: [
      Mushroom(size: size * 1.4),
      SizedBox(width: size * 0.4),
      Text('Kinoko', style: TextStyle(fontFamily: K.font, fontSize: size, fontWeight: FontWeight.w700, color: K.text)),
    ]);
  }
}

/// The Kinoko mark (kinoko = mushroom), drawn so it needs no image asset.
class Mushroom extends StatelessWidget {
  final double size;
  const Mushroom({super.key, this.size = 32});
  @override
  Widget build(BuildContext context) => SizedBox(width: size, height: size, child: CustomPaint(painter: _MushroomPainter()));
}

class _MushroomPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final s = size.width / 64;
    canvas.scale(s);
    final cap = Path()
      ..moveTo(32, 11)
      ..cubicTo(19, 11, 10, 19.5, 10, 29)
      ..cubicTo(10, 32.2, 12.2, 34, 15.5, 34)
      ..lineTo(48.5, 34)
      ..cubicTo(51.8, 34, 54, 32.2, 54, 29)
      ..cubicTo(54, 19.5, 45, 11, 32, 11)
      ..close();
    canvas.drawPath(cap, Paint()..color = const Color(0xFF8F63F5));
    final stem = Path()
      ..moveTo(26, 34)
      ..lineTo(38, 34)
      ..lineTo(40.2, 48.5)
      ..cubicTo(40.7, 51.5, 38.5, 54, 35.5, 54)
      ..lineTo(28.5, 54)
      ..cubicTo(25.5, 54, 23.3, 51.5, 23.8, 48.5)
      ..close();
    canvas.drawPath(stem, Paint()..color = K.text);
    final spot = Paint()..color = K.text;
    canvas.drawCircle(const Offset(23, 23), 3.2, spot);
    canvas.drawCircle(const Offset(35, 18.5), 2.3, spot);
    canvas.drawCircle(const Offset(43, 26), 2.7, spot);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

void showMessage(BuildContext context, Object message, {String? undo, VoidCallback? onUndo}) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(message.toString()), duration: const Duration(seconds: 5), persist: false, action: onUndo == null ? null : SnackBarAction(label: undo ?? 'Ongedaan maken', onPressed: onUndo)));
}

/// Loading / error wrapper used by every screen that fetches something.
class Loader<T> extends StatelessWidget {
  final Future<T> future;
  final Widget Function(BuildContext, T) builder;
  final VoidCallback? onRetry;

  /// The page in grey blocks, while waiting.
  final Widget? skeleton;
  const Loader({super.key, required this.future, required this.builder, this.onRetry, this.skeleton});

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<T>(
      future: future,
      builder: (context, snap) {
        // A retry keeps the old error until it is done; show that something happens.
        if (snap.hasError && snap.connectionState == ConnectionState.done) return KFailed(snap.error!, onRetry: onRetry);
        if (snap.hasError || !snap.hasData) return KSkeleton(child: skeleton ?? const KSkeletonList());
        return builder(context, snap.data as T);
      },
    );
  }
}

/// What went wrong, and another try.
class KFailed extends StatelessWidget {
  final Object error;
  final VoidCallback? onRetry;
  final EdgeInsets? padding;
  const KFailed(this.error, {super.key, this.onRetry, this.padding});
  @override
  Widget build(BuildContext context) => SafeArea(
        child: KEmpty('Dit lukt nu niet', error.toString(), padding: padding, actions: [if (onRetry != null) KButton('Opnieuw proberen', icon: Icons.refresh_rounded, onTap: onRetry, autofocus: Device.isTv)]),
      );
}
