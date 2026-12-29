import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:kinoko_core/api.dart';
import 'package:kinoko_music/data/account.dart';
import 'package:kinoko_music/data/downloads.dart';
import 'package:kinoko_music/data/models.dart';

import 'support/fakes.dart';

final dl = MusicDownloads.instance;
late Directory docs;
late FakeServer server;

/// Real files, so real time.
void downloads(String name, Future<void> Function() body) => test(name, () async {
      docs = useStorage();
      server = FakeServer();
      await http.runWithClient(() async {
        await signIn();
        await Account.instance.open();
        await body();
        dl.close();
        await done();
      }, () => server.client);
    });

/// Waits for downloads to finish.
Future<void> done() async {
  for (var i = 0; i < 300; i++) {
    await Future<void>.delayed(const Duration(milliseconds: 5));
    if (!dl.busy && i > 10) return;
  }
}

List<Track> songs(int n, {String? title}) => tracksOf([for (var i = 1; i <= n; i++) trackJson(i, title: title == null ? null : '$title $i')]);
String heard(int id) => File(dl.pathOf(id)!).readAsStringSync();
Future<void> switchTo({int user = 1, String url = 'http://a.test:8096', String id = 'server-a'}) async {
  server.id = id;
  final prefs = api.prefs;
  final ids = prefs.getString('music_server_ids');
  await signIn(user: user, server: url, prefs: {if (ids != null) 'music_server_ids': ids});
  await Account.instance.sync();
  await done();
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  downloads('song 1 of server B is not song 1 of server A (D5)', () async {
    server.audio = (id) => utf8.encode('A$id');
    await dl.add('album', 5, 'Album A', null, songs(2));
    await done();
    expect([dl.count, heard(1)], [2, 'A1']);

    server.answers['/api/music/albums/5'] = (_) => {'items': [trackJson(1, title: 'Iets anders', duration: 90)]};
    await switchTo(url: 'http://b.test:8096', id: 'server-b');
    expect([dl.pathOf(1), dl.count, dl.collections], [null, 0, isEmpty]);
    server.audio = (id) => utf8.encode('B$id');
    await dl.add('album', 5, 'Album B', null, songs(1));
    await done();
    expect(heard(1), 'B1');

    // Back again: everything of A is still there.
    server.answers['/api/music/albums/5'] = (_) => {'items': [trackJson(1), trackJson(2)]};
    await switchTo();
    expect([dl.count, heard(1), dl.collections.single['name']], [2, 'A1', 'Album A']);
    expect(dl.otherBytes, greaterThan(0));
    await dl.clearOthers();
    expect([dl.otherBytes, dl.count], [0, 2]);
  });

  downloads('another account on the same server sees none of it; the same server at another address does', () async {
    await dl.add('album', 5, 'Album', null, songs(1));
    await done();
    server.answers['/api/music/albums/5'] = (_) => {'items': [trackJson(1)]};
    await switchTo(user: 2);
    expect(dl.collections, isEmpty);
    await switchTo(url: 'https://thuis.test');
    expect(dl.pathOf(1), isNotNull);
  });

  downloads('switching while a download runs leaves nothing behind in the other account', () async {
    final hold = server.holds['/api/music/stream/1-4'] = Completer<void>();
    server.holds['/api/music/stream/1-3'] = hold;
    server.holds['/api/music/stream/1-2'] = hold;
    await dl.add('album', 5, 'Album', null, songs(1));
    await Future<void>.delayed(const Duration(milliseconds: 30));
    expect(dl.busy, isTrue);
    server.id = 'server-b';
    await signIn(server: 'http://b.test:8096');
    await Account.instance.sync();
    hold.complete();
    await done();
    expect([dl.count, dl.pathOf(1)], [0, null]);
  });

  downloads('downloads of an older version count only after the server confirmed them', () async {
    dl.close();
    final old = Directory('${docs.path}/music');
    for (final d in old.listSync()) {
      d.deleteSync(recursive: true);
    }
    File('${old.path}/1.audio').writeAsStringSync('oud 1');
    File('${old.path}/2.audio').writeAsStringSync('oud 2');
    File('${old.path}/3.audio').writeAsStringSync('oud 3');
    File('${old.path}/9.audio.part').writeAsStringSync('half');
    Json have(int i, String title, double d) => {'track': trackJson(i, title: title, duration: d), 'size': 5};
    File('${old.path}/index.json').writeAsStringSync(jsonEncode({
      'tracks': {'1': have(1, 'Nummer 1', 200), '2': have(2, 'Van een andere server', 91), '3': have(3, 'Ook van elders', 77)},
      'collections': [
        {'kind': 'album', 'id': 5, 'name': 'Album', 'trackIds': [1, 2], 'meta': {}},
        {'kind': 'album', 'id': 6, 'name': 'Vreemd', 'trackIds': [3], 'meta': {}},
      ],
    }));
    await Account.instance.open();
    expect([dl.pathOf(1), dl.pathOf(2)], [null, null]);
    server.answers['/api/music/albums/5'] = (_) => {'items': [trackJson(1), trackJson(2)]};
    server.answers['/api/music/albums/6'] = (_) => {'items': [trackJson(3)]};
    await dl.sync();
    await done();
    expect([heard(1), heard(2)], ['oud 1', 'song 2']); // the same song stays, the other is fetched again
    expect([for (final c in dl.collections) c['name']], ['Album']);
    expect(dl.pathOf(3), isNull);
    expect(old.listSync().whereType<File>(), isEmpty);
  });

  downloads('all likes, not the first 200 (m20)', () async {
    server.answers['/api/music/likes'] = (u) {
      final from = int.parse(u.queryParameters['offset'] ?? '0'), n = int.parse(u.queryParameters['limit'] ?? '50').clamp(1, 200);
      return {'total': 450, 'items': [for (var i = from + 1; i <= 450 && i <= from + n; i++) trackJson(i, liked: true)]};
    };
    MusicPrefs.downloadLimitMb = 0;
    await dl.add('likes', 0, 'Gelikete nummers', null, songs(1));
    await dl.sync();
    expect((dl.collections.single['trackIds'] as List).length, 450);
  });

  downloads('adding and removing during a sync does not break it (m19)', () async {
    await dl.add('album', 5, 'Vijf', null, songs(1));
    await dl.add('album', 6, 'Zes', null, songs(1));
    final hold = server.holds['/api/music/albums/5'] = Completer<void>();
    server.answers['/api/music/albums/5'] = server.answers['/api/music/albums/6'] = (_) => {'items': [trackJson(1)]};
    final sync = dl.sync();
    await dl.add('album', 7, 'Zeven', null, songs(1));
    await dl.remove('album', 6);
    hold.complete();
    await sync;
    expect([for (final c in dl.collections) c['name']], ['Vijf', 'Zeven']);
  });

  downloads('app closed halfway: the choice is kept, half files and strays are tidied up (m17)', () async {
    server.online = false;
    await dl.add('album', 5, 'Album', null, songs(2));
    await done();
    expect(dl.status, 'Geen verbinding');
    final dir = docs.listSync(recursive: true).whereType<File>().firstWhere((f) => f.path.endsWith('index.json')).parent;
    File('${dir.path}/1.audio.part').writeAsStringSync('half');
    File('${dir.path}/99.audio').writeAsStringSync('stray');
    await Account.instance.open();
    expect(dl.collections.single['name'], 'Album');
    expect([for (final f in dir.listSync()) f.path.split('/').last], ['index.json']);
    server.online = true;
    dl.retry();
    await done();
    expect([dl.count, heard(2)], [2, 'song 2']);
  });

  downloads('writing fails (storage full): stops and says so, does not hang', () async {
    server.online = false;
    await dl.add('album', 5, 'Album', null, songs(2));
    await done();
    // A folder in the way of the file gives the same kind of failure as a full disk.
    final dir = docs.listSync(recursive: true).whereType<File>().firstWhere((f) => f.path.endsWith('index.json')).parent;
    Directory('${dir.path}/1.audio.part').createSync();
    server.online = true;
    dl.retry();
    await done();
    expect([dl.busy, dl.status, dl.count], [false, 'Opslag vol', 0]);
  });

  downloads('many saves at once leave one whole index', () async {
    await Future.wait([for (var i = 0; i < 20; i++) dl.add('album', i, 'Album $i', null, songs(1))]);
    await done();
    await Account.instance.open();
    expect(dl.collections.length, 20);
  });

  downloads('offline at the start: the last known server opens at once', () async {
    await dl.add('album', 5, 'Album', null, songs(1));
    await done();
    server.online = false;
    server.requests.clear();
    await Account.instance.open();
    expect([dl.pathOf(1), server.requests], [isNotNull, isEmpty]);
  });

  downloads('a session that ran out closes the downloads and says so once', () async {
    await dl.add('album', 5, 'Album', null, songs(1));
    await done();
    var expired = 0;
    Account.instance.onExpired = () => expired++;
    api.addListener(Account.instance.sync);
    addTearDown(() => api.removeListener(Account.instance.sync));
    server.expired = true;
    await expectLater(api.get('/api/music/home'), throwsA(isA<ApiException>()));
    await settle();
    expect([expired, dl.pathOf(1), dl.collections], [1, null, isEmpty]);
  });

  group('hearts', () {
    void likes(String name, Future<void> Function() body) => test(name, () async {
          server = FakeServer();
          await http.runWithClient(() async {
            await signIn();
            Likes.instance.clear();
            await body();
          }, () => server.client);
        });

    likes('a heart that was switched off stays off when the list is drawn again (M4)', () async {
      final j = trackJson(1, liked: true);
      Likes.instance.learn({'items': [j]});
      expect(Likes.instance.has(1), isTrue);
      await Likes.instance.toggle(1);
      Track.fromJson(j);
      tracksOf([j]);
      expect(Likes.instance.has(1), isFalse);
      expect(server.likes, isNot(contains(1)));
    });

    likes('an answer that was asked for before the tap does not undo it', () async {
      final mark = Likes.instance.mark;
      await Likes.instance.toggle(4);
      Likes.instance.learn({'items': [trackJson(4, liked: false)]}, since: mark);
      expect(Likes.instance.has(4), isTrue);
    });

    likes('three quick taps end where the last one was', () async {
      await Future.wait([Likes.instance.toggle(3), Likes.instance.toggle(3), Likes.instance.toggle(3)]);
      expect([Likes.instance.has(3), server.likes.contains(3)], [true, true]);
    });

    likes('no connection: the heart goes back', () async {
      server.online = false;
      await expectLater(Likes.instance.toggle(3), throwsA(isA<ApiException>()));
      expect(Likes.instance.has(3), isFalse);
    });
  });
}
