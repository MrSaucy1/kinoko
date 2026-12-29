import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko/core/api.dart';
import 'package:kinoko/player/controller.dart';
import 'package:kinoko/player/request.dart';
import 'package:kinoko/player/tracks.dart';
import 'package:kinoko/services/device.dart';
import 'package:kinoko/services/progress.dart';

import 'support/fake_engine.dart';
import 'support/harness.dart';

late FakeEngine engine;
late PlaybackController c;
var clock = DateTime(2027);
var exits = 0, sessions = 0;

Future<void> start(WidgetTester tester, FakeServer server, PlayRequest req, {Json? title, Json play = const {}}) async {
  clock = DateTime(2027);
  exits = sessions = 0;
  Phone.onWifi = () async => true;
  Progress.instance.now = () => clock;
  final t = title ?? movie(5, 'Film', extra: {'versions': [version(1)]});
  server.on('GET /api/titles/${t['id']}', (_) => t);
  server.on('POST /api/play', (call) {
    final original = call.body['quality'] == 'original';
    return {
      'fileId': call.body['fileId'], 'mode': original ? 'direct' : 'hls', 'quality': call.body['quality'], 'duration': 1200, 'subtitles': [], 'markers': {},
      if (original) 'url': '/api/stream/t${++sessions}' else ...{'url': '/api/hls/s${++sessions}/index.m3u8', 'sessionId': 's$sessions'}, ...play, //
    };
  });
  c = PlaybackController(req, engine = FakeEngine(), now: () => clock)..onExit = () => exits++;
  await c.start();
  await tester.pump(const Duration(milliseconds: 100));
}

Future<void> wait(WidgetTester tester, Duration d) async {
  // In steps, so timers that lead to new ones all get their turn.
  for (var left = d; left > Duration.zero; left -= const Duration(seconds: 1)) {
    clock = clock.add(const Duration(seconds: 1));
    await tester.pump(const Duration(seconds: 1));
  }
}

List<Json> reports(FakeServer s) => [for (final r in s.to('POST /api/progress')) r.body];

void player(String name, Future<void> Function(WidgetTester, FakeServer) body) => screenTest(name, (tester, server) async {
      await body(tester, server);
      c.leave();
      await tester.pump(const Duration(seconds: 3));
    });

void main() {
  group('the connection', () {
    player('a dropped stream is not the end: it comes back at the same place', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 7, episodeId: 1, quality: '720'), title: show(7));
      engine.at(600);
      engine.end(); // what mpv says when the segments are gone
      expect(c.phase, PlayPhase.recovering);
      expect(reports(server).any((r) => r['watched'] == true), isFalse);
      await wait(tester, const Duration(seconds: 2));
      expect(c.phase, PlayPhase.ready);
      expect(engine.opened.last, (url: 'http://k.test:8096/api/hls/s2/index.m3u8', start: 600.0, play: true));
      expect(c.episode!['id'], 1);
      expect(exits, 0);
    });

    player('the real end marks it watched and closes', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      engine.at(1195);
      engine.end();
      await tester.pump();
      expect(reports(server).last['watched'], isTrue);
      expect(exits, 1);
    });

    player('waits longer every time, then gives up with a way to try again', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      engine.at(300);
      server.online = false;
      engine.end();
      await wait(tester, const Duration(seconds: 40));
      expect(c.phase, PlayPhase.recovering);
      await wait(tester, const Duration(minutes: 4));
      expect(c.phase, PlayPhase.failed);
      server.online = true;
      c.retry();
      await wait(tester, const Duration(seconds: 1));
      expect(c.phase, PlayPhase.ready);
      expect(engine.opened.last.start, 300);
    });

    player('a picture that stands still while the server is gone recovers too', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      engine.at(300);
      server.online = false;
      await wait(tester, const Duration(seconds: 23));
      expect(c.phase, PlayPhase.recovering);
      server.online = true;
      await wait(tester, const Duration(seconds: 10));
      expect(c.phase, PlayPhase.ready);
    });

    player('a slow conversion is left alone while the server still answers', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5, quality: '720'));
      engine.at(300);
      await wait(tester, const Duration(seconds: 44));
      expect(c.phase, PlayPhase.ready);
      expect(engine.opened.length, 1);
    });

    player('a file that always stops at one spot ends in an error, not in a loop', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      for (var i = 0; i < 3; i++) {
        engine.at(600);
        engine.end();
        await wait(tester, const Duration(seconds: 9));
      }
      expect(c.phase, PlayPhase.failed);
      expect(c.error, contains('beschadigd'));
    });

    player('a file that does not open: a few tries, then an error', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      c.leave();
      c = PlaybackController(const PlayRequest(titleId: 5), engine = FakeEngine()..nextDuration = null, now: () => clock);
      await c.start();
      for (var i = 0; i < 3; i++) {
        engine.fail('Failed to open');
        await wait(tester, const Duration(seconds: 5));
      }
      expect(c.phase, PlayPhase.failed);
      expect(c.error, contains('Afspelen lukt niet'));
    });

    player('after a long pause the expired conversion is asked for again', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5, quality: '720'));
      engine.at(400);
      c.pause();
      clock = clock.add(const Duration(minutes: 20));
      c.play();
      await tester.pump(const Duration(milliseconds: 100));
      expect(engine.opened.length, 2);
      expect(engine.opened.last.start, 400);
      c.pause();
      clock = clock.add(const Duration(minutes: 2));
      c.play();
      await tester.pump(const Duration(milliseconds: 100));
      expect(engine.opened.length, 2); // a short one just goes on
    });

    player('closing while the server is still preparing cleans the conversion up', (tester, server) async {
      server.on('GET /api/titles/5', (_) => movie(5, 'Film', extra: {'versions': [version(1)]}));
      server.on('POST /api/play', (_) => {'fileId': 1, 'mode': 'hls', 'quality': '720', 'url': '/x', 'sessionId': 'late', 'duration': 1200});
      Phone.onWifi = () async => true;
      c = PlaybackController(const PlayRequest(titleId: 5, quality: '720'), engine = FakeEngine());
      final started = c.start();
      c.leave();
      await started;
      await tester.pump(const Duration(milliseconds: 10));
      expect(engine.opened, isEmpty);
      if (server.to('POST /api/play').isNotEmpty) expect(server.to('DELETE /api/hls/late'), hasLength(1));
    });
  });

  group('episodes', () {
    player('the position of one episode is never reported for the next', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 7, episodeId: 1), title: show(7));
      engine.at(1195);
      engine.nextDuration = null; // the next one hangs
      c.goNext(auto: true);
      await tester.pump(const Duration(milliseconds: 100));
      engine.at(1196); // a last word about the old file
      await wait(tester, const Duration(seconds: 25));
      c.leave();
      await tester.pump();
      expect(c.episode!['id'], 2);
      expect(reports(server).where((r) => r['episodeId'] == 2), isEmpty);
      expect(reports(server).last, containsPair('episodeId', 1));
    });

    player('skipping ahead by hand does not count as watched', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 7, episodeId: 1), title: show(7));
      engine.at(60);
      c.goNext();
      await tester.pump(const Duration(milliseconds: 100));
      expect(reports(server).single, allOf(containsPair('position', 60), isNot(contains('watched'))));
    });

    player('the chosen audio language and quality go along', (tester, server) async {
      final audio = [{'index': 0, 'lang': 'en', 'codec': 'aac'}, {'index': 1, 'lang': 'ja', 'codec': 'aac'}];
      await start(tester, server, const PlayRequest(titleId: 7, episodeId: 1), title: show(7, audio: audio));
      engine.nextAudio = const [MediaTrack('1', language: 'eng'), MediaTrack('2', language: 'jpn')];
      engine.loadedNow(1200);
      c.setAudioTrack(engine.audioTracks[1]);
      c.goNext();
      await tester.pump(const Duration(milliseconds: 100));
      expect(engine.audioId, '2');
      // To a converted stream: the server gets the same track.
      c.setQuality('480');
      await tester.pump(const Duration(milliseconds: 100));
      expect(server.to('POST /api/play').last.body, allOf(containsPair('quality', '480'), containsPair('audio', 1)));
      c.goNext();
      await tester.pump(const Duration(milliseconds: 100));
      expect(server.to('POST /api/play').last.body, allOf(containsPair('fileId', 103), containsPair('quality', '480'), containsPair('audio', 1)));
    });

    player('the card counts down, stands still on pause and starts the next', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 7, episodeId: 1), title: show(7), play: {'markers': {'credits': {'start': 1100, 'end': 1200}}});
      engine.at(1101);
      expect(c.upNext, isTrue);
      c.pause();
      await tester.pump(const Duration(seconds: 10));
      expect(c.episode!['id'], 1);
      c.play();
      await tester.pump(const Duration(seconds: 9));
      await tester.pump(const Duration(milliseconds: 100));
      expect(c.episode!['id'], 2);
      expect(reports(server).any((r) => r['episodeId'] == 1 && r['watched'] == true), isTrue);
      // Dismissed: stays away, until the viewer goes back.
      engine.at(1101);
      c.dismissUpNext();
      engine.at(1102);
      expect(c.upNext, isFalse);
      engine.at(900);
      engine.at(1101);
      expect(c.upNext, isTrue);
    });
  });

  group('quality and subtitles', () {
    player('changing quality on pause stays paused, at the same place', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      engine.at(250);
      c.pause();
      await c.setQuality('720');
      await tester.pump(const Duration(milliseconds: 100));
      expect(engine.opened.last.play, isFalse);
      expect(engine.opened.last.start, 250);
      expect(c.wantsToPlay, isFalse);
    });

    player('a refused quality leaves what plays alone', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      engine.at(250);
      server.on('POST /api/play', (_) => FakeError(500, 'Omzetten lukt niet'));
      await c.setQuality('720');
      expect(c.quality, 'original');
      expect(c.phase, PlayPhase.ready);
      expect(c.toast, 'Omzetten lukt niet');
      engine.at(251);
      expect(c.seconds, 251);
    });

    player('mobile data starts in its own quality', (tester, server) async {
      await QualityPrefs.setMobile('720');
      server.on('GET /api/titles/5', (_) => movie(5, 'Film', extra: {'versions': [version(1)]}));
      server.on('POST /api/play', (call) => {'fileId': 1, 'mode': 'hls', 'quality': call.body['quality'], 'url': '/x', 'duration': 1200});
      Phone.onWifi = () async => false;
      c = PlaybackController(const PlayRequest(titleId: 5), engine = FakeEngine());
      await c.start();
      expect(server.to('POST /api/play').single.body['quality'], '720');
      Phone.onWifi = () async => true;
    });

    player('server subtitles wait for the file', (tester, server) async {
      await api.prefs.setString('sub_lang', 'nl');
      await start(tester, server, const PlayRequest(titleId: 5), play: {'subtitles': [{'id': 1, 'lang': 'nl', 'label': 'Nederlands', 'url': '/s.vtt'}]});
      expect(engine.serverSub, 'Nederlands');
      expect(c.serverSubLabel, 'Nederlands');
    });

    player('with a limit the original is not offered', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5, quality: '720'), play: {'limited': true});
      expect(c.qualities, isNot(contains('original')));
    });
  });

  group('seeking', () {
    player('quick presses add up to one jump', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      engine.at(100);
      for (var i = 0; i < 3; i++) {
        c.jump(10);
      }
      expect(c.seconds, 130);
      expect(engine.seeks, isEmpty);
      await tester.pump(const Duration(milliseconds: 500));
      expect(engine.seeks, [130]);
      engine.at(100.3); // still from before the jump
      expect(c.seconds, 130);
      c.jump(10);
      expect(c.seconds, 140);
      await tester.pump(const Duration(milliseconds: 500));
      engine.at(140);
      expect(c.seekTarget.value, isNull);
    });

    player('a jump during a lost connection is not forgotten', (tester, server) async {
      await start(tester, server, const PlayRequest(titleId: 5));
      engine.at(100);
      engine.end();
      c.seekTo(500);
      await wait(tester, const Duration(seconds: 2));
      expect(engine.opened.last.start, 500);
    });
  });

  group('live tv', () {
    player('goes through the server when the channel gives no picture', (tester, server) async {
      server.on('POST /api/iptv/3/live', (_) => {'url': '/relay.m3u8'});
      c = PlaybackController(const PlayRequest(channel: {'id': 3, 'name': 'Zender', 'url': 'http://tv.test/3'}), engine = FakeEngine()..nextDuration = null, now: () => clock);
      await c.start();
      await wait(tester, const Duration(seconds: 11));
      expect(engine.opened.last.url, 'http://k.test:8096/relay.m3u8');
      engine.at(1);
      expect(c.phase, PlayPhase.ready);
      engine.end();
      expect(c.phase, PlayPhase.recovering); // a channel never "ends"
      c.leave();
    });
  });

  player('watching again keeps the place, and a pause says so to the server', (tester, server) async {
    await start(tester, server, const PlayRequest(titleId: 5), title: movie(5, 'Film', extra: {'versions': [version(1)], 'progress': {'position': 500, 'duration': 1200, 'watched': true}}));
    expect(engine.opened.single.start, 500);
    engine.at(510);
    c.pause();
    await tester.pump();
    expect(reports(server).last, containsPair('paused', true));
  });
}
