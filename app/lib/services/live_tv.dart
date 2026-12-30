import 'dart:async';

import 'package:flutter/foundation.dart';

import '../core/api.dart';

/// Whether this server has live tv; without it there is no place for it in the menu.
/// What it was last time is kept, so the menu does not change shape at every start.
class LiveTv extends ValueNotifier<bool> {
  LiveTv._() : super(false);
  static final instance = LiveTv._();

  static String get _key => 'live_tv|${api.serverUrl}|${api.user?['id']}';

  void open() => value = api.prefs.getBool(_key) ?? false;

  Future<void> refresh() async {
    if (!api.signedIn) return;
    final key = _key;
    try {
      final on = (await api.get('/api/iptv'))['enabled'] == true;
      if (key != _key || on == value) return;
      value = on;
      unawaited(api.prefs.setBool(key, on));
    } catch (_) {
      // Offline: as it was.
    }
  }
}
