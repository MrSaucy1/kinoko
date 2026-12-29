import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import '../core/api.dart';

/// Makes text fields passable with a remote. A field keeps the arrow keys for
/// its cursor, which would trap the focus: here up and down leave it, and so do
/// left and right once the cursor is at that end.
class TvKeys extends StatelessWidget {
  final Widget child;
  const TvKeys({super.key, required this.child});

  @override
  Widget build(BuildContext context) => Device.isTv ? Focus(canRequestFocus: false, skipTraversal: true, onKeyEvent: _onKey, child: child) : child;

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
