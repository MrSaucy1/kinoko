import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko/core/api.dart';
import 'package:kinoko/player/controller.dart';
import 'package:kinoko/player/request.dart';
import 'package:kinoko/services/device.dart';
import 'package:kinoko/services/room.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'support/fake_engine.dart';
import 'support/harness.dart';

/// One websocket connection, with the server's end in the test's hands.
class FakeSocket implements WebSocketChannel {
  final _in = StreamController<dynamic>(sync: true);
  final sent = <Json>[];
  int? code;

  void say(Json m) => _in.add(jsonEncode(m));
  void drop([int? closeCode]) {
    code = closeCode;
    _in.close();
  }

  @override
  Stream<dynamic> get stream => _in.stream;
  @override
  late final WebSocketSink sink = _Sink(this);
  @override
  int? get closeCode => code;
  @override
  String? get closeReason => null;
  @override
  String? get protocol => null;
  @override
  Future<void> get ready => Future.value();
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

class _Sink implements WebSocketSink {
  final FakeSocket s;
  _Sink(this.s);
  @override
  void add(dynamic data) => s.sent.add(jsonDecode(data as String) as Json);
  @override
  void addError(Object error, [StackTrace? stackTrace]) {}
  @override
  Future<void> addStream(Stream<dynamic> stream) async {}
  @override
  Future<void> close([int? closeCode, String? closeReason]) async {}
  @override
  Future<void> get done => Future.value();
}

final sockets = <FakeSocket>[];
FakeSocket get socket => sockets.last;
late FakeEngine engine;
late PlaybackController c;
var clock = DateTime(2027);

Json info(int fileId, {int? episode}) => {
      'code': 'ABC234', 'fileId': fileId, 'title': {'id': 7, 'title': 'Serie'}, 'vote': null,
      'episode': episode == null ? null : {'id': episode, 'season': 1, 'episode': episode, 'name': 'Afl $episode'},
      'members': [{'id': 'u1', 'name': 'A'}, {'id': 'u2', 'name': 'B'}], //
    };
Json state(bool playing, double position) => {'playing': playing, 'position': position};

Future<void> join(WidgetTester tester, FakeServer server, {String me = 'u1', bool playing = true, double position = 300}) async {
  sockets.clear();
  clock = DateTime(2027);
  Phone.onWifi = () async => true;
  server.on('GET /api/watch/ABC234', (_) => info(101, episode: 1));
  server.on('GET /api/titles/7', (_) => show(7));
  server.on('POST /api/watch/ABC234/play', (_) => {'fileId': 101, 'mode': 'direct', 'url': '/f', 'duration': 1200, 'state': state(playing, position)});
  c = PlaybackController(const PlayRequest(roomCode: 'ABC234'), engine = FakeEngine(), now: () => clock, room: (code, guest) => WatchRoom(code, guest: guest, open: (_) {
        final s = FakeSocket();
        sockets.add(s);
        return s;
      }));
  await c.start();
  await tester.pump(const Duration(milliseconds: 100));
  socket.say({'t': 'hello', 'you': me, 'room': info(101, episode: 1), 'state': state(playing, position), 'chat': []});
  await tester.pump();
}

void room(String name, Future<void> Function(WidgetTester, FakeServer) body) => screenTest(name, (tester, server) async {
      await body(tester, server);
      c.dispose();
      await tester.pump(const Duration(seconds: 3));
    });

void main() {
  room('joining starts where the others are, not at zero', (tester, server) async {
    await join(tester, server);
    expect(engine.opened.single.start, 300);
    expect(engine.isPlaying, isTrue);
  });

  room('a dropped connection comes back and follows what happened meanwhile', (tester, server) async {
    await join(tester, server);
    engine.at(300);
    socket.drop();
    await tester.pump();
    c.pause(); // nobody hears this
    expect(c.toast, contains('Geen verbinding met de kijksessie'));
    await tester.pump(const Duration(seconds: 2));
    expect(sockets, hasLength(2));
    socket.say({'t': 'hello', 'you': 'u1', 'room': info(101, episode: 1), 'state': state(true, 420), 'chat': []});
    await tester.pump();
    expect(engine.isPlaying, isTrue);
    expect(engine.seeks.last, 420);
    expect(engine.opened, hasLength(1)); // the picture itself never went away
  });

  room('says something regularly, and notices when nothing comes back', (tester, server) async {
    await join(tester, server);
    await tester.pump(const Duration(seconds: 31));
    expect(socket.sent.last['t'], 'ping');
    await tester.pump(const Duration(seconds: 30)); // no pong
    await tester.pump(const Duration(seconds: 2));
    expect(sockets, hasLength(2));
  });

  room('a room that is gone is not tried again', (tester, server) async {
    await join(tester, server);
    socket.drop(4001);
    await tester.pump(const Duration(seconds: 60));
    expect(sockets, hasLength(1));
    expect(c.room!.log.last.text, contains('bestaat niet meer'));
  });

  room('at the end one member asks for the next episode and starts it', (tester, server) async {
    await join(tester, server);
    engine.at(1195);
    engine.end();
    await tester.pump();
    expect(socket.sent.where((m) => m['t'] == 'load').single['fileId'], 102);
    server.on('POST /api/watch/ABC234/play', (_) => {'fileId': 102, 'mode': 'direct', 'url': '/f2', 'duration': 1200, 'state': state(false, 0)});
    socket.say({'t': 'load', 'byId': 'u1', 'room': info(102, episode: 2), 'state': state(false, 0)});
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pump(const Duration(milliseconds: 100));
    expect(c.episode!['id'], 2);
    expect(socket.sent.last['t'], 'play');
    expect(engine.isPlaying, isTrue);
  });

  room('the others wait for that one', (tester, server) async {
    await join(tester, server, me: 'u2');
    engine.at(1195);
    engine.end();
    await tester.pump(const Duration(seconds: 2));
    expect(socket.sent.where((m) => m['t'] == 'load'), isEmpty);
    await tester.pump(const Duration(seconds: 4)); // the first one is not there after all
    expect(socket.sent.where((m) => m['t'] == 'load'), hasLength(1));
  });

  room('late for the next episode: falls in with what is already playing', (tester, server) async {
    await join(tester, server, me: 'u2');
    engine.at(1195);
    engine.end();
    await tester.pump(const Duration(seconds: 6));
    server.on('POST /api/watch/ABC234/play', (_) => {'fileId': 102, 'mode': 'direct', 'url': '/f2', 'duration': 1200, 'state': state(true, 40)});
    // The server answers only this member: nobody started anything (byId is empty), the room plays on.
    socket.say({'t': 'load', 'byId': '', 'room': info(102, episode: 2), 'state': state(true, 40)});
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pump(const Duration(milliseconds: 100));
    expect(c.episode!['id'], 2);
    expect(engine.opened.last.start, 40);
    expect(engine.isPlaying, isTrue);
    expect(socket.sent.where((m) => m['t'] == 'play' || m['t'] == 'pause'), isEmpty); // and leaves the others alone
  });

  room('changing quality keeps in step with the room', (tester, server) async {
    await join(tester, server);
    engine.at(300);
    clock = clock.add(const Duration(seconds: 10));
    server.on('POST /api/watch/ABC234/play', (_) => {'fileId': 101, 'mode': 'hls', 'url': '/f', 'duration': 1200, 'state': state(true, 310)});
    await c.setQuality('720');
    await tester.pump(const Duration(milliseconds: 100));
    expect(engine.opened.last.start, 310);
    expect(engine.isPlaying, isTrue);
  });

  room('the room moves to a season that was not fetched yet, and the old session ends', (tester, server) async {
    await join(tester, server);
    final two = show(7);
    two['seasons'] = [...two['seasons'] as List, {'season': 2, 'count': 1, 'episodes': []}];
    c.detail!['seasons'] = two['seasons'];
    server.on('GET /api/titles/7', (q) => q.query['season'] == '2'
        ? {...show(7), 'seasons': [{'season': 2, 'count': 1, 'episodes': [{'id': 4, 'season': 2, 'episode': 1, 'name': 'Afl 4', 'versions': [version(104)]}]}]}
        : FakeError(500, 'x'));
    c.source!['sessionId'] = 'peer-session';
    server.on('POST /api/watch/ABC234/play', (_) => {'fileId': 104, 'method': 'remux', 'mode': 'hls', 'url': '/f4', 'sessionId': 'n', 'duration': 1200, 'state': state(false, 0)});
    socket.say({'t': 'load', 'byId': 'u2', 'room': {...info(104), 'episode': {'id': 4, 'season': 2, 'episode': 1, 'name': 'Afl 4'}}, 'state': state(false, 0)});
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pump(const Duration(milliseconds: 100));
    expect(c.episode!['id'], 4);
    expect(c.versions.single['fileId'], 104);
    final play = server.to('POST /api/watch/ABC234/play').last.body;
    expect((play['caps'] as Json)['v'], 2);
    expect(server.to('DELETE /api/hls/peer-session'), hasLength(1));
  });
}
