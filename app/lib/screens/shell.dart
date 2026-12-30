import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/theme.dart';
import '../services/live_tv.dart';
import '../widgets/common.dart';
import '../widgets/tv.dart';
import 'browse.dart';
import 'downloads.dart';
import 'home.dart';
import 'library.dart';
import 'live.dart';
import 'profile.dart';

class _Tab {
  final String label;
  final IconData icon;
  final Widget Function() build;
  const _Tab(this.label, this.icon, this.build);
}

final _home = _Tab('Home', Icons.home_outlined, () => Device.isTv ? const TvHome() : const HomeScreen());
final _browse = _Tab('Bladeren', Icons.movie_outlined, () => const LibraryScreen());
final _search = _Tab('Zoeken', Icons.search_rounded, () => const SearchScreen());
final _live = _Tab('Live tv', Icons.live_tv_rounded, () => const LiveScreen());
final _downloads = _Tab('Downloads', Icons.download_rounded, () => const DownloadsScreen());
final _profile = _Tab('Profiel', Icons.person_outline_rounded, () => const ProfileScreen());

/// A bar at the bottom on phones, a menu at the left on tv.
class Shell extends StatefulWidget {
  const Shell({super.key});
  @override
  State<Shell> createState() => _ShellState();
}

class _ShellState extends State<Shell> {
  _Tab _now = _home;
  final _built = <_Tab, Widget>{};

  // Tv only.
  final _pages = <_Tab, FocusScopeNode>{};
  final _items = <_Tab, FocusNode>{};
  bool _open = false; // the menu, with names

  List<_Tab> get _tabs => Device.isTv ? [_home, _search, _browse, if (LiveTv.instance.value) _live, _profile] : [_home, _browse, _search, if (LiveTv.instance.value) _live, _downloads];

  @override
  void initState() {
    super.initState();
    LiveTv.instance
      ..open()
      ..addListener(_changed)
      ..refresh();
  }

  void _changed() {
    if (!mounted) return;
    setState(() {
      if (!_tabs.contains(_now)) _now = _home;
    });
  }

  @override
  void dispose() {
    LiveTv.instance.removeListener(_changed);
    for (final f in [..._pages.values, ..._items.values]) {
      f.dispose();
    }
    super.dispose();
  }

  FocusNode _item(_Tab t) => _items[t] ??= FocusNode(debugLabel: 'menu-${t.label}');
  FocusScopeNode _page(_Tab t) => _pages[t] ??= FocusScopeNode(debugLabel: 'page-${t.label}');

  void _go(_Tab t) {
    if (t != _now) setState(() => _now = t);
    if (!Device.isTv) return;
    final page = _page(t);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      page.requestFocus();
      if (page.focusedChild != null) return;
      // A new page may choose where to begin (autofocus); if not, at its first button.
      WidgetsBinding.instance
        ..addPostFrameCallback((_) {
          if (mounted && page.hasPrimaryFocus) page.nextFocus();
        })
        ..scheduleFrame();
    });
  }

  /// Back goes to the menu first (tv), then to Home, and only then out of the app.
  void _back() {
    if (Device.isTv && !_open) {
      _item(_now).requestFocus();
    } else if (_now != _home) {
      setState(() => _now = _home);
      if (Device.isTv) _item(_home).requestFocus();
    } else {
      SystemNavigator.pop();
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
        canPop: false,
        onPopInvokedWithResult: (popped, _) {
          if (!popped) _back();
        },
        child: Device.isTv ? _tv() : _phone(),
      );

  /// A hidden tab stands still and cannot be focused.
  Widget _pagesStack(Widget Function(_Tab, Widget) wrap) {
    _built[_now] ??= _now.build();
    final built = _built.keys.toList();
    return IndexedStack(index: built.indexOf(_now), sizing: StackFit.expand, children: [
      for (final t in built) TickerMode(key: ValueKey(t.label), enabled: t == _now, child: ExcludeFocus(excluding: t != _now, child: wrap(t, _built[t]!))),
    ]);
  }

  Widget _phone() {
    final tabs = _tabs;
    return Scaffold(
      body: _pagesStack((_, page) => page),
      bottomNavigationBar: KNavBar([for (final t in tabs) (t.label, t.icon)], index: tabs.indexOf(_now), onChanged: (i) => _go(tabs[i])),
    );
  }

  Widget _tv() => Scaffold(
        body: Stack(children: [
          Positioned.fill(
            child: Focus(
              canRequestFocus: false,
              skipTraversal: true,
              onKeyEvent: _leftToMenu,
              child: _pagesStack((t, page) => FocusScope(node: _page(t), child: FocusRingArea(child: page))),
            ),
          ),
          Positioned(left: 0, top: 0, bottom: 0, child: _menu()),
        ]),
      );

  /// Left from the first card, where there is nothing more to the left.
  KeyEventResult _leftToMenu(FocusNode _, KeyEvent event) {
    if (event is KeyUpEvent || event.logicalKey != LogicalKeyboardKey.arrowLeft) return KeyEventResult.ignored;
    final focus = FocusManager.instance.primaryFocus;
    if (focus == null) return KeyEventResult.ignored;
    final field = focus.context?.findAncestorStateOfType<EditableTextState>();
    if (field != null && field.textEditingValue.selection.start > 0) return KeyEventResult.ignored; // the cursor moves
    if (!focus.focusInDirection(TraversalDirection.left) && event is KeyDownEvent) _item(_now).requestFocus();
    return KeyEventResult.handled;
  }

  KeyEventResult _onMenuKey(FocusNode _, KeyEvent event) {
    if (event is KeyUpEvent) return KeyEventResult.ignored;
    final tabs = _tabs, at = tabs.indexWhere((t) => _item(t).hasFocus), key = event.logicalKey;
    if (at < 0) return KeyEventResult.ignored;
    if (key == LogicalKeyboardKey.arrowUp || key == LogicalKeyboardKey.arrowDown) {
      _item(tabs[(at + (key == LogicalKeyboardKey.arrowUp ? -1 : 1)).clamp(0, tabs.length - 1)]).requestFocus();
    } else if (key == LogicalKeyboardKey.arrowRight) {
      if (event is KeyDownEvent) _go(tabs[at]);
    } else if (key != LogicalKeyboardKey.arrowLeft) {
      return KeyEventResult.ignored;
    }
    return KeyEventResult.handled;
  }

  Widget _menu() => Focus(
        canRequestFocus: false,
        skipTraversal: true,
        onKeyEvent: _onMenuKey,
        onFocusChange: (f) => setState(() => _open = f),
        child: AnimatedContainer(
          duration: Motion.simple(context) ? Duration.zero : KMotion.base,
          curve: K.ease,
          width: _open ? 232 : tvLeft,
          padding: const EdgeInsets.symmetric(vertical: tvTop),
          clipBehavior: Clip.hardEdge,
          decoration: BoxDecoration(gradient: LinearGradient(colors: _open ? const [K.surface, K.surface] : const [K.bg, Color(0x00000000)], stops: const [.68, .92])),
          child: OverflowBox(
            alignment: Alignment.topLeft,
            minWidth: 232,
            maxWidth: 232,
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Padding(padding: EdgeInsets.only(left: 24, bottom: 32), child: Mushroom(size: 28)),
              for (final t in _tabs) _MenuItem(t, node: _item(t), chosen: t == _now, named: _open, onTap: () => _go(t)),
            ]),
          ),
        ),
      );
}

class _MenuItem extends StatefulWidget {
  final _Tab tab;
  final FocusNode node;
  final bool chosen, named;
  final VoidCallback onTap;
  const _MenuItem(this.tab, {required this.node, required this.chosen, required this.named, required this.onTap});
  @override
  State<_MenuItem> createState() => _MenuItemState();
}

class _MenuItemState extends State<_MenuItem> {
  bool _on = false;

  @override
  Widget build(BuildContext context) {
    final fg = _on ? Colors.black : widget.chosen ? K.orchid : K.muted;
    return Padding(
      padding: const EdgeInsets.only(left: 12, right: 12, bottom: 4),
      child: Semantics(
        button: true,
        selected: widget.chosen,
        label: widget.tab.label,
        excludeSemantics: true,
        child: Tappable(
          focusNode: widget.node,
          look: FocusLook.own,
          reveal: false,
          onFocus: (f) => setState(() => _on = f),
          onTap: widget.onTap,
          child: Container(
            height: 48,
            padding: const EdgeInsets.symmetric(horizontal: 12),
            decoration: BoxDecoration(color: _on ? Colors.white : null, borderRadius: BorderRadius.circular(K.rControl)),
            child: Row(children: [
              Icon(widget.tab.icon, size: 24, color: fg),
              const SizedBox(width: 16),
              Expanded(
                child: AnimatedOpacity(
                  opacity: widget.named ? 1 : 0,
                  duration: Motion.simple(context) ? Duration.zero : const Duration(milliseconds: 140),
                  child: Text(widget.tab.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.label.copyWith(fontSize: 16, color: _on ? Colors.black : K.text)),
                ),
              ),
            ]),
          ),
        ),
      ),
    );
  }
}
