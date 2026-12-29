import 'dart:async';

import 'package:audio_service/audio_service.dart';
import 'package:audio_session/audio_session.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:kinoko_core/api.dart';
import 'package:kinoko_music/data/account.dart';
import 'package:kinoko_music/data/models.dart';
import 'package:kinoko_music/data/plays.dart';
import 'package:kinoko_music/player/handler.dart';

import 'support/fakes.dart';

late FakeAudio sound;
late FakeServer server;

List<Track> songs(int n, [int from = 1]) => tracksOf([for (var i = from; i < from + n; i++) trackJson(i)]);

/// Runs a test in fake time, with a signed-in player. pump(d) lets time pass.
void player(String name, Future<void> Function(WidgetTester t) body, {Map<String, Object> prefs = const {}}) => testWidgets(name, (t) async {
      sound = FakeAudio.install();
      server = FakeServer();
      await http.runWithClient(() async {
        await signIn(prefs: {'music_autoplay': false, ...prefs});
        audio = KinokoAudioHandler();
        await t.go();
        await body(t);
        audio.disposePlayer();
        await t.go(const Duration(seconds: 40));
      }, () => server.client);
    });

extension on WidgetTester {
  /// Starts something and lets it finish.
  Future<void> run(Future<void> Function() f) async {
    Object? error;
    var ready = false;
    unawaited(f().catchError((Object e) {
      error = e;
    }).whenComplete(() => ready = true));
    await go();
    // On a busy machine it may take longer.
    for (var i = 0; !ready && i < 40; i++) {
      await _rest();
    }
    await _rest(5);
    if (error != null) throw error!;
  }

  Future<void> go([Duration d = Duration.zero]) async {
    await _rest();
    if (d > Duration.zero) {
      final step = Duration(milliseconds: d.inMilliseconds > 10000 ? 1000 : 250);
      for (var x = Duration.zero; x < d; x += step) {
        await pump(step);
        await _rest(3);
      }
      await _rest();
    }
  }

  /// Cancelling a stream finishes outside the fake clock, so real time gets a turn too.
  Future<void> _rest([int rounds = 25]) async {
    for (var i = 0; i < rounds; i++) {
      await runAsync(() => Future<void>.delayed(Duration.zero));
      await pump(const Duration(milliseconds: 1));
    }
  }
}

int? get now => audio.current?.id;
String? get heard => sound.main.url;

/// What the app says plays is what the player has under the needle.
void inStep() {
  expect(sound.main.urls.length, audio.tracks.length);
  expect(heard, contains('/stream/$now-'));
  expect(audio.mediaItem.value?.id, '$now');
}

void main() {
  player('plays the queue and follows the player to the next song', (t) async {
    await t.run(() => audio.playTracks(songs(3), index: 1));
    expect([now, sound.main.playing, audio.playbackState.value.playing], [2, true, true]);
    inStep();
    sound.main.finish();
    await t.go();
    expect(now, 3);
    inStep();
  });

  player('buffer reports do not count as a new song (m21)', (t) async {
    await t.run(() => audio.playTracks(songs(3)));
    final items = <String?>[];
    final sub = audio.mediaItem.listen((m) => items.add(m?.id));
    await t.go(const Duration(seconds: 3));
    server.requests.clear();
    for (var i = 0; i < 10; i++) {
      sound.main.report();
      sound.main.moveTo(Duration(seconds: i));
      await t.go();
    }
    await t.go(const Duration(seconds: 3));
    expect(items, ['1']);
    expect(server.count('PUT /api/music/queue'), 0);
    unawaited(sub.cancel());
  });

  player('radio is asked for once at the last song', prefs: {'music_autoplay': true}, (t) async {
    server.answers['/api/music/radio'] = (_) => {'items': []};
    await t.run(() => audio.playTracks(songs(1)));
    for (var i = 0; i < 5; i++) {
      sound.main.moveTo(Duration(seconds: i));
      await t.go();
    }
    expect(server.count('GET /api/music/radio'), 1);
    server.answers['/api/music/radio'] = (_) => {'items': [trackJson(50)]};
    sound.main.finish();
    await t.go();
    expect([now, sound.main.playing], [50, true]);
    inStep();
  });

  player('"speel hierna", dragging and removing keep list and player equal, shuffled or not', (t) async {
    await t.run(() => audio.playTracks(songs(6), index: 2));
    await t.run(() => audio.setShuffleMode(AudioServiceShuffleMode.all));
    expect([now, audio.currentIndex, sound.main.loads.length], [3, 0, 1]); // the music did not stop for it
    inStep();
    await t.run(() => audio.playNext(songs(1, 77).first));
    expect(audio.tracks[1].id, 77);
    await t.run(() => audio.moveQueueItem(4, 0));
    await t.run(() => audio.removeQueueItemAt(3));
    expect(now, 3);
    inStep();
    for (var i = 0; i < audio.tracks.length; i++) {
      expect(sound.main.urls[i], contains('/stream/${audio.tracks[i].id}-'));
    }
    await t.run(audio.skipToNext);
    expect(now, 77);
    await t.run(() => audio.setShuffleMode(AudioServiceShuffleMode.none));
    expect(now, 77);
    inStep();
  });

  player('next works with "herhaal één", and repeat all goes round', (t) async {
    await t.run(() => audio.playTracks(songs(2)));
    await t.run(() => audio.setRepeatMode(AudioServiceRepeatMode.one));
    await t.run(audio.skipToNext);
    expect(now, 2);
    await t.run(() => audio.setRepeatMode(AudioServiceRepeatMode.all));
    await t.run(audio.skipToNext);
    expect(now, 1);
  });

  player('the last tap wins, whichever answer comes first', (t) async {
    final hold = server.holds['/api/music/play'] = Completer<void>();
    unawaited(audio.playTracks(songs(3)));
    await t.go();
    server.holds.clear();
    await t.run(() => audio.playTracks(songs(3, 10)));
    hold.complete();
    await t.go();
    expect(now, 10);
    inStep();
  });

  player('a queue that comes back late does not replace what was started (m24)', (t) async {
    server.answers['/api/music/queue'] = (_) => {'items': [trackJson(90)], 'index': 0, 'position': 5};
    final hold = server.holds['/api/music/queue'] = Completer<void>();
    unawaited(audio.restore());
    await t.go();
    await t.run(() => audio.playTracks(songs(2)));
    hold.complete();
    await t.go();
    expect(now, 1);
  });

  player('a song that is not available never starts another one', (t) async {
    server.gone.add(2);
    await expectLater(t.run(() => audio.playTracks(songs(3), index: 1, exact: true)), throwsA(isA<ApiException>()));
    expect(now, isNull);
    // "Afspelen" on the whole list goes on with the next one.
    await t.run(() => audio.playTracks(songs(3), index: 1));
    expect(now, 3);
  });

  player('the same song twice: the one that was tapped', (t) async {
    await t.run(() => audio.playTracks([...songs(2), ...songs(1)], index: 2, exact: true));
    expect(audio.currentIndex, 2);
  });

  player('expired links: fresh ones, same song, same spot (m23)', (t) async {
    await t.run(() => audio.playTracks(songs(3), index: 1));
    sound.main.moveTo(const Duration(seconds: 80));
    await t.go(const Duration(seconds: 1));
    final before = heard;
    sound.main.fail();
    await t.go();
    expect([now, audio.playbackState.value.playing, sound.main.playing], [2, true, true]);
    expect(heard, isNot(before));
    expect(sound.main.loads.last.$2.inSeconds, inInclusiveRange(80, 81));
    expect(audio.problem.value, isNull);
    inStep();
  });

  player('network gone: says so, keeps the service alive and goes on when it is back', (t) async {
    await t.run(() => audio.playTracks(songs(3)));
    final states = <AudioProcessingState>[];
    final sub = audio.playbackState.listen((s) => states.add(s.processingState));
    server.online = false;
    sound.main.fail(const Duration(seconds: 30));
    await t.go(const Duration(seconds: 60));
    expect(audio.problem.value, contains('Geen verbinding'));
    expect(audio.playbackState.value.playing, isTrue);
    expect(states, isNot(contains(AudioProcessingState.idle))); // idle ends the foreground service
    server.online = true;
    Net.changed.value++;
    await t.go();
    expect([audio.problem.value, now, sound.main.playing], [null, 1, true]);
    unawaited(sub.cancel());
  });

  player('server away for good: stops with a message, play tries again', (t) async {
    await t.run(() => audio.playTracks(songs(3)));
    server.online = false;
    sound.main.fail();
    await t.go(const Duration(minutes: 15));
    expect([audio.playbackState.value.processingState, audio.playbackState.value.playing], [AudioProcessingState.error, false]);
    expect(audio.playbackState.value.errorMessage, isNotEmpty);
    server.online = true;
    await t.run(audio.play);
    expect([audio.problem.value, now, sound.main.playing], [null, 1, true]);
  });

  player('pausing while the connection is away stays paused', (t) async {
    await t.run(() => audio.playTracks(songs(3)));
    server.online = false;
    sound.main.fail();
    await t.go(const Duration(seconds: 5));
    await t.run(audio.pause);
    server.online = true;
    await t.go(const Duration(seconds: 40));
    expect([audio.playbackState.value.playing, audio.problem.value, now], [false, null, 1]);
  });

  player('another song chosen while waiting for the network', (t) async {
    await t.run(() => audio.playTracks(songs(3)));
    server.online = false;
    sound.main.fail();
    await t.go(const Duration(seconds: 5));
    server.online = true;
    await t.run(() => audio.skipToQueueItem(2));
    await t.go(const Duration(seconds: 40));
    expect([now, sound.main.playing, audio.problem.value], [3, true, null]);
    inStep();
  });

  player('a broken file is skipped; a queue full of them stops', (t) async {
    sound.broken = (u) => u.contains('/stream/2-');
    await t.run(() => audio.playTracks(songs(3), index: 1));
    await t.go(const Duration(seconds: 2));
    expect([now, sound.main.playing], [3, true]);
    sound.broken = (_) => true;
    await t.run(() => audio.playTracks(songs(9)));
    await t.go(const Duration(seconds: 2));
    expect(audio.problem.value, contains('kan niet worden afgespeeld'));
    expect(audio.playbackState.value.playing, isFalse);
  });

  player('another account: silence, empty queue, nothing sent under the wrong name (m25, D5)', (t) async {
    await t.run(() => audio.playTracks(songs(3)));
    await t.go(const Duration(seconds: 8));
    server.requests.clear();
    server.bodies.clear();
    await signIn(user: 2, server: 'http://b.test:8096');
    Account.instance.onLeave = audio.forget;
    await t.run(audio.forget);
    expect([audio.tracks, now, audio.mediaItem.value, audio.playbackState.value.playing], [isEmpty, null, null, false]);
    await t.go(const Duration(seconds: 10));
    expect(server.count('PUT /api/music/queue'), 0);
    expect(server.count('POST /api/music/plays'), 0);
  });

  player('listening without a connection is sent later, with the moment it was heard', (t) async {
    await t.run(() => audio.playTracks(songs(3)));
    server.online = false;
    PlayLog.instance.now = () => DateTime.fromMillisecondsSinceEpoch(1000000 * 1000);
    await t.go(const Duration(seconds: 8));
    await t.run(audio.pause);
    PlayLog.instance.now = () => DateTime.fromMillisecondsSinceEpoch(1000050 * 1000);
    await t.run(audio.skipToNext);
    expect(PlayLog.instance.waiting.single, allOf(containsPair('trackId', 1), containsPair('at', 1000000))); // not when the next one came
    server.online = true;
    PlayLog.instance.now = () => DateTime.fromMillisecondsSinceEpoch(1000100 * 1000);
    Net.changed.value++;
    await t.go();
    expect(server.bodiesOf('POST /api/music/plays').last, containsPair('at', 1000000));
    expect(PlayLog.instance.waiting, isEmpty);
    PlayLog.instance.now = DateTime.now;
  });

  player('a link that arrives after the account changed is not played', (t) async {
    final hold = server.holds['/api/music/play'] = Completer<void>();
    unawaited(audio.playTracks(songs(3)));
    await t.go();
    await t.run(audio.forget);
    hold.complete();
    await t.go();
    expect(audio.tracks, isEmpty);
  });

  player('a session that ran out: the same person gets the queue back where it was', (t) async {
    await t.run(() => audio.playTracks(songs(3), index: 1));
    sound.main.moveTo(const Duration(seconds: 50));
    await t.go(const Duration(seconds: 1));
    await t.run(audio.forget);
    await t.run(audio.restore);
    expect([now, audio.playbackState.value.playing], [2, false]);
    expect(audio.position.inSeconds, inInclusiveRange(50, 52));
    // On purpose is on purpose.
    await t.run(audio.clear);
    await t.run(audio.restore);
    expect(audio.tracks, isEmpty);
  });

  player('a call pauses and resumes; another music app does not resume; a voice only ducks', (t) async {
    await t.run(() => audio.playTracks([Track.fromJson({...trackJson(1), 'gain': {'track': -6.0}})]));
    final level = sound.main.volume;
    expect(level, closeTo(0.501, 0.01));
    await t.run(() => audio.onInterruption(true, AudioInterruptionType.duck));
    expect(sound.main.volume, lessThan(level));
    await t.run(() => audio.onInterruption(false, AudioInterruptionType.duck));
    expect(sound.main.volume, closeTo(level, 0.001)); // just_audio would have doubled it
    await t.run(() => audio.onInterruption(true, AudioInterruptionType.pause));
    expect(sound.main.playing, isFalse);
    await t.run(() => audio.onInterruption(false, AudioInterruptionType.pause));
    expect(sound.main.playing, isTrue);
    await t.run(() => audio.onInterruption(true, AudioInterruptionType.unknown));
    await t.run(() => audio.onInterruption(false, AudioInterruptionType.pause));
    expect(sound.main.playing, isFalse);
    // Paused by hand during a call: stays paused.
    await t.run(audio.play);
    await t.run(() => audio.onInterruption(true, AudioInterruptionType.pause));
    await t.run(audio.pause);
    await t.run(() => audio.onInterruption(false, AudioInterruptionType.pause));
    expect(sound.main.playing, isFalse);
  });

  FakePlayer? fader() => sound.players.where((p) => p.alive && p.fader).lastOrNull;

  player('crossfade starts near the end and survives buffer reports', prefs: {'music_crossfade': 6}, (t) async {
    await t.run(() => audio.playTracks([songs(1).first, Track.fromJson(trackJson(9, album: 2))]));
    expect(fader(), isNull);
    sound.main.moveTo(const Duration(seconds: 195));
    await t.go(const Duration(seconds: 1));
    expect(fader()?.playing, isTrue);
    for (var i = 0; i < 5; i++) {
      sound.main.report();
      await t.go();
    }
    expect(fader()?.playing, isTrue);
    sound.main.finish();
    await t.go(const Duration(seconds: 1));
    expect(now, 9);
    expect([fader(), sound.main.volume], [isNull, 1.0]);
  });

  player('songs that follow each other on one album stay gapless', prefs: {'music_crossfade': 6}, (t) async {
    await t.run(() => audio.playTracks([Track.fromJson({...trackJson(1), 'trackNo': 1}), Track.fromJson({...trackJson(2), 'trackNo': 2})]));
    sound.main.moveTo(const Duration(seconds: 195));
    await t.go(const Duration(seconds: 1));
    expect(fader(), isNull);
  });

  player('from wifi to mobile: the songs still to come get the other quality', (t) async {
    await t.run(() => audio.playTracks(songs(3)));
    final playing = heard, next = sound.main.urls[1];
    Net.onWifi = false;
    Net.changed.value++;
    await t.go(const Duration(seconds: 6));
    expect(server.bodiesOf('POST /api/music/play').last['quality'], '160');
    expect([heard, sound.main.loads.length], [playing, 1]); // what plays is left alone
    expect(sound.main.urls[1], isNot(next));
    inStep();
    Net.onWifi = true;
  });

  player('more than 2000 songs: the server gets the part around the current one', (t) async {
    await t.run(() => audio.playTracks(songs(2500), index: 2400));
    await t.go(const Duration(seconds: 3));
    final b = server.bodiesOf('PUT /api/music/queue').last;
    final ids = b['trackIds'] as List;
    expect([ids.length, ids[b['index'] as int]], [2000, 2401]);
  });

  player('the car: at most four tabs, big libraries by letter, errors are told', (t) async {
    server.answers['/api/music/albums'] = (u) {
      final from = int.parse(u.queryParameters['offset'] ?? '0');
      return {'total': 450, 'items': [for (var i = from; i < 450 && i < from + 200; i++) {'id': i, 'title': 'Album $i', 'artist': '${String.fromCharCode(65 + i % 5)}rtiest', 'cover': '/api/music/cover/album/$i?v=1'}]};
    };
    late List<MediaItem> roots, letters, a;
    await t.run(() async => roots = await audio.getChildren(AudioService.browsableRootId));
    expect(roots.length, lessThanOrEqualTo(4));
    await t.run(() async => letters = await audio.getChildren('albums'));
    expect([for (final l in letters) l.title], ['A', 'B', 'C', 'D', 'E']);
    await t.run(() async => a = await audio.getChildren(letters.first.id));
    expect(a.length, 90);
    expect(a.first.artUri.toString(), 'content://nl.kinoko.music.covers/api/music/cover/album/0?v=1');

    server.answers['/api/music/albums/7'] = (_) => {'items': [for (var i = 1; i < 4; i++) trackJson(i)]};
    late List<MediaItem> tracks;
    await t.run(() async => tracks = await audio.getChildren('album:7'));
    await t.run(() => audio.playFromMediaId(tracks[1].id));
    expect(now, 2);
    server.online = false;
    await t.run(() => audio.playFromSearch('iets'));
    expect(audio.playbackState.value.processingState, AudioProcessingState.error);
    expect(audio.playbackState.value.errorMessage, contains('Geen verbinding'));
    await t.go(const Duration(seconds: 5));
    expect(audio.playbackState.value.processingState, AudioProcessingState.ready); // the music plays on
  });

  player('play on a headset with an empty queue brings back the last one', (t) async {
    server.answers['/api/music/queue'] = (_) => {'items': [trackJson(90), trackJson(91)], 'index': 1, 'position': 5};
    await t.run(audio.play);
    expect([now, sound.main.playing, sound.main.loads.last.$2.inSeconds], [91, true, 5]);
  });
}
