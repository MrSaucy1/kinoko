import 'dart:async';
import 'dart:convert';

import 'package:kinoko_core/api.dart';

import 'downloads.dart';
import 'models.dart';

/// Whose music this is. Song numbers only mean something on one server, and
/// hearts, queue and downloads belong to one person: as soon as the server or
/// the account changes, everything of the previous one is put away first.
class Account {
  Account._();
  static final instance = Account._();

  /// Server address and user of the current session; empty when signed out.
  static String get key => api.signedIn ? '${api.serverUrl}|${api.user?['id']}' : '';

  /// Whether [other], an earlier [key], is who is signed in now; also when the
  /// same server is reached at another address.
  static bool isCurrent(String other) {
    if (key.isEmpty || other.isEmpty) return false;
    final ids = _ids(), at = other.lastIndexOf('|'), now = key.lastIndexOf('|');
    String server(String url) => (ids[url] ?? url).toString();
    return other.substring(at + 1) == key.substring(now + 1) && server(other.substring(0, at < 0 ? 0 : at)) == server(key.substring(0, now));
  }

  String _key = '';

  /// Stops the music and forgets the queue. Set once the player exists.
  Future<void> Function()? onLeave;

  /// Brings back the queue of the account that was opened.
  Future<void> Function()? onEnter;

  /// The session ended without the user asking for it.
  void Function()? onExpired;

  /// True while the user signs out on purpose.
  bool leaving = false;

  /// Before the player exists: only opens the downloads.
  Future<void> open() async {
    _key = key;
    await MusicDownloads.instance.open(await _folder());
  }

  /// Call whenever the session may have changed.
  Future<void> sync() async {
    final now = key;
    if (now == _key) return;
    final was = _key;
    _key = now;
    Likes.instance.clear();
    MusicDownloads.instance.close();
    await onLeave?.call();
    if (now != key) return;
    if (now.isEmpty) {
      if (was.isNotEmpty && !leaving) onExpired?.call();
      return;
    }
    leaving = false;
    final folder = await _folder(fresh: true);
    if (now != key) return;
    await MusicDownloads.instance.open(folder);
    if (now != key) return;
    unawaited(MusicDownloads.instance.sync());
    await onEnter?.call();
  }

  /// The folder of this account. A server is known by its own id, so the same
  /// server at another address (at home, or through Tailscale) is one server.
  Future<String?> _folder({bool fresh = false}) async {
    if (!api.signedIn) return null;
    final url = api.serverUrl, user = api.user?['id'];
    final id = await _serverId(url, fresh);
    return id == null ? null : '$id-$user';
  }

  static Map<String, dynamic> _ids() {
    try {
      return Map<String, dynamic>.from(jsonDecode(api.prefs.getString('music_server_ids') ?? '{}') as Map);
    } catch (_) {
      return {};
    }
  }

  Future<String?> _serverId(String url, bool fresh) async {
    final known = _ids()[url];
    if (known != null && !fresh) return known as String;
    try {
      // Signing in at a known address again: the server behind it may be another one now.
      final info = await api.get('/api/info').timeout(const Duration(seconds: 4));
      final id = (info['id'] ?? '').toString().replaceAll(RegExp(r'[^A-Za-z0-9_-]'), '');
      if (id.isEmpty || api.serverUrl != url) return known as String?;
      if (id != known) await api.prefs.setString('music_server_ids', jsonEncode({..._ids(), url: id}));
      return id;
    } catch (_) {
      return known as String?; // not reachable: what we learned last time
    }
  }

  /// Offline at the very first start after an update: the server was not known
  /// yet. Tried again when the network is back.
  Future<void> openDownloads() async {
    if (_key.isEmpty || MusicDownloads.instance.ready) return;
    final now = _key, folder = await _folder();
    if (now != _key || MusicDownloads.instance.ready) return;
    await MusicDownloads.instance.open(folder);
    await MusicDownloads.instance.sync();
  }
}
