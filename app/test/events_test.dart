import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko/core/api.dart';
import 'package:kinoko_core/events.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'support/harness.dart';

/// One connection, with the server's end in the test's hands.
class _Socket implements WebSocketChannel, WebSocketSink {
  final _in = StreamController<dynamic>(sync: true);
  final sent = <dynamic>[];
  bool closed = false;

  @override
  Stream<dynamic> get stream => _in.stream;
  @override
  WebSocketSink get sink => this;
  @override
  Future<void> get ready => Future.value();
  @override
  void add(dynamic data) => sent.add(data);
  @override
  Future<void> close([int? closeCode, String? closeReason]) async => closed = true;
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

void main() {
  final events = ServerEvents.instance;
  final sockets = <_Socket>[];

  void eventsTest(String name, Future<void> Function(WidgetTester) body) => testWidgets(name, (tester) async {
        await signIn();
        sockets.clear();
        events.open = (_) {
          sockets.add(_Socket());
          return sockets.last;
        };
        events.sync();
        await body(tester);
        api.token = ''; // signed out: closes and stops trying
        events.sync();
        expect(sockets.last.closed, isTrue);
      });

  eventsTest('waits longer after every failure, and starts over once it works', (tester) async {
    expect(sockets, hasLength(1));
    sockets.last._in.close();
    await tester.pump(const Duration(seconds: 2));
    expect(sockets, hasLength(2));
    sockets.last._in.close();
    await tester.pump(const Duration(seconds: 4));
    expect(sockets, hasLength(2));
    await tester.pump(const Duration(seconds: 1));
    expect(sockets, hasLength(3));
    sockets.last._in.add('{"t":"hello","id":"a"}');
    expect(events.id, 'a');
    sockets.last._in.close();
    await tester.pump(const Duration(seconds: 2));
    expect(sockets, hasLength(4));
  });

  eventsTest('a connection that no longer answers is replaced, one that does is kept', (tester) async {
    for (var i = 1; i <= 3; i++) {
      await tester.pump(const Duration(seconds: 40));
      expect(sockets.single.sent, List.filled(i, 'ping'));
      sockets.single._in.add('{"t":"pong"}');
    }
    await tester.pump(const Duration(seconds: 40)); // asks, hears nothing
    await tester.pump(const Duration(seconds: 40));
    expect(sockets.first.closed, isTrue);
    await tester.pump(const Duration(seconds: 2));
    expect(sockets, hasLength(2));
  });

  eventsTest('signed out it stays quiet', (tester) async {
    sockets.last._in.close();
    await tester.pump();
    api.token = '';
    events.sync();
    await tester.pump(const Duration(minutes: 5));
    expect(sockets, hasLength(1));
    sockets.last.closed = true; // it closed itself
  });
}
