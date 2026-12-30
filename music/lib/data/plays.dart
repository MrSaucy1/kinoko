import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:kinoko_core/api.dart';

import 'account.dart';

/// What was listened to, until the server has it. Written down before it is
/// sent, always with the moment the listening ended: the server counts the
/// same song at the same moment once, so sending it twice does no harm.
class PlayLog {
  PlayLog._();
  static final instance = PlayLog._();
  static const _key = 'music_plays', _max = 3000;

  /// The server takes nothing older than 90 days.
  static const _tooOld = 90 * 24 * 3600;
  static const _waits = [1, 2, 5, 15, 30];

  /// Replaced in tests.
  DateTime Function() now = DateTime.now;

  List<Json>? _items;
  List<Json> get _all => _items ??= _read();
  Future<void>? _sending;
  Timer? _retry;
  int _failed = 0;

  static List<Json> _read() {
    try {
      return listOf(jsonDecode(api.prefs.getString(_key) ?? '[]'));
    } catch (_) {
      return [];
    }
  }

  void _write() {
    if (_all.length > _max) _all.removeRange(0, _all.length - _max);
    unawaited(api.prefs.setString(_key, jsonEncode(_all)));
  }

  /// Those of whoever is signed in now.
  @visibleForTesting
  List<Json> get waiting => [for (final p in _all) if (Account.isCurrent(p['account'].toString())) p];

  /// [account] as in [Account.key]; [ended]: when the last of it was heard.
  void add({required String account, required int trackId, required double seconds, required DateTime ended}) {
    _all.add({'account': account, 'trackId': trackId, 'seconds': seconds.round(), 'at': ended.millisecondsSinceEpoch ~/ 1000});
    _write();
    unawaited(flush());
  }

  /// Sends what waits. Refused (400, 404) is final; anything else is tried again later.
  Future<void> flush() => _sending ??= _flush().whenComplete(() => _sending = null);

  Future<void> _flush() async {
    _retry?.cancel();
    _retry = null;
    final account = Account.key, old = now().millisecondsSinceEpoch ~/ 1000 - _tooOld;
    if (account.isEmpty) return;
    var refused = 0;
    // Also what is added while this runs.
    final tried = <Json>{};
    while (refused < 3) {
      final p = waiting.where((p) => !tried.contains(p)).firstOrNull;
      if (p == null) break;
      tried.add(p);
      if (numOf(p['at']) >= old) {
        try {
          await api.post('/api/music/plays', {'trackId': p['trackId'], 'seconds': p['seconds'], 'at': p['at']});
        } on ApiException catch (e) {
          if (e.status != 400 && e.status != 404) {
            if (e.status == 0 || e.status == 401) break; // no connection, or signed out
            refused++; // perhaps only this one
            continue;
          }
        }
      }
      _all.remove(p);
      _write();
      if (account != Account.key) break; // somebody else: their turn in a moment
    }
    if (waiting.isEmpty) {
      _failed = 0;
    } else {
      final other = account != Account.key;
      _retry = Timer(other ? const Duration(seconds: 1) : Duration(minutes: _waits[_failed.clamp(0, _waits.length - 1)]), flush);
      if (!other) _failed++;
    }
  }

  /// Forgets what was read and stops trying; what is stored stays.
  void reset() {
    _retry?.cancel();
    _retry = null;
    _items = null;
    _failed = 0;
  }
}
