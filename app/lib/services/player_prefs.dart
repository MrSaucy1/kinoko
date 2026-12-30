import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../core/api.dart';
import 'account.dart';

/// How somebody likes the player. Kept with the account on the server, so it is
/// the same on every device; a copy here is for downloads, guests and older
/// servers, which don't know about this.
class PlayerPrefs extends ChangeNotifier {
  PlayerPrefs._();
  static final instance = PlayerPrefs._();
  static const _key = 'player_prefs';
  static const _defaults = <String, Object>{'subSize': 'normal', 'subBackground': 'box', 'subColor': 'white', 'subPosition': 'low', 'forcedSubs': true, 'autoNext': true};

  /// The looks of subtitles to choose from: name, and what the choices are called.
  static const looks = <String, (String, Map<String, String>)>{
    'subSize': ('Grootte', {'small': 'Klein', 'normal': 'Normaal', 'large': 'Groot', 'huge': 'Extra groot'}),
    'subColor': ('Kleur', {'white': 'Wit', 'yellow': 'Geel'}),
    'subBackground': ('Achtergrond', {'box': 'Vlak', 'shadow': 'Schaduw', 'none': 'Geen'}),
    'subPosition': ('Hoogte', {'low': 'Onderaan', 'high': 'Hoger'}),
  };

  String _owner = '';
  Json _values = {..._defaults};

  /// Changed here; the server has not confirmed it yet.
  final _unsent = <String>{};

  String operator [](String key) => _values[key].toString();
  bool get forcedSubs => _values['forcedSubs'] == true;
  bool get autoNext => _values['autoNext'] == true;

  static bool _valid(String key, Object? v) => looks[key]?.$2.containsKey(v) ?? (_defaults.containsKey(key) && v is bool);
  static String get _who => api.signedIn ? '${Account.server}|${Account.user}' : '';

  /// Forgets what was read, so the next use reads it from storage again.
  void reset() => _owner = '';

  /// The copy on this device, of whoever is signed in now.
  void _open() {
    if (_owner == _who && _owner.isNotEmpty) return;
    _owner = _who;
    _values = {..._defaults};
    _unsent.clear();
    try {
      final kept = (jsonDecode(api.prefs.getString(_key) ?? '{}') as Json)[_owner] as Json?;
      if (kept == null) return;
      for (final e in (kept['values'] as Json).entries) {
        if (_valid(e.key, e.value)) _values[e.key] = e.value;
      }
      _unsent.addAll(strings(kept['unsent']).where(_defaults.containsKey));
    } catch (_) {
      // Unreadable: the usual look.
    }
  }

  void _keep() {
    Json all;
    try {
      all = jsonDecode(api.prefs.getString(_key) ?? '{}') as Json;
    } catch (_) {
      all = {};
    }
    all[_owner] = {'values': _values, 'unsent': _unsent.toList()};
    unawaited(api.prefs.setString(_key, jsonEncode(all)));
  }

  /// Takes over what the account has on the server. Without an answer things stay as they are here.
  Future<void> load() async {
    _open();
    notifyListeners();
    if (!api.signedIn) return;
    final who = _owner;
    if (_unsent.isNotEmpty) await _send();
    try {
      final r = await api.get('/api/player/prefs');
      if (who != _owner) return;
      for (final e in r.entries) {
        if (_valid(e.key, e.value) && !_unsent.contains(e.key)) _values[e.key] = e.value;
      }
      _keep();
      notifyListeners();
    } catch (_) {
      // Offline, or a server that does not keep them.
    }
  }

  Future<void> set(String key, Object value) async {
    if (!_valid(key, value)) return;
    _open();
    _values[key] = value;
    if (api.signedIn) _unsent.add(key);
    _keep();
    notifyListeners();
    if (api.signedIn) await _send();
  }

  Future<void> _send() async {
    final who = _owner, body = {for (final k in _unsent) k: _values[k]};
    try {
      await api.put('/api/player/prefs', body);
    } on ApiException catch (e) {
      // Refused for good, or a server without this: only on this device then.
      if (e.status != 400 && e.status != 404) return;
    }
    if (who != _owner) return;
    _unsent.removeWhere((k) => body.containsKey(k) && body[k] == _values[k]);
    _keep();
  }
}
