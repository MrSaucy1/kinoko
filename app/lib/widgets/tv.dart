import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show ScrollCacheExtent;
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/theme.dart';
import 'cards.dart';
import 'common.dart';

/// Makes text fields passable with a remote. A field keeps the arrow keys for
/// its cursor, which would trap the focus: here up and down leave it, and so do
/// left and right once the cursor is at that end.
class TvKeys extends StatefulWidget {
  final Widget child;
  const TvKeys({super.key, required this.child});
  @override
  State<TvKeys> createState() => _TvKeysState();

  static final _ok = {LogicalKeyboardKey.select, LogicalKeyboardKey.enter, LogicalKeyboardKey.gameButtonA};

  static KeyEventResult _onKey(FocusNode node, KeyEvent event) {
    if (event is KeyUpEvent) return KeyEventResult.ignored;
    // Still holding OK from a long press: that is not a press on what opened.
    if (event is KeyRepeatEvent && _ok.contains(event.logicalKey)) return KeyEventResult.handled;
    final focus = FocusManager.instance.primaryFocus;
    final field = focus?.context?.findAncestorStateOfType<EditableTextState>();
    if (focus == null || field == null) return KeyEventResult.ignored;
    final text = field.textEditingValue, at = text.selection;
    final key = event.logicalKey;
    final to = key == LogicalKeyboardKey.arrowDown
        ? TraversalDirection.down
        : key == LogicalKeyboardKey.arrowUp
            ? TraversalDirection.up
            : key == LogicalKeyboardKey.arrowLeft && (!at.isValid || at.isCollapsed && at.start == 0)
                ? TraversalDirection.left
                : key == LogicalKeyboardKey.arrowRight && (!at.isValid || at.isCollapsed && at.end == text.text.length)
                    ? TraversalDirection.right
                    : null;
    if (to == null) return KeyEventResult.ignored;
    focus.focusInDirection(to);
    return KeyEventResult.handled;
  }
}

class _TvKeysState extends State<TvKeys> {
  @override
  void initState() {
    super.initState();
    // There is no finger: the focus shows from the first moment, not only after a key.
    if (Device.isTv) FocusManager.instance.highlightStrategy = FocusHighlightStrategy.alwaysTraditional;
  }

  @override
  void dispose() {
    FocusManager.instance.highlightStrategy = FocusHighlightStrategy.automatic;
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Device.isTv ? Focus(canRequestFocus: false, skipTraversal: true, onKeyEvent: TvKeys._onKey, child: widget.child) : widget.child;
}

/// The tv screens are drawn for 960 dp; on a wider one the cards grow along.
double tvScale(BuildContext context) => (MediaQuery.sizeOf(context).width / 960).clamp(1.0, 1.6);

const tvLeft = 88.0; // next to the menu
const tvEdge = 48.0, tvTop = 27.0; // free of text and buttons: some tvs cut the edges off

/// A row for the remote. The white line walks along to two thirds of the screen; from there it stays, and the
/// row moves under it. Going back to a row returns to the card you left.
class TvRow extends StatefulWidget {
  final int count;
  final double itemWidth, gap, pad;
  final Widget Function(BuildContext, int index, FocusNode node, ValueChanged<bool> onFocus) builder;
  final ValueChanged<int>? onFocus;

  /// Up (-1) or down (1); false lets the page find its own way.
  final bool Function(int)? onLeave;
  final bool autofocus;

  /// The card to go back to, when the row was away for a while.
  final int start;
  const TvRow({super.key, required this.count, required this.itemWidth, required this.pad, required this.builder, this.gap = 14, this.onFocus, this.onLeave, this.autofocus = false, this.start = 0});
  @override
  State<TvRow> createState() => TvRowState();
}

class TvRowState extends State<TvRow> {
  final _scroll = ScrollController();
  final _nodes = <int, FocusNode>{};
  late int _at = widget.start, _left = widget.start; // the card with the focus, and the one it was on when it went away

  @override
  void initState() {
    super.initState();
    if (_at > 0) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _show(_at, jump: true);
      });
    }
    if (widget.autofocus) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        // Not when the viewer went elsewhere while it loaded.
        if (mounted && (FocusScope.of(context).focusedChild == null)) focus();
      });
    }
  }

  @override
  void dispose() {
    _scroll.dispose();
    for (final n in _nodes.values) {
      n.dispose();
    }
    super.dispose();
  }

  FocusNode _node(int i) => _nodes[i] ??= FocusNode(debugLabel: 'card-$i');

  /// To the card that had the focus last.
  void focus() => _go(_at.clamp(0, widget.count - 1));

  void _go(int i) {
    final node = _node(i);
    if (node.context != null) return node.requestFocus();
    _show(i, jump: true); // it is not built that far away
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) node.requestFocus();
    });
  }

  void _show(int i, {bool jump = false}) {
    if (!_scroll.hasClients) return;
    final p = _scroll.position, right = widget.pad + i * (widget.itemWidth + widget.gap) + widget.itemWidth;
    // The full extent is only known once everything is built, so count it.
    final most = math.max(0.0, 2 * widget.pad + widget.count * (widget.itemWidth + widget.gap) - widget.gap - p.viewportDimension);
    final to = (right - p.viewportDimension * 2 / 3).clamp(0.0, most);
    if ((to - p.pixels).abs() < 1) return;
    final level = Motion.of(context);
    if (jump || level == MotionLevel.off) return _scroll.jumpTo(to);
    final simple = level == MotionLevel.simple;
    _scroll.animateTo(to, duration: Duration(milliseconds: simple ? 160 : 280), curve: simple ? K.ease : KMotion.soft);
  }

  void _focused(int i, bool on) {
    if (!on) return;
    _at = i;
    _show(i);
    widget.onFocus?.call(i);
  }

  KeyEventResult _onKey(FocusNode _, KeyEvent event) {
    if (event is KeyUpEvent) return KeyEventResult.ignored;
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.arrowRight) {
      if (_at < widget.count - 1) _go(_at + 1);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowLeft && _at > 0) {
      _go(_at - 1);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowUp && (widget.onLeave?.call(-1) ?? false)) return KeyEventResult.handled;
    if (key == LogicalKeyboardKey.arrowDown && (widget.onLeave?.call(1) ?? false)) return KeyEventResult.handled;
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) => Focus(
        canRequestFocus: false,
        skipTraversal: true,
        onKeyEvent: _onKey,
        // Whatever card is nearest to where the focus came from: go on where the viewer was.
        onFocusChange: (on) {
          if (!on) {
            _left = _at;
          } else if (_left < widget.count && !_node(_left).hasFocus) {
            _go(_left);
          }
        },
        child: RepaintBoundary(
          child: ListView.separated(
            controller: _scroll,
            scrollDirection: Axis.horizontal,
            clipBehavior: Clip.none,
            scrollCacheExtent: const ScrollCacheExtent.pixels(500),
            padding: EdgeInsets.symmetric(horizontal: widget.pad),
            itemCount: widget.count,
            separatorBuilder: (_, __) => SizedBox(width: widget.gap),
            itemBuilder: (context, i) => widget.builder(context, i, _node(i), (on) => _focused(i, on)),
          ),
        ),
      );
}

/// The picture of a title at the top right of a tv screen, running out into black.
class TvBackdrop extends StatelessWidget {
  final Json? item;

  /// Over the picture, under the shadow: a trailer.
  final Widget? over;
  const TvBackdrop(this.item, {super.key, this.over});

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context), path = item?['backdrop'], simple = Motion.simple(context);
    return SizedBox(
      width: size.width,
      height: size.height * .68,
      child: Stack(children: [
        Positioned(
          left: size.width * .28,
          right: 0,
          top: 0,
          bottom: 0,
          child: AnimatedSwitcher(
            duration: simple ? Duration.zero : KMotion.wide,
            layoutBuilder: (now, before) => Stack(fit: StackFit.expand, children: [...before, if (now != null) now]),
            child: path == null ? const SizedBox.expand(key: ValueKey('')) : NetImage(path, key: ValueKey(path), alignment: Alignment.topCenter, most: simple ? 640 : 1280),
          ),
        ),
        if (over != null) Positioned(left: size.width * .28, right: 0, top: 0, bottom: 0, child: over!),
        // One layer that never moves.
        const Positioned.fill(
          child: RepaintBoundary(
            child: DecoratedBox(
              decoration: BoxDecoration(gradient: LinearGradient(begin: Alignment.bottomCenter, end: Alignment.topCenter, colors: [K.bg, Color(0x00000000)], stops: [0, .46])),
              child: DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient(colors: [K.bg, K.bg, Color(0x9E000000), Color(0x00000000)], stops: [0, .28, .42, .76]))),
            ),
          ),
        ),
      ]),
    );
  }
}

/// Name, facts and two lines of what it is about; always ends at the same height.
class TvAbout extends StatelessWidget {
  final Json item;

  /// What is left to see instead of the year.
  final bool left;
  const TvAbout(this.item, {super.key, this.left = false});

  @override
  Widget build(BuildContext context) => LayoutBuilder(
        builder: (context, box) => FittedBox(
          fit: BoxFit.scaleDown,
          alignment: Alignment.bottomLeft,
          child: SizedBox(
            width: box.maxWidth,
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              Semantics(header: true, child: Text((item['title'] ?? '').toString(), maxLines: 2, overflow: TextOverflow.ellipsis, style: K.film)),
              const SizedBox(height: 12),
              Wrap(spacing: 20, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: facts(item, left: left)),
              if ((item['overview'] ?? '') != '') ...[
                const SizedBox(height: 8),
                ConstrainedBox(constraints: const BoxConstraints(maxWidth: 440), child: Text(item['overview'].toString(), maxLines: 2, overflow: TextOverflow.ellipsis, style: K.story.copyWith(height: 1.4, color: K.onImage))),
              ],
            ]),
          ),
        ),
      );
}

/// Letters to walk through with the remote, six next to each other.
class LetterPad extends StatelessWidget {
  final ValueChanged<String> onLetter;
  final VoidCallback onBack, onClear;
  const LetterPad({super.key, required this.onLetter, required this.onBack, required this.onClear});

  static const _letters = 'abcdefghijklmnopqrstuvwxyz0123456789';

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, box) {
        final w = (box.maxWidth - 5 * 4) / 6;
        Widget key(String text, VoidCallback onTap, {double span = 1, IconData? icon, String? name, bool first = false}) => _Key(text, icon: icon, name: name, width: w * span + 4 * (span - 1), autofocus: first, onTap: onTap);
        return FocusTraversalGroup(
          child: Wrap(spacing: 4, runSpacing: 4, children: [
            for (final (i, l) in _letters.split('').indexed) key(l, () => onLetter(l), first: i == 0),
            key('spatie', () => onLetter(' '), span: 2, icon: Icons.space_bar_rounded, name: 'Spatie'),
            key('wis', onBack, span: 2, icon: Icons.backspace_outlined, name: 'Laatste letter wissen'),
            key('leeg', onClear, span: 2, icon: Icons.close_rounded, name: 'Alles wissen'),
          ]),
        );
      });
}

class _Key extends StatefulWidget {
  final String text;
  final IconData? icon;
  final String? name;
  final double width;
  final bool autofocus;
  final VoidCallback onTap;
  const _Key(this.text, {this.icon, this.name, required this.width, required this.autofocus, required this.onTap});
  @override
  State<_Key> createState() => _KeyState();
}

class _KeyState extends State<_Key> {
  bool _on = false;
  @override
  Widget build(BuildContext context) {
    final fg = _on ? Colors.black : K.text;
    return Semantics(
      button: true,
      label: widget.name,
      excludeSemantics: widget.name != null,
      child: Tappable(
        autofocus: widget.autofocus,
        look: FocusLook.own,
        reveal: false,
        onFocus: (f) => setState(() => _on = f),
        onTap: widget.onTap,
        child: Container(
          width: widget.width,
          height: 40,
          alignment: Alignment.center,
          decoration: BoxDecoration(color: _on ? Colors.white : K.surface2, borderRadius: BorderRadius.circular(K.rControl)),
          child: widget.icon != null ? Icon(widget.icon, size: 22, color: fg) : Text(widget.text, style: K.label.copyWith(fontSize: 18, height: 1.1, color: fg)),
        ),
      ),
    );
  }
}
