import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:kinoko_core/api.dart';
import 'package:kinoko_music/data/account.dart';
import 'package:kinoko_music/data/plays.dart';

import 'support/fakes.dart';

const url = 'POST /api/music/plays';
final log = PlayLog.instance;
late FakeServer server;

/// The server's side of it: what it answers per song number, 0 = fine.
final refuse = <int, int>{};

void plays(String name, Future<void> Function() body) => test(name, () async {
      TestWidgetsFlutterBinding.ensureInitialized();
      server = FakeServer();
      refuse.clear();
      log
        ..reset()
        ..now = DateTime.now;
      addTearDown(log.reset);
      await http.runWithClient(() async {
        await signIn();
        await body();
      }, () => _Picky(server.client));
    });

/// Refuses single songs, which FakeServer cannot.
class _Picky extends http.BaseClient {
  final http.Client inner;
  _Picky(this.inner);
  @override
  Future<http.StreamedResponse> send(http.BaseRequest q) async {
    final body = q is http.Request && q.url.path == '/api/music/plays' ? jsonDecode(q.body) as Json : null;
    final r = await inner.send(q);
    final status = refuse[body?['trackId']] ?? 0;
    return status == 0 ? r : http.StreamedResponse(Stream.value(utf8.encode('{"error":"nee"}')), status);
  }
}

void hear(int id, {double seconds = 40, DateTime? ended}) => log.add(account: Account.key, trackId: id, seconds: seconds, ended: ended ?? log.now());
List<int> get left => [for (final p in log.waiting) p['trackId'] as int];

void main() {
  plays('goes out right away, with the moment it ended in seconds', () async {
    hear(1, seconds: 41.6, ended: DateTime.fromMillisecondsSinceEpoch(1798000000999));
    log.now = () => DateTime.fromMillisecondsSinceEpoch(1798000100000);
    await settle();
    expect(server.bodiesOf(url), [{'trackId': 1, 'seconds': 42, 'at': 1798000000}]);
    expect(left, isEmpty);
  });

  plays('without a connection it is kept, also after a restart, and sent with the same moment', () async {
    server.online = false;
    final ended = DateTime.now().subtract(const Duration(hours: 3));
    hear(1, ended: ended);
    hear(2);
    await settle();
    expect(left, [1, 2]);
    log.reset(); // the app starts again
    expect(left, [1, 2]);
    server.online = true;
    server.requests.clear();
    server.bodies.clear();
    await log.flush();
    expect(server.bodiesOf(url).map((b) => b['trackId']), [1, 2]);
    expect(server.bodiesOf(url).first['at'], ended.millisecondsSinceEpoch ~/ 1000);
    expect(left, isEmpty);
    await log.flush();
    expect(server.bodiesOf(url), hasLength(2)); // not again
  });

  plays('400 and 404 are final, anything else is tried again', () async {
    server.online = false;
    for (final i in [1, 2, 3, 4]) {
      hear(i);
    }
    await settle();
    server.online = true;
    refuse.addAll({1: 400, 2: 404, 3: 500});
    await log.flush();
    expect(left, [3]); // and the fourth went past it
    refuse.clear();
    await log.flush();
    expect(left, isEmpty);
  });

  plays('a server in trouble is not asked for every song', () async {
    server.online = false;
    for (var i = 1; i <= 10; i++) {
      hear(i);
    }
    await settle();
    server
      ..online = true
      ..status = 503
      ..requests.clear();
    await log.flush();
    expect(server.count(url), 3);
    expect(left, hasLength(10));
  });

  plays('of longer than 90 days ago there is no use in sending', () async {
    server.online = false;
    hear(1, ended: DateTime.now().subtract(const Duration(days: 91)));
    await settle();
    server
      ..online = true
      ..requests.clear();
    await log.flush();
    expect(server.count(url), 0);
    expect(left, isEmpty);
  });

  plays('belongs to one account on one server, whatever the address', () async {
    server.online = false;
    hear(1);
    await settle();
    await api.prefs.setString('music_server_ids', jsonEncode({'http://a.test:8096': 'srv', 'https://away.test': 'srv', 'http://b.test': 'other'}));
    server.online = true;
    final prefs = {for (final k in api.prefs.getKeys()) k: api.prefs.get(k)!};
    Future<void> as(int user, String address) async {
      await signIn(user: user, prefs: {...prefs, 'server_url': address, 'user': jsonEncode({'id': user}), 'token': 't'});
      log.reset();
      server.requests.clear();
      await log.flush();
    }

    await as(2, 'http://a.test:8096');
    expect(server.count(url), 0);
    await as(1, 'http://b.test');
    expect(server.count(url), 0);
    await as(1, 'https://away.test');
    expect(server.count(url), 1);
  });

  testWidgets('tries again by itself after a while', (t) async {
    server = FakeServer()..online = false;
    log.reset();
    await http.runWithClient(() async {
      await signIn();
      hear(1);
      await t.pump(const Duration(seconds: 1));
      server.online = true;
      expect(left, [1]);
      await t.pump(const Duration(minutes: 1));
      await t.pump(const Duration(seconds: 1));
      expect(left, isEmpty);
    }, () => server.client);
    log.reset();
  });
}
