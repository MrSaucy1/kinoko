import 'dart:convert';

import '../core/api.dart';

/// Which server and which user things kept on this device belong to. Title 7 on
/// one server is another film than title 7 on the next, and what one account
/// downloaded or watched is not for another.
class Account {
  static const _key = 'server_ids'; // address -> the id the server gave itself

  static Map<String, dynamic> get _ids {
    try {
      return jsonDecode(api.prefs.getString(_key) ?? '{}') as Map<String, dynamic>;
    } catch (_) {
      return {};
    }
  }

  /// The server's own id (the same at home and from outside), or its address
  /// as long as it never told us one.
  static String get server => (_ids[api.serverUrl] ?? api.serverUrl).toString();
  static String get user => (api.user?['id'] ?? api.user?['name'] ?? '').toString();

  static bool sameServer(String other) => other.isNotEmpty && (other == server || other == api.serverUrl || _ids[other] == server);

  /// Whether something kept for [server] and [user] belongs to who is signed in now.
  static bool owns(String server, String user) => api.signedIn && sameServer(server) && user == Account.user;

  /// Asks the server for its id once per address.
  static Future<void> refresh() async {
    final url = api.serverUrl;
    if (url.isEmpty || _ids.containsKey(url)) return;
    try {
      final id = (await api.get('/api/info'))['id'];
      if (id is String && id.isNotEmpty) await api.prefs.setString(_key, jsonEncode({..._ids, url: id}));
    } catch (_) {
      // Offline: the address does for now.
    }
  }
}
