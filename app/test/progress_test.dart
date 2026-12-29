import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko/core/api.dart';
import 'package:kinoko/services/account.dart';
import 'package:kinoko/services/progress.dart';

import 'support/harness.dart';

final p = Progress.instance;

void main() {
  screenTest('watched without a connection reaches the server later, also after a restart', (tester, server) async {
    server.online = false;
    p.report(titleId: 5, position: 700, duration: 1200, keep: true);
    await tester.pump();
    p.reset(); // the app starts again
    expect(p.find(5, 0)!.position, 700);
    await p.sync();
    expect(p.pending, hasLength(1));
    server.online = true;
    server.on('GET /api/titles/5', (_) => movie(5, 'Film', extra: {'progress': {'position': 100, 'duration': 1200, 'watched': false}}));
    await p.sync();
    expect(server.to('POST /api/progress').single.body['position'], 700);
    expect(p.pending, isEmpty);
    expect(p.find(5, 0)!.position, 700); // still known for the next time offline
  });

  screenTest('further on elsewhere: the server is not put back', (tester, server) async {
    server.online = false;
    p.report(titleId: 5, position: 700, duration: 1200);
    await tester.pump();
    server.online = true;
    server.on('GET /api/titles/5', (_) => movie(5, 'Film', extra: {'progress': {'position': 900, 'duration': 1200, 'watched': false}}));
    await p.sync();
    expect(server.to('POST /api/progress'), isEmpty);
    expect(p.pending, isEmpty);
  });

  screenTest('a server that says when: the latest wins', (tester, server) async {
    server.online = false;
    p.now = () => DateTime.fromMillisecondsSinceEpoch(2000 * 1000);
    p.report(titleId: 5, position: 300, duration: 1200);
    await tester.pump();
    server.online = true;
    server.on('GET /api/titles/5', (_) => movie(5, 'Film', extra: {'progress': {'position': 900, 'duration': 1200, 'updatedAt': 1000}}));
    await p.sync();
    expect(server.to('POST /api/progress').single.body, allOf(containsPair('position', 300), containsPair('at', 2000)));
    p.now = DateTime.now;
  });

  screenTest('another account on this phone gets none of it', (tester, server) async {
    server.online = false;
    p.report(titleId: 5, position: 700, duration: 1200, keep: true);
    await tester.pump();
    api.user = {'id': 2, 'name': 'Kind'};
    expect(p.find(5, 0), isNull);
    server.online = true;
    await p.sync();
    expect(server.calls, isEmpty);
  });

  screenTest('home and away are the same server, another server is not', (tester, server) async {
    server.on('GET /api/info', (_) => {'product': 'kinoko', 'id': 'srv-1'});
    final before = Account.server;
    await Account.refresh();
    expect(Account.server, 'srv-1');
    expect(Account.sameServer(before), isTrue); // kept from before the id was known
    api.serverUrl = 'https://kinoko.example';
    expect(Account.sameServer('srv-1'), isFalse);
    await Account.refresh();
    expect(Account.sameServer('srv-1'), isTrue);
  });
}
