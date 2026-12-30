import 'package:flutter/material.dart';

import 'api.dart';
import 'theme.dart';
import 'widgets.dart';

/// A line in a list: a setting, a device, a place to go. No boxes; a thin line between them.
class KRow extends StatelessWidget {
  final Widget? leading;
  final IconData? icon;
  final String title;
  final String sub;
  final Widget? trailing;
  final VoidCallback? onTap;
  final VoidCallback? onLongPress;
  final bool autofocus, selected, danger;

  /// The thin line under it.
  final bool divider;
  final int subLines;
  const KRow(this.title, {super.key, this.sub = '', this.leading, this.icon, this.trailing, this.onTap, this.onLongPress, this.autofocus = false, this.selected = false, this.danger = false, this.divider = true, this.subLines = 3});

  @override
  Widget build(BuildContext context) {
    final row = Container(
      constraints: const BoxConstraints(minHeight: 60),
      padding: EdgeInsets.symmetric(vertical: 8, horizontal: Device.isTv ? 12 : 0),
      decoration: BoxDecoration(color: selected ? K.violetTint : null, border: divider ? const Border(bottom: BorderSide(color: K.surface3)) : null),
      child: Row(children: [
        if (leading != null) ...[leading!, const SizedBox(width: 12)] else if (icon != null) ...[Icon(icon, size: 24, color: selected ? K.orchid : K.muted), const SizedBox(width: 16)],
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Text(title, maxLines: 2, overflow: TextOverflow.ellipsis, style: K.label.copyWith(fontSize: Device.isTv ? 16 : 15, color: danger ? K.bad : K.text)),
            if (sub.isNotEmpty) Text(sub, maxLines: subLines, overflow: TextOverflow.ellipsis, style: K.small(Device.isTv)),
          ]),
        ),
        if (trailing != null) ...[const SizedBox(width: 12), trailing!],
      ]),
    );
    return onTap == null ? row : Semantics(button: true, selected: selected, child: Tappable(onTap: onTap, onLongPress: onLongPress, autofocus: autofocus, radius: K.rImage, child: row));
  }
}

/// The name of a group of [KRow]s.
class KGroup extends StatelessWidget {
  final String label;
  const KGroup(this.label, {super.key});
  @override
  Widget build(BuildContext context) => Padding(padding: const EdgeInsets.only(top: 24, bottom: 4), child: Semantics(header: true, child: Text(label, style: K.small(Device.isTv).copyWith(color: K.faint, fontWeight: FontWeight.w600))));
}

/// On or off. The knob moves and the edge changes too, so it is not only a colour.
class KSwitch extends StatelessWidget {
  final bool value;
  const KSwitch(this.value, {super.key});
  @override
  Widget build(BuildContext context) => AnimatedContainer(
        duration: K.dur(context, KMotion.fast),
        width: 44,
        height: 26,
        padding: const EdgeInsets.all(3),
        decoration: BoxDecoration(color: value ? K.violet : K.surface3, borderRadius: BorderRadius.circular(13), border: Border.all(color: value ? K.orchid : K.line)),
        child: AnimatedAlign(
          duration: K.dur(context, const Duration(milliseconds: 240)),
          curve: KMotion.soft,
          alignment: value ? Alignment.centerRight : Alignment.centerLeft,
          child: const SizedBox(width: 18, height: 18, child: DecoratedBox(decoration: BoxDecoration(color: K.text, shape: BoxShape.circle))),
        ),
      );
}

/// A setting that is on or off; the whole line works it.
class KSwitchRow extends StatelessWidget {
  final String title, sub;
  final bool value;
  final ValueChanged<bool>? onChanged;
  final bool divider;
  const KSwitchRow(this.title, {super.key, this.sub = '', required this.value, required this.onChanged, this.divider = true});
  @override
  Widget build(BuildContext context) => MergeSemantics(child: Semantics(toggled: value, child: KRow(title, sub: sub, divider: divider, trailing: KSwitch(value), onTap: onChanged == null ? null : () => onChanged!(!value))));
}

/// A field with its name above it, and what is wrong right below it.
class KField extends StatelessWidget {
  final String label;
  final String? hint, help, error;
  final TextEditingController? controller;
  final bool autofocus, obscure, autocorrect;
  final TextInputType? keyboardType;
  final TextInputAction? action;
  final TextCapitalization capitalization;
  final int? maxLength;
  final ValueChanged<String>? onChanged, onSubmitted;
  final Widget? suffix;
  final TextStyle? style;
  const KField(this.label, {super.key, this.controller, this.hint, this.help, this.error, this.autofocus = false, this.obscure = false, this.autocorrect = false, this.keyboardType, this.action, this.capitalization = TextCapitalization.none, this.maxLength, this.onChanged, this.onSubmitted, this.suffix, this.style});

  @override
  Widget build(BuildContext context) => Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
        ExcludeSemantics(child: Padding(padding: const EdgeInsets.only(bottom: 6), child: Text(label, style: K.label))),
        Semantics(
          label: label,
          child: TextField(
            controller: controller, autofocus: autofocus, obscureText: obscure, autocorrect: autocorrect, keyboardType: keyboardType, textInputAction: action, textCapitalization: capitalization,
            maxLength: maxLength, onChanged: onChanged, onSubmitted: onSubmitted, style: style,
            decoration: InputDecoration(hintText: hint, helperText: help, helperMaxLines: 3, errorText: error, errorMaxLines: 4, suffixIcon: suffix), //
          ),
        ),
      ]);
}

/// Names above a page, with a line that slides to the chosen one.
class KTabs extends StatefulWidget {
  final List<String> labels;
  final int index;
  final ValueChanged<int> onChanged;
  final EdgeInsets padding;
  const KTabs(this.labels, {super.key, required this.index, required this.onChanged, this.padding = EdgeInsets.zero});
  @override
  State<KTabs> createState() => _KTabsState();
}

class _KTabsState extends State<KTabs> with SingleTickerProviderStateMixin {
  late final AnimationController _slide = AnimationController(vsync: this, value: 1, duration: KMotion.base);
  final _paper = GlobalKey();
  List<GlobalKey> _keys = [];
  Rect? _from, _last;

  @override
  void initState() {
    super.initState();
    _keys = [for (final _ in widget.labels) GlobalKey()];
  }

  @override
  void didUpdateWidget(KTabs old) {
    super.didUpdateWidget(old);
    if (_keys.length != widget.labels.length) _keys = [for (final _ in widget.labels) GlobalKey()];
    if (old.index == widget.index) return;
    _from = _last;
    if (Motion.of(context) == MotionLevel.off || _from == null) {
      _slide.value = 1;
    } else {
      _slide.forward(from: 0);
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final c = widget.index < _keys.length ? _keys[widget.index].currentContext : null;
      if (mounted && c != null) Scrollable.ensureVisible(c, alignment: .5, duration: K.dur(context, KMotion.base), curve: K.ease);
    });
  }

  @override
  void dispose() {
    _slide.dispose();
    super.dispose();
  }

  Rect? _now() {
    final box = widget.index < _keys.length ? _keys[widget.index].currentContext?.findRenderObject() : null, paper = _paper.currentContext?.findRenderObject();
    if (box is! RenderBox || !box.hasSize || paper is! RenderBox) return null;
    final to = box.localToGlobal(Offset.zero, ancestor: paper) & box.size;
    return _last = _slide.isAnimating && _from != null ? Rect.lerp(_from, to, KMotion.spring.transform(_slide.value)) : to;
  }

  @override
  Widget build(BuildContext context) => SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: widget.padding,
        clipBehavior: Clip.none,
        child: CustomPaint(
          key: _paper,
          foregroundPainter: _LinePainter(this),
          child: Row(children: [
            for (var i = 0; i < widget.labels.length; i++)
              Padding(
                padding: EdgeInsets.only(left: i == 0 ? 0 : 24),
                child: Semantics(
                  button: true,
                  selected: i == widget.index,
                  child: Tappable(
                    key: _keys[i],
                    onTap: () => widget.onChanged(i),
                    child: Container(
                      constraints: const BoxConstraints(minHeight: K.touch, minWidth: K.touch),
                      alignment: Alignment.center,
                      child: Text(widget.labels[i], style: K.label.copyWith(fontSize: Device.isTv ? 16 : 15, color: i == widget.index ? Colors.white : K.muted)),
                    ),
                  ),
                ),
              ),
          ]),
        ),
      );
}

class _LinePainter extends CustomPainter {
  final _KTabsState tabs;
  _LinePainter(this.tabs) : super(repaint: tabs._slide);
  @override
  void paint(Canvas canvas, Size size) {
    final r = tabs._now();
    if (r != null) canvas.drawRect(Rect.fromLTRB(r.left, r.bottom - 2, r.right, r.bottom), Paint()..color = K.orchid);
  }

  @override
  bool shouldRepaint(_LinePainter old) => true;
}

/// The bar at the bottom of a phone, the same in every Kinoko app.
class KNavBar extends StatelessWidget {
  final List<(String, IconData)> items;
  final int index;
  final ValueChanged<int> onChanged;
  const KNavBar(this.items, {super.key, required this.index, required this.onChanged});

  @override
  Widget build(BuildContext context) => ColoredBox(
        color: K.surface,
        child: SafeArea(
          top: false,
          child: SizedBox(
            height: 64,
            child: Row(children: [
              for (var i = 0; i < items.length; i++)
                Expanded(
                  child: Semantics(
                    button: true,
                    selected: i == index,
                    child: Tappable(
                      onTap: () => onChanged(i),
                      radius: K.rControl,
                      pressScale: 0.95,
                      reveal: false,
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 2),
                        child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                          AnimatedSlide(offset: Offset(0, i == index ? -.08 : 0), duration: K.dur(context, KMotion.base), curve: KMotion.spring, child: Icon(items[i].$2, size: 24, color: i == index ? K.orchid : K.muted)),
                          const SizedBox(height: 2),
                          FittedBox(
                            fit: BoxFit.scaleDown,
                            child: Text(items[i].$1, maxLines: 1, textScaler: MediaQuery.textScalerOf(context).clamp(maxScaleFactor: 1.3), style: TextStyle(fontSize: 12, height: 1.3, fontWeight: i == index ? FontWeight.w700 : FontWeight.w500, color: i == index ? K.text : K.muted)),
                          ),
                        ]),
                      ),
                    ),
                  ),
                ),
            ]),
          ),
        ),
      );
}

/// Whether something asked is wide enough for the middle of the screen; a phone gets it from below.
bool _inTheMiddle(BuildContext context) => Device.isTv || MediaQuery.sizeOf(context).width >= 600;

/// A question or message on top of everything. [title] is the question, [text] what it means.
/// [actions] stand to the right, the main one last.
Future<T?> showKDialog<T>(BuildContext context, {required String title, String text = '', Widget? child, required List<Widget> Function(BuildContext) actions}) => showGeneralDialog<T>(
      context: context,
      barrierDismissible: true,
      barrierLabel: 'Sluiten',
      barrierColor: const Color(0x99000000),
      transitionDuration: K.dur(context, const Duration(milliseconds: 260)),
      transitionBuilder: (_, a, __, child) {
        final leaving = a.status == AnimationStatus.reverse;
        final t = (leaving ? KMotion.ease : KMotion.spring).transform(a.value.clamp(0, 1));
        return FadeTransition(opacity: a, child: Transform.translate(offset: Offset(0, 24 * (1 - t)), child: Transform.scale(scale: .97 + .03 * t, child: child)));
      },
      pageBuilder: (ctx, _, __) {
        final middle = _inTheMiddle(ctx);
        return SafeArea(
          child: Padding(
            padding: MediaQuery.viewInsetsOf(ctx) + EdgeInsets.all(middle ? 24 : 8),
            child: Align(
              alignment: middle ? Alignment.center : Alignment.bottomCenter,
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 480),
                child: Semantics(
                  scopesRoute: true,
                  explicitChildNodes: true,
                  namesRoute: true,
                  label: title,
                  child: Material(
                    color: K.surface,
                    borderRadius: BorderRadius.circular(K.rPanel),
                    clipBehavior: Clip.antiAlias,
                    child: SingleChildScrollView(
                      padding: const EdgeInsets.all(24),
                      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                        Text(title, style: K.heading.copyWith(fontSize: 20)),
                        if (text.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text(text, style: const TextStyle(color: K.muted))),
                        if (child != null) Padding(padding: const EdgeInsets.only(top: 16), child: child),
                        const SizedBox(height: 24),
                        Wrap(alignment: WrapAlignment.end, spacing: 8, runSpacing: 8, children: actions(ctx)),
                      ]),
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );

/// Asks before something that cannot be taken back. [ok] says what happens.
Future<bool> confirmDialog(BuildContext context, {required String title, required String text, required String ok}) async =>
    await showKDialog<bool>(context, title: title, text: text, actions: (ctx) => [
          KButton('Annuleren', autofocus: Device.isTv, onTap: () => Navigator.pop(ctx, false)),
          KButton(ok, primary: true, onTap: () => Navigator.pop(ctx, true)),
        ]) ??
    false;

/// Asks for a name or a code; null when the viewer thinks better of it.
Future<String?> askDialog(BuildContext context, {required String title, String text = '', required String label, String value = '', required String ok, int maxLength = 60, TextCapitalization capitalization = TextCapitalization.sentences, TextStyle? style}) {
  var typed = value;
  return showKDialog<String>(context,
      title: title,
      text: text,
      child: _AskField(value, (c) => KField(label, controller: c, autofocus: true, maxLength: maxLength, capitalization: capitalization, style: style, action: TextInputAction.done, onChanged: (v) => typed = v, onSubmitted: (v) => Navigator.of(context, rootNavigator: true).pop(v))),
      actions: (ctx) => [KButton('Annuleren', onTap: () => Navigator.pop(ctx)), KButton(ok, primary: true, onTap: () => Navigator.pop(ctx, typed))]);
}

/// Keeps the text of [askDialog] for as long as the field is on screen, also while it goes away.
class _AskField extends StatefulWidget {
  final String value;
  final Widget Function(TextEditingController) field;
  const _AskField(this.value, this.field);
  @override
  State<_AskField> createState() => _AskFieldState();
}

class _AskFieldState extends State<_AskField> {
  late final _text = TextEditingController(text: widget.value);

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.field(_text);
}

/// A sheet from below, with a handle to pull it away. [children] make a list that scrolls when it must.
/// [clear]: what is behind it stays bright, to see there what a choice does.
Future<T?> showKSheet<T>(BuildContext context, {String title = '', required List<Widget> Function(BuildContext) children, bool root = true, double maxWidth = 560, bool clear = false}) => showModalBottomSheet<T>(
      context: context,
      useRootNavigator: root,
      isScrollControlled: true,
      barrierColor: clear ? Colors.transparent : null,
      sheetAnimationStyle: AnimationStyle(duration: K.dur(context, const Duration(milliseconds: 340)), reverseDuration: K.dur(context, const Duration(milliseconds: 240)), curve: KMotion.soft, reverseCurve: KMotion.ease),
      constraints: BoxConstraints(maxWidth: maxWidth, maxHeight: MediaQuery.sizeOf(context).height * .86),
      builder: (ctx) => SafeArea(
        child: Padding(
          padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(ctx).bottom),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (!Device.isTv) const Center(child: Padding(padding: EdgeInsets.only(top: 8), child: SizedBox(width: 40, height: 4, child: DecoratedBox(decoration: BoxDecoration(color: K.line, borderRadius: BorderRadius.all(Radius.circular(2))))))),
            if (title.isNotEmpty) Padding(padding: const EdgeInsets.fromLTRB(20, 16, 20, 8), child: Semantics(header: true, child: Text(title, style: K.heading.copyWith(fontSize: 20)))),
            Flexible(child: ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(20, 4, 20, 16), children: children(ctx))),
          ]),
        ),
      ),
    );
