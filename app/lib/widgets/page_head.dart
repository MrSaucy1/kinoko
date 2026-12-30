import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/theme.dart';
import '../screens/profile.dart';
import 'common.dart';
import 'tv.dart';

/// Who is watching: a letter that opens the profile.
class ProfileButton extends StatelessWidget {
  const ProfileButton({super.key});
  @override
  Widget build(BuildContext context) => Semantics(
        button: true,
        label: 'Profiel',
        excludeSemantics: true,
        child: Tappable(
          radius: 24,
          pressScale: .95,
          onTap: () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => const ProfileScreen())),
          child: const Padding(padding: EdgeInsets.all(4), child: Avatar(40)),
        ),
      );
}

class Avatar extends StatelessWidget {
  final double size;

  /// Somebody else than who is signed in.
  final String? name;
  const Avatar(this.size, {super.key, this.name});
  @override
  Widget build(BuildContext context) {
    final who = (name ?? api.user?['name'] ?? '').toString();
    return Container(
      width: size,
      height: size,
      alignment: Alignment.center,
      decoration: const BoxDecoration(color: K.violetTint, shape: BoxShape.circle),
      child: Text(who.isEmpty ? '?' : who.characters.first.toUpperCase(), textScaler: TextScaler.noScaling, style: TextStyle(fontSize: size * .4, height: 1.1, fontWeight: FontWeight.w700, color: K.orchid)),
    );
  }
}

/// The name of a tab, with who is watching.
class PageHead extends StatelessWidget {
  final String title;
  final Widget? trailing;
  const PageHead(this.title, {super.key, this.trailing});
  @override
  Widget build(BuildContext context) => Padding(
        padding: Device.isTv ? const EdgeInsets.fromLTRB(tvLeft, tvTop, tvEdge, 12) : const EdgeInsets.fromLTRB(16, 4, 8, 4),
        child: Row(children: [
          Expanded(child: Semantics(header: true, child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, textScaler: MediaQuery.textScalerOf(context).clamp(maxScaleFactor: 1.5), style: K.page))),
          if (trailing != null) trailing! else if (!Device.isTv) const ProfileButton(),
        ]),
      );
}

/// A page of its own on top of a tab: a way back, its name, and what can be done with all of it.
class KPage extends StatelessWidget {
  final String title;
  final List<Widget> actions;
  final Widget child;
  const KPage(this.title, {super.key, this.actions = const [], required this.child});

  @override
  Widget build(BuildContext context) {
    if (Device.isTv) {
      return Scaffold(
        body: FocusRingArea(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(tvEdge, tvTop, tvEdge, 12),
              child: Row(children: [Expanded(child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.page)), ...actions]),
            ),
            Expanded(child: child),
          ]),
        ),
      );
    }
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 4,
        leading: RoundIcon(Icons.arrow_back_rounded, tooltip: 'Terug', onTap: () => Navigator.maybePop(context)),
        title: Text(title),
        actions: [...actions, const SizedBox(width: 4)],
      ),
      body: SafeArea(top: false, child: child),
    );
  }
}
