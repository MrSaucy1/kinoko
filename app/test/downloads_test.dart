import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko/core/api.dart';
import 'package:kinoko/services/device.dart';
import 'package:kinoko/services/downloads.dart';

import 'support/harness.dart';

const size = 6000000;

/// Serves files of [size] bytes slowly enough to interrupt; the path picks the filling.
class FileServer {
  late HttpServer http;
  final ranges = <String?>[];
  int sent = 0;

  /// Stop after this many bytes, as when the connection drops.
  int? breakAfter;
  bool slow = true;
  String current = '/A';

  Future<void> start([int port = 0]) async {
    http = await HttpServer.bind('127.0.0.1', port);
    http.listen((q) async {
      try {
        if (q.uri.path == '/api/play') {
          await q.drain<void>();
          q.response.headers.contentType = ContentType.json;
          q.response.write('{"download":"$current"}');
          return await q.response.close();
        }
        final range = q.headers.value('range');
        ranges.add(range);
        final from = range == null ? 0 : int.parse(range.split('=')[1].split('-')[0]);
        final fill = q.uri.path.codeUnitAt(1);
        if (from >= size) {
          q.response.statusCode = 416;
          return await q.response.close();
        }
        if (range != null) {
          q.response.statusCode = 206;
          q.response.headers.set('content-range', 'bytes $from-${size - 1}/$size');
        }
        q.response.contentLength = size - from;
        for (var i = from; i < size; i += 100000) {
          if (breakAfter != null && i - from >= breakAfter!) {
            return await q.response.close(); // fewer bytes than promised: the connection breaks
          }
          q.response.add(List.filled(i + 100000 > size ? size - i : 100000, fill));
          await q.response.flush();
          sent += 100000;
          if (slow) await Future<void>.delayed(const Duration(milliseconds: 10));
        }
        await q.response.close();
      } catch (_) {
        // The app hung up.
      }
    });
  }
}

Future<void> until(bool Function() ok, {int seconds = 10}) async {
  final end = DateTime.now().add(Duration(seconds: seconds));
  while (!ok()) {
    if (DateTime.now().isAfter(end)) fail('took too long: ${[for (final x in open) for (final i in x.items) '${i.status} ${i.received}/${i.total} ${i.error}']} ranges ${server.ranges}');
    await Future<void>.delayed(const Duration(milliseconds: 20));
  }
}

late FileServer server;
final open = <Downloads>[];

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  HttpOverrides.global = null;
  late Directory tmp;
  late Downloads d;

  Future<Downloads> launch() async {
    final x = Downloads.fresh()..retrySeconds = const [0, 0, 0];
    open.add(x);
    await x.load();
    return x;
  }

  Json meta(int file, {int title = 1}) => {'titleId': title, 'episodeId': 0, 'fileId': file, 'title': 'Film'};
  Future<void> add(Downloads d, int file, String path, {int title = 1}) => d.start(meta: meta(file, title: title), play: {'download': path});
  File index() => File('${tmp.path}/downloads/index.json');

  setUp(() async {
    tmp = await Directory.systemTemp.createTemp('kdl');
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(const MethodChannel('plugins.flutter.io/path_provider'), (c) async => tmp.path);
    server = FileServer();
    await server.start();
    await signIn();
    api.serverUrl = 'http://127.0.0.1:${server.http.port}';
    Phone.onWifi = () async => true;
    Phone.freeBytes = () async => null;
    d = await launch();
  });
  tearDown(() async {
    for (final x in open) {
      for (final i in x.items) {
        x.pause(i);
      }
      x.dispose();
    }
    open.clear();
    await server.http.close(force: true);
    await Future<void>.delayed(const Duration(milliseconds: 100));
    await tmp.delete(recursive: true);
  });

  /// The process is gone: its transfer stops, nothing is saved any more.
  Future<void> kill(Downloads x) async {
    final saved = await index().readAsString();
    for (final i in x.items) {
      x.pause(i);
    }
    await Future<void>.delayed(const Duration(milliseconds: 200));
    await index().writeAsString(saved);
  }

  test('closing the app halfway: the download is still there and goes on', () async {
    await add(d, 1, '/A');
    expect(await index().readAsString(), contains('"titleId":1'));
    await until(() => d.items.first.received > 1000000);
    await kill(d);
    final part = await d.fileOf(d.items.first).length();
    final again = await launch();
    expect(again.items.single.received, part);
    await until(() => again.items.single.status == 'done');
    expect(server.ranges, ['bytes=0-', 'bytes=${part - 64 * 1024}-']); // not from the start
    expect(await again.fileOf(again.items.single).length(), size);
  });

  test('not by itself on mobile data', () async {
    await add(d, 1, '/A');
    await until(() => d.items.first.received > 1000000);
    await kill(d);
    Phone.onWifi = () async => false;
    final again = await launch();
    await Future<void>.delayed(const Duration(milliseconds: 100));
    expect(again.items.single.status, 'paused');
    await again.nudge();
    expect(again.items.single.status, 'paused');
    await again.resume(again.items.single); // but when asked it does
    await until(() => again.items.single.status == 'done');
  });

  test('wifi gone: waits for it instead of using mobile data, then goes on', () async {
    await add(d, 1, '/A');
    await until(() => d.items.first.received > 1000000);
    Phone.onWifi = () async => false;
    final port = server.http.port;
    server.breakAfter = 0; // the network changes under it
    await server.http.close(force: true);
    await until(() => d.items.first.status == 'paused');
    expect(d.items.first.error, contains('wifi'));
    server.breakAfter = null;
    await server.start(port);
    // What was asked for, not what was sent: the server may go on for a while after the app hung up.
    server.ranges.clear();
    await d.nudge();
    await Future<void>.delayed(const Duration(milliseconds: 100));
    expect(server.ranges, isEmpty);
    Phone.onWifi = () async => true;
    await d.nudge();
    await until(() => d.items.first.status == 'done');
    expect(server.ranges.single, isNot('bytes=0-'));
  });

  test('two versions of one film are two files', () async {
    await add(d, 1, '/A');
    await until(() => d.items.first.received > 1000000);
    d.pause(d.items.first);
    await add(d, 2, '/B');
    await until(() => d.items.first.status == 'done');
    expect(d.items, hasLength(2));
    expect((await d.fileOf(d.items.first).readAsBytes()).every((b) => b == 66), isTrue);
  });

  test('replaced on the server under the same number: starts over', () async {
    await add(d, 1, '/A');
    await until(() => d.items.first.received > 1000000);
    d.pause(d.items.first);
    await until(() => !d.items.first.busy);
    await Future<void>.delayed(const Duration(milliseconds: 100));
    server.current = '/B';
    await add(d, 1, '/B');
    await until(() => d.items.first.status == 'done');
    expect((await d.fileOf(d.items.first).readAsBytes()).every((b) => b == 66), isTrue);
  });

  test('complete on disk but noted as paused: done, without fetching it again', () async {
    server.slow = false;
    await add(d, 1, '/A');
    await until(() => d.items.first.status == 'done');
    d.items.first.status = 'paused';
    server.sent = 0;
    await d.resume(d.items.first);
    await until(() => d.items.first.status == 'done');
    expect(server.sent, lessThanOrEqualTo(100000));
  });

  test('a dropped connection goes on by itself', () async {
    server.breakAfter = 2000000;
    await add(d, 1, '/A');
    await until(() => d.items.first.received >= 1900000);
    server.breakAfter = null;
    await until(() => d.items.first.status == 'done');
    expect(await d.fileOf(d.items.first).length(), size);
    expect(server.ranges.length, greaterThan(1));
  });

  test('a full disk stops at once and says so', () async {
    await add(d, 9, '/A');
    d.pause(d.items.first);
    await Future<void>.delayed(const Duration(milliseconds: 200));
    final f = d.fileOf(d.items.first);
    if (await f.exists()) await f.delete();
    await Link(f.path).create('/dev/full');
    server.sent = 0;
    await d.resume(d.items.first);
    await until(() => d.items.first.status == 'failed');
    expect(d.items.first.error, contains('opslag'));
    expect(server.sent, lessThan(size));
  });

  test('too little room is noticed before anything is fetched', () async {
    Phone.freeBytes = () async => 1000000;
    await add(d, 1, '/A');
    await until(() => d.items.first.status == 'failed');
    expect(d.items.first.error, contains('vol'));
    expect(await d.fileOf(d.items.first).exists(), isFalse);
  });

  test('belongs to one account on one server', () async {
    server.slow = false;
    await add(d, 1, '/A');
    await until(() => d.items.first.status == 'done');
    api.user = {'id': 2, 'name': 'Kind'};
    expect(d.items, isEmpty);
    expect(d.othersBytes, size);
    api.user = {'id': 1, 'name': 'Test'};
    final home = api.serverUrl;
    api.serverUrl = 'http://ander.test';
    expect(d.items, isEmpty);
    api.serverUrl = home;
    expect(d.items, hasLength(1));
  });

  test('a damaged list falls back to the copy; leftovers are swept up; old lists still open', () async {
    server.slow = false;
    await add(d, 1, '/A');
    await until(() => d.items.first.status == 'done');
    await d.resume(d.items.first); // saves again, so the copy knows it too
    await until(() => d.items.first.status == 'done');
    await Future<void>.delayed(const Duration(milliseconds: 100));
    await index().writeAsString('[{"id":');
    await File('${tmp.path}/downloads/99_0.mkv').writeAsString('forgotten');
    final again = await launch();
    expect(again.items, hasLength(1));
    expect(File('${tmp.path}/downloads/99_0.mkv').existsSync(), isFalse);

    await File('${tmp.path}/downloads/3_0.mkv').writeAsString('film');
    await index().writeAsString('[{"id":"3:0","meta":{"titleId":3,"episodeId":0,"fileId":3,"title":"Oud"},"received":4,"total":4,"status":"done"}]');
    final old = await launch();
    expect(old.items.single.status, 'done');
    expect(old.fileOf(old.items.single).existsSync(), isTrue);
  });

  test('a file that lost its end is not called complete', () async {
    server.slow = false;
    await add(d, 1, '/A');
    await until(() => d.items.first.status == 'done');
    await Future<void>.delayed(const Duration(milliseconds: 100));
    await d.fileOf(d.items.first).writeAsString('half');
    final again = await launch();
    expect(again.items.single.status, 'failed');
  });

  test('removing during the transfer leaves nothing behind', () async {
    await add(d, 1, '/A');
    await until(() => d.items.first.received > 1000000);
    final f = d.fileOf(d.items.first);
    await d.remove(d.items.first);
    expect(f.existsSync(), isFalse);
    expect(d.items, isEmpty);
  });
}
