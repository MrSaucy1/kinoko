import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko/core/api.dart';
import 'package:kinoko/player/controller.dart';
import 'package:kinoko/player/request.dart';
import 'package:kinoko/player/tracks.dart';
import 'package:kinoko/services/device.dart';

import 'support/fake_engine.dart';
import 'support/harness.dart';

late FakeEngine engine;
late PlaybackController c;
var clock = DateTime(2027);
var exits = 0;

/// A server that decides like server/src/decide.js: the original, then another
/// wrapping, then a conversion; and that says so.
Future<void> start(WidgetTester tester, FakeServer server, PlayRequest req, {Json? title, Json play = const {}}) async {
  clock = DateTime(2027);
  exits = 0;
  Phone.onWifi = () async => true;
  final t = title ?? movie(5, 'Film', extra: {'versions': [version(1)]});
  server.on('GET /api/titles/${t['id']}', (_) => t);
  var n = 0;
  server.on('POST /api/play', (call) {
    final avoid = strings(call.body['avoid']);
    final way = call.body['quality'] != 'original' || avoid.contains('remux') ? 'transcode' : avoid.contains('direct') ? 'remux' : 'direct';
    n++;
    return {
      'fileId': call.body['fileId'], 'method': way, 'mode': way == 'direct' ? 'direct' : 'hls', 'quality': way == 'transcode' ? '1080' : 'original', 'duration': 1200, 'subtitles': [], 'markers': {},
      'audioIndex': call.body['audio'], 'chapters': [], 'burnSub': null, 'forcedSub': null,
      if (way == 'direct') 'url': '/api/stream/t$n' else ...{'url': '/api/hls/s$n/index.m3u8', 'sessionId': 's$n'}, ...play, //
    };
  });
  c = PlaybackController(req, engine = FakeEngine(), now: () => clock)..onExit = () => exits++;
  await c.start();
  await tester.pump(const Duration(milliseconds: 100));
}

Future<void> wait(WidgetTester tester, int seconds) async {
  for (var i = 0; i < seconds; i++) {
    clock = clock.add(const Duration(seconds: 1));
    await tester.pump(const Duration(seconds: 1));
  }
}

List<Json> plays(FakeServer s) => [for (final r in s.to('POST /api/play')) r.body];
List<String> ended(FakeServer s) => [for (final r in s.calls) if (r.method == 'DELETE' && r.path.startsWith('/api/hls/')) r.path.split('/').last];

void player(String name, Future<void> Function(WidgetTester, FakeServer) body) => screenTest(name, (tester, server) async {
      await body(tester, server);
      c.leave();
      await tester.pump(const Duration(seconds: 3));
    });

/// Three seasons; like the server, only the asked one has its episodes.
Json series(Map<String, String> query, {int next = 1}) {
  final all = {0: [90], 1: [1, 2], 2: [3], 3: [4]};
  final want = query['season'] == null ? null : (int.tryParse(query['season']!) ?? next);
  return {
    ...show(7),
    'nextUp': {'episodeId': all[next]!.first, 'season': next, 'episode': 1},
    'season': want,
    'seasons': [
      for (final s in all.entries)
        {
          'season': s.key, 'count': s.value.length,
          'episodes': [
            if (want == null || want == s.key)
              for (final id in s.value) {'id': id, 'season': s.key, 'episode': s.value.indexOf(id) + 1, 'name': 'Afl $id', 'overview': '', 'duration': 1200, 'versions': [version(100 + id)]},
          ], //
        },
    ],
  };
}

void main() {
  group('getting it to play', () {
    player('says what mpv can do and where to begin', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5, resume: 640));
      final body = plays(server).single;
      expect(body['caps'], allOf(containsPair('v', 2), containsPair('audioTracks', true)));
      expect((body['caps'] as Json).keys, isNot(contains('containers'))); // a list would make older servers convert
      expect(body['position'], 640);
      expect(body, isNot(contains('avoid')));
      expect(c.direct, isTrue);
    });

    player('a file mpv cannot read: another wrapping, then converted, then an error', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5, resume: 300));
      engine.at(310);
      engine.nextDuration = null;
      server.on('GET /api/info', (_) => const <String, dynamic>{});
      engine.end(); // reopening
      await wait(tester, 2);
      engine.fail('Failed to recognize file format.');
      await wait(tester, 2);
      expect(plays(server).last, allOf(containsPair('avoid', ['direct']), containsPair('position', 310)));
      expect(c.remuxed, isTrue);
      expect(engine.opened.last, (url: 'http://k.test:8096/api/hls/s3/index.m3u8', start: 310.0, play: true));
      engine.nextDuration = 1200;
      engine.fail('Failed to initialize a decoder for codec \'hevc\'.');
      await wait(tester, 2);
      expect(plays(server).last['avoid'], ['direct', 'remux']);
      expect(c.phase, PlayPhase.ready);
      expect(ended(server), contains('s3'));
    });

    player('one failed connection is not the fault of the file, two are', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      engine.at(20);
      engine.nextDuration = null;
      engine.end();
      await wait(tester, 2);
      engine.fail('Failed to open http://k.test:8096/api/stream/t2.');
      await wait(tester, 3);
      expect(plays(server).last, isNot(contains('avoid')));
      engine.fail('Failed to open http://k.test:8096/api/stream/t3.');
      await wait(tester, 5);
      expect(plays(server).last['avoid'], ['direct']);
    });

    player('a file that always stops at one spot is converted there', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      for (var i = 0; i < 3; i++) {
        engine.at(600);
        engine.end();
        await wait(tester, 9);
      }
      expect(c.phase, PlayPhase.ready);
      expect(plays(server).last, allOf(containsPair('avoid', ['direct']), containsPair('position', 600)));
    });

    player('an older server that names no method is not asked for another one', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5), play: {'method': null});
      engine.nextDuration = null;
      engine.at(20);
      engine.end();
      await wait(tester, 2);
      engine.fail('Failed to recognize file format.');
      await wait(tester, 3);
      expect(plays(server).every((b) => !b.containsKey('avoid')), isTrue);
    });

    player('the next episode, and "Origineel" by hand, start with a clean slate', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 7, episodeId: 1), title: show(7));
      engine.at(20);
      engine.nextDuration = null;
      engine.end();
      await wait(tester, 2);
      engine.fail('Failed to recognize file format.');
      engine.nextDuration = 1200;
      await wait(tester, 2);
      expect(c.remuxed, isTrue);
      await c.setQuality('original');
      await wait(tester, 1);
      expect(plays(server).last, isNot(contains('avoid')));
      c.goNext();
      await wait(tester, 1);
      expect(plays(server).last, allOf(containsPair('fileId', 102), isNot(contains('avoid'))));
    });
  });

  group('sessions', () {
    player('every conversion is ended once: on switching, on the next episode and on closing', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 7, episodeId: 1, quality: '720'), title: show(7));
      await c.setQuality('480');
      await wait(tester, 1);
      expect(ended(server), ['s1']);
      c.goNext();
      await wait(tester, 1);
      expect(ended(server), ['s1', 's2']);
      c.leave();
      await tester.pump();
      expect(ended(server), ['s1', 's2', 's3']);
    });

    player('the place is given back before asking again, also when that fails', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5, quality: '720'));
      engine.at(600);
      server.calls.clear();
      server.on('POST /api/play', (_) => FakeError(503, 'De server is druk met andere omzettingen. Probeer het zo opnieuw.'));
      engine.end();
      await wait(tester, 2);
      final order = [for (final x in server.calls) if (x.path.startsWith('/api/hls/s1') && x.method == 'DELETE' || x.path == '/api/play') x.method];
      expect(order, ['DELETE', 'POST']);
      expect(c.phase, PlayPhase.failed);
      expect(c.error, 'De server is druk met andere omzettingen. Probeer het zo opnieuw.');
      // "Opnieuw proberen"
      server.on('POST /api/play', (_) => {'fileId': 1, 'method': 'transcode', 'mode': 'hls', 'quality': '720', 'url': '/api/hls/n/index.m3u8', 'sessionId': 'n', 'duration': 1200});
      c.play();
      await wait(tester, 1);
      expect(c.phase, PlayPhase.ready);
      expect(engine.opened.last.start, 600);
      expect(ended(server), ['s1']);
    });

    player('a busy server right at the start says so, whoever answers', (tester, server) async {
      server.on('GET /api/titles/5', (_) => movie(5, 'Film', extra: {'versions': [version(1)]}));
      server.on('POST /api/play', (_) => FakeError(503, 'Er ging iets mis (503).'));
      c = PlaybackController(const PlayRequest(titleId: 5), engine = FakeEngine());
      await c.start();
      expect(c.phase, PlayPhase.failed);
      expect(c.error, contains('te druk'));
    });

    player('a session the server no longer knows is asked for again at the same place', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5, quality: '720'));
      engine.at(500);
      server.on('GET /api/hls/s1/index.m3u8', (_) => FakeError(404, 'Afspeelsessie verlopen.'));
      await wait(tester, 24);
      expect(c.phase, PlayPhase.ready);
      expect(plays(server).last['position'], 500);
      expect(engine.opened.last, (url: 'http://k.test:8096/api/hls/s2/index.m3u8', start: 500.0, play: true));
    });

    player('after a pause a new server still has the conversion', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5, quality: '720'));
      engine.at(400);
      c.pause();
      clock = clock.add(const Duration(minutes: 40));
      c.play();
      await tester.pump(const Duration(milliseconds: 100));
      expect(engine.opened, hasLength(1));
    });
  });

  group('preferences', () {
    player('come from the account and are changed there', (tester, server) async {
      server.on('GET /api/player/prefs', (_) => {'subSize': 'large', 'subColor': 'yellow', 'autoNext': true, 'stats': true, 'subPosition': 'nonsense'});
      await start(tester, server, const PlayRequest(titleId: 5));
      expect(c.prefs['subSize'], 'large');
      expect(c.prefs['subPosition'], 'low');
      expect(engine.log.last, 'look large');
      await c.prefs.set('subSize', 'huge');
      expect(engine.log.last, 'look huge');
      expect(server.to('PUT /api/player/prefs').single.body, {'subSize': 'huge'});
    });

    player('changed without a connection: sent later, not overwritten', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      server.online = false;
      await c.prefs.set('subColor', 'yellow');
      server.online = true;
      server.on('GET /api/player/prefs', (_) => {'subColor': 'white', 'subSize': 'small'});
      server.on('PUT /api/player/prefs', (_) => FakeError(500, 'x'));
      await c.prefs.load();
      expect((c.prefs['subColor'], c.prefs['subSize']), ('yellow', 'small'));
      server.on('PUT /api/player/prefs', (_) => const <String, dynamic>{});
      server.on('GET /api/player/prefs', (_) => {'subColor': 'yellow'});
      await c.prefs.load();
      expect(server.to('PUT /api/player/prefs').last.body, {'subColor': 'yellow'});
      server.calls.clear();
      await c.prefs.load();
      expect(server.to('PUT /api/player/prefs'), isEmpty);
    });

    player('a server without them: this device remembers', (tester, server) async {
      server.on('GET /api/player/prefs', (_) => FakeError(404, 'x'));
      server.on('PUT /api/player/prefs', (_) => FakeError(404, 'x'));
      await start(tester, server, const PlayRequest(titleId: 5));
      await c.prefs.set('subSize', 'small');
      await c.prefs.load();
      expect(c.prefs['subSize'], 'small');
      expect(server.to('PUT /api/player/prefs'), hasLength(1));
    });

    final forced = {'forcedSub': 9, 'subtitles': [{'id': 9, 'lang': 'nl', 'label': 'Nederlands (geforceerd)', 'forced': true, 'url': '/f.vtt'}, {'id': 1, 'lang': 'nl', 'label': 'Nederlands', 'forced': false, 'url': '/s.vtt'}]};
    player('foreign parts are translated with subtitles off, unless that is off too', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5), play: forced);
      engine.audioTracks = const [MediaTrack('1', language: 'nld')];
      expect(engine.serverSub, 'Nederlands (geforceerd)');
      expect(c.serverSubLabel, isNull); // the menu says "Uit"
      engine.nextAudio = const [MediaTrack('1', language: 'nld')];
      engine.loadedNow(1200);
      await c.prefs.set('forcedSubs', false);
      expect(engine.serverSub, isNull);
      await c.prefs.set('forcedSubs', true);
      expect(engine.serverSub, 'Nederlands (geforceerd)');
    });

    player('a chosen language takes the whole subtitle, not the forced one', (tester, server) async {
      await api.prefs.setString('sub_lang', 'nl');
      await start(tester, server, const PlayRequest(titleId: 5), play: forced);
      expect(engine.serverSub, 'Nederlands');
      c.subtitlesOff();
      expect(engine.serverSub, 'Nederlands (geforceerd)');
    });

    player('forced lines that are in the picture already are not shown twice', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5), play: {...forced, 'burnSub': 3});
      expect(engine.serverSub, isNull);
    });

    player('"vanzelf starten" off: the card waits, and nothing happens at the end', (tester, server) async {
      server.on('GET /api/player/prefs', (_) => {'autoNext': false});
      await start(tester, server, const PlayRequest(titleId: 7, episodeId: 1), title: show(7));
      engine.at(1185);
      expect((c.upNext, c.upNextRunning), (true, false));
      await wait(tester, 12);
      engine.at(1199);
      engine.end();
      await wait(tester, 12);
      expect((c.episode!['id'], c.upNext, exits), (1, true, 0));
      expect(server.to('POST /api/progress').last.body['watched'], isTrue);
      c.goNext(auto: true);
      await wait(tester, 1);
      expect(c.episode!['id'], 2);
      expect(engine.opened.last.play, isTrue);
    });
  });

  group('picture subtitles', () {
    /// Two languages as pictures, next to one as text.
    Json sources(FakeCall q, {bool pictures = true, int n = 0}) {
      final burn = q.body['burnSub'], converted = burn != null || q.body['quality'] != 'original';
      // Forced lines are only added by the server to what is converted anyway.
      final added = converted && !q.body.containsKey('burnSub') ? 2 : burn;
      return {
        'fileId': q.body['fileId'], 'method': converted ? 'transcode' : 'direct', 'mode': converted ? 'hls' : 'direct', 'quality': converted ? '1080' : 'original', 'duration': 1200, 'markers': {}, 'burnSub': added,
        'url': converted ? '/api/hls/p$n/index.m3u8' : '/api/stream/p$n', if (converted) 'sessionId': 'p$n',
        'subtitles': [{'id': 1, 'lang': 'en', 'label': 'Engels', 'forced': false, 'url': '/s.vtt'}],
        'burnSubs': [if (pictures) ...[{'index': 1, 'lang': 'nl', 'title': '', 'forced': false}, {'index': 2, 'lang': 'nl', 'title': '', 'forced': true}]], //
      };
    }

    Future<void> watch(WidgetTester tester, FakeServer server, {String quality = 'original', bool Function(int file)? pictures}) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      c.leave();
      server.calls.clear();
      var n = 0;
      server.on('GET /api/titles/7', (_) => show(7));
      server.on('POST /api/play', (q) => sources(q, n: ++n, pictures: pictures?.call(q.body['fileId'] as int) ?? true));
      c = PlaybackController(PlayRequest(titleId: 7, episodeId: 1, quality: quality), engine = FakeEngine(), now: () => clock);
      engine.nextSubs = const [MediaTrack('1', language: 'nld', codec: 'hdmv_pgs_subtitle'), MediaTrack('2', language: 'fra', codec: 'subrip')];
      await c.start();
      await wait(tester, 1);
    }

    player('chosen: again with them in the picture, at the same place; off: the original again', (tester, server) async {
      await watch(tester, server);
      engine.at(500);
      await c.setPictureSub(c.pictureSubs.first);
      await wait(tester, 1);
      expect(plays(server).last, allOf(containsPair('burnSub', 1), containsPair('position', 500)));
      expect((engine.opened.last.start, c.burnedSub, c.pictureChosen, c.direct), (500, 1, true, false));
      expect(engine.serverSub, isNull);
      engine.at(520);
      c.subtitlesOff();
      await wait(tester, 1);
      expect(plays(server).last, allOf(contains('burnSub'), containsPair('burnSub', null), containsPair('position', 520)));
      expect((engine.opened.last.start, c.direct, c.pictureChosen), (520, true, false));
      expect(ended(server), ['p2']);
      c.leave();
      await tester.pump();
      expect(ended(server), ['p2']); // once
    });

    player('a text subtitle instead: the usual way, with that one on', (tester, server) async {
      await watch(tester, server);
      await c.setPictureSub(c.pictureSubs.first);
      await wait(tester, 1);
      c.setServerSub(listOf(c.source!['subtitles']).first);
      await wait(tester, 1);
      expect((c.direct, engine.serverSub, c.serverSubLabel), (true, 'Engels', 'Engels'));
      expect(ended(server), ['p2']);
    });

    player('a full server: nothing changes, and it says why', (tester, server) async {
      await watch(tester, server);
      engine.at(500);
      server.on('POST /api/play', (_) => FakeError(503, 'De server is druk.'));
      await c.setPictureSub(c.pictureSubs.first);
      expect((c.toast, c.pictureChosen, c.phase), ('De server is druk.', false, PlayPhase.ready));
      server.on('POST /api/play', (q) => sources(q, n: 9));
      engine.end();
      await wait(tester, 2);
      expect(plays(server).last, isNot(contains('burnSub')));
    });

    player('the wanted language only as pictures starts no conversion', (tester, server) async {
      await api.prefs.setString('sub_lang', 'nl');
      await watch(tester, server);
      expect(plays(server).single, isNot(contains('burnSub')));
      expect(c.direct, isTrue);
      expect(engine.subtitleId, isNull); // nor a track that shows nothing
    });

    player('forced pictures come along when it is converted anyway, and can be switched off', (tester, server) async {
      await watch(tester, server, quality: '720');
      expect(plays(server).single, isNot(contains('burnSub')));
      expect((c.burnedSub, c.pictureChosen), (2, false));
      c.subtitlesOff();
      await wait(tester, 1);
      expect(plays(server).last, containsPair('burnSub', null));
      expect(c.burnedSub, isNull);
    });

    player('what was chosen goes along to the next episode, if that has it', (tester, server) async {
      await watch(tester, server, pictures: (file) => file != 103);
      await c.setPictureSub(c.pictureSubs.first);
      await wait(tester, 1);
      c.goNext();
      await wait(tester, 1);
      expect((c.episode!['id'], c.burnedSub), (2, 1));
      c.goNext();
      await wait(tester, 1);
      expect((c.episode!['id'], c.burnedSub, c.direct), (3, null, true));
      expect(ended(server), ['p2', 'p4']);
    });

    player('pictures in the file are left out, unless the server cannot draw them', (tester, server) async {
      await watch(tester, server);
      expect([for (final t in c.embeddedSubs) t.id], ['2']);
      c.source!.remove('burnSubs');
      expect([for (final t in c.embeddedSubs) t.id], ['1', '2']);
      expect(c.pictureSubs, isEmpty);
    });

    test('names in the menu', () {
      expect(pictureLabel({'lang': 'nl', 'forced': true}), 'Nederlands (geforceerd)');
      expect(pictureLabel({'lang': 'eng', 'title': 'SDH'}), 'Engels · SDH');
      expect(pictureLabel({'lang': 'und'}), 'Onbekende taal');
    });
  });

  group('chapters and seasons', () {
    player('chapters: where we are, and nothing for a film with one', (tester, server) async {
      final list = [{'start': 0, 'end': 100, 'title': 'Een'}, {'start': 100, 'end': 1200, 'title': 'Twee'}];
      await start(tester, server, const PlayRequest(titleId: 5), play: {'chapters': list});
      engine.at(150);
      expect(c.chapter!['title'], 'Twee');
      c.source!['chapters'] = [list.first];
      expect(c.chapters, isEmpty);
    });

    player('only the season that is on is fetched, and the next one near its end', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 7, episodeId: 1, season: 1), title: show(7));
      c.leave();
      server.calls.clear();
      server.on('GET /api/titles/7', (q) => series(q.query));
      c = PlaybackController(const PlayRequest(titleId: 7, episodeId: 1, season: 1), engine = FakeEngine(), now: () => clock);
      await c.start();
      await wait(tester, 1);
      expect([for (final q in server.to('GET /api/titles/7')) q.query['season']], ['1']);
      expect(c.nextEpisode!['id'], 2);
      c.goNext();
      await wait(tester, 1);
      expect([for (final q in server.to('GET /api/titles/7')) q.query['season']], ['1', '2']);
      expect(c.nextEpisode!['id'], 3);
    });

    player('the next season could not be fetched in time: asked again at the end', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      c.leave();
      var broken = true;
      server.on('GET /api/titles/7', (q) => q.query['season'] == '2' && broken ? FakeError(500, 'x') : series(q.query));
      c = PlaybackController(const PlayRequest(titleId: 7, episodeId: 2, season: 1), engine = FakeEngine(), now: () => clock)..onExit = () => exits++;
      await c.start();
      await wait(tester, 1);
      expect(c.nextEpisode, isNull);
      broken = false;
      engine.at(1199);
      engine.end();
      await wait(tester, 1);
      expect((c.episode!['id'], exits), (3, 0));
    });

    player('an episode of an unknown season is found', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      c.leave();
      server.on('GET /api/titles/7', (q) => series(q.query));
      c = PlaybackController(const PlayRequest(titleId: 7, episodeId: 4), engine = FakeEngine(), now: () => clock);
      await c.start();
      await wait(tester, 1);
      expect(c.episode!['id'], 4);
      expect(c.fileId, 104);
    });

    player('two episodes in one file: the next is the one after both', (tester, server) async {
      final t = show(7);
      final eps = listOf(listOf(t['seasons']).first['episodes']);
      eps[1]['versions'] = [version(101)];
      await start(tester, server, const PlayRequest(titleId: 7, episodeId: 1), title: t);
      expect(c.nextEpisode!['id'], 3);
      engine.at(60);
      c.pause();
      await tester.pump();
      expect(server.to('POST /api/progress').last.body, allOf(containsPair('fileId', 101), isNot(contains('at')))); // now is the server's own clock
    });

    player('a title whose files are away says so', (tester, server) async {
      server.on('GET /api/titles/5', (_) => movie(5, 'Film', extra: {'versions': [], 'available': false, 'unavailable': {'since': 1, 'message': 'Tijdelijk niet beschikbaar.'}}));
      c = PlaybackController(const PlayRequest(titleId: 5), engine = FakeEngine());
      await c.start();
      expect(c.error, 'Tijdelijk niet beschikbaar.');
      // The disk is back.
      server.on('GET /api/titles/5', (_) => movie(5, 'Film', extra: {'versions': [version(1)]}));
      server.on('POST /api/play', (_) => {'fileId': 1, 'mode': 'direct', 'url': '/f', 'duration': 1200});
      c.play();
      await wait(tester, 1);
      expect(c.phase, PlayPhase.ready);
    });
  });
}
