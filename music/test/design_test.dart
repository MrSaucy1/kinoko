import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';
import 'package:kinoko_music/data/models.dart';
import 'package:kinoko_music/data/source.dart';
import 'package:kinoko_music/player/handler.dart';
import 'package:kinoko_music/screens/collection.dart';
import 'package:kinoko_music/screens/devices.dart';
import 'package:kinoko_music/screens/downloads.dart';
import 'package:kinoko_music/screens/lyrics.dart';
import 'package:kinoko_music/screens/player.dart';
import 'package:kinoko_music/screens/settings.dart';
import 'package:kinoko_music/screens/shell.dart';
import 'package:kinoko_music/widgets/cover.dart';

import 'support/fakes.dart';

late FakeServer server;
late FakeAudio phone;

Future<void> loadFont() async => (FontLoader('packages/kinoko_core/Archivo')..addFont(File('../packages/kinoko_core/fonts/archivo.ttf').readAsBytes().then((b) => ByteData.view(b.buffer)))).load();

final items = [for (var i = 1; i <= 4; i++) {...trackJson(i), 'itemId': 10 + i}];

void screen(String name, Future<void> Function(WidgetTester t) body, {Size size = const Size(390, 844), bool still = false}) => testWidgets(name, (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = size;
      addTearDown(t.view.reset);
      if (still) {
        t.platformDispatcher.accessibilityFeaturesTestValue = const FakeAccessibilityFeatures(disableAnimations: true);
        addTearDown(t.platformDispatcher.clearAccessibilityFeaturesTestValue);
      }
      phone = FakeAudio.install();
      server = FakeServer();
      final album = {'id': 1, 'title': 'Album', 'artist': 'Artiest', 'artistId': 1, 'year': 2000};
      server.answers.addAll({
        '/api/music/home': (_) => {'liked': 1, 'rows': [{'id': 'recent-played', 'title': 'Recent gespeeld', 'kind': 'tracks', 'items': items}, {'id': 'mix:1', 'title': 'Dagmix Folk', 'kind': 'tracks', 'items': items}, {'id': 'new', 'title': 'Recent toegevoegd', 'kind': 'albums', 'items': [album]}]},
        '/api/music/albums': (_) => {'total': 1, 'items': [album]},
        '/api/music/albums/1': (_) => {...album, 'items': [trackJson(1), trackJson(2), {...trackJson(3), 'discNo': 2}, {...trackJson(4), 'discNo': 3}]},
        '/api/music/artists/1': (_) => {'id': 1, 'name': 'Artiest', 'albums': [album], 'topTracks': items, 'bio': 'Iets over deze artiest.'},
        '/api/music/playlists': (_) => {'items': [{'id': 1, 'name': 'Mijn lijst', 'count': 4, 'covers': [], 'mine': true, 'canEdit': true}]},
        '/api/music/playlists/1': (_) => {'id': 1, 'name': 'Mijn lijst', 'count': 4, 'covers': [], 'mine': true, 'canEdit': true, 'items': items},
        '/api/music/likes': (_) => {'total': 1, 'items': [trackJson(1, liked: true)]},
        '/api/music/genres': (_) => {'items': [{'id': 1, 'name': 'Folk', 'tracks': 3}]},
        '/api/music/devices': (_) => {'devices': [{'id': 'y', 'name': 'Tablet', 'state': null}]},
        '/api/cast/devices': (_) => {'devices': [{'id': 'k', 'name': 'Woonkamer', 'kind': 'chromecast'}]},
        '/api/cast/k/play': (_) => {'device': 'Woonkamer', 'title': 'Nummer 1'},
        '/api/music/tracks/1/lyrics': (_) => {'lines': [{'t': 0, 'text': 'een'}, {'t': 100, 'text': 'twee'}]},
        '/api/music/scrobble': (_) => {'listenbrainz': false, 'lastfm': false, 'lastfmAvailable': true},
      });
      await http.runWithClient(() async {
        await signIn(prefs: {'music_autoplay': false});
        Likes.instance.clear();
        KEntrance.forget();
        castingTo.value = null;
        audio = KinokoAudioHandler();
        NowFrom.instance.forget();
        await body(t);
        await t.pumpWidget(const SizedBox());
        audio.disposePlayer();
        await t.go(const Duration(seconds: 40));
      }, () => server.client);
    });

extension on WidgetTester {
  Future<void> go([Duration d = const Duration(milliseconds: 800)]) async {
    for (var i = 0; i < 20; i++) {
      await runAsync(() => Future<void>.delayed(Duration.zero));
      await pump(const Duration(milliseconds: 5));
    }
    await pump(d);
    await pump(const Duration(milliseconds: 400));
    await pump(const Duration(milliseconds: 400));
  }

  Future<void> show(Widget w) async {
    await pumpWidget(MotionScope(child: MaterialApp(theme: K.theme(tv: false), home: w)));
    await go();
  }

  Future<void> play({int index = 0}) async {
    unawaited(NowFrom.instance.play(const PlaySource('album', 1, 'Album'), tracksOf(items), index: index));
    await go();
  }

  Future<void> hit(Finder f) async {
    await tap(f);
    await go();
  }
}

double ratio(Color a, Color b) {
  final x = a.computeLuminance() + .05, y = b.computeLuminance() + .05;
  return x > y ? x / y : y / x;
}

List<int> get queue => [for (final e in audio.entries) e.track.id];

void main() {
  setUpAll(loadFont);

  test('text on the colour of any cover is easy to read', () {
    for (final c in const [Color(0xFFFFFFFF), Color(0xFF000000), Color(0xFFFFFF00), Color(0xFF00FF40), Color(0xFFFF0000), Color(0xFF0000FF), Color(0xFF808080), Color(0xFF1A2415), CoverTint.none]) {
      final low = coverTint(c, KTint.album), high = coverTint(c, KTint.player);
      expect([ratio(K.onImage, low) >= 6, ratio(K.muted, low) >= 4.5, ratio(K.orchid, low) >= 4.5, ratio(Colors.white, high) >= 7, ratio(K.onImage, high) >= 4.5], everyElement(isTrue), reason: '$c');
      // The words that are still to come: large letters, so 3 is enough.
      expect(ratio(Color.alphaBlend(Colors.white.withValues(alpha: .55), low), low), greaterThanOrEqualTo(3), reason: '$c');
    }
  });

  screen('the big player follows a finger from the mini player, and back', (t) async {
    await t.play();
    await t.show(const Shell());
    final g = await t.startGesture(t.getCenter(find.byType(MiniPlayer)) - const Offset(60, 0));
    for (var i = 0; i < 10; i++) {
      await g.moveBy(const Offset(0, -20));
      await t.pump(const Duration(milliseconds: 100));
    }
    // Under way: both are there.
    expect([find.byType(MiniPlayer).evaluate().length, find.byType(PlayerScreen).evaluate().length], [1, 1]);
    await g.up(); // not far enough
    await t.go();
    expect(find.byType(PlayerScreen), findsNothing);
    await t.fling(find.byType(MiniPlayer), const Offset(0, -200), 1500);
    await t.go();
    expect([find.byType(MiniPlayer).evaluate().length, find.byType(PlayerScreen).evaluate().length], [0, 1]);
    await t.flingFrom(const Offset(195, 300), const Offset(0, 250), 1500);
    await t.go();
    expect([find.byType(MiniPlayer).evaluate().length, find.byType(PlayerScreen).evaluate().length], [1, 0]);
  });

  screen('back closes the big player before anything else', (t) async {
    await t.play();
    await t.show(const Shell());
    await t.hit(find.text('Bibliotheek'));
    await t.hit(find.text('Mijn lijst').last);
    await t.hit(find.byType(MiniPlayer));
    expect(find.byType(PlayerScreen), findsOneWidget);
    await t.binding.handlePopRoute();
    await t.go();
    expect([find.byType(PlayerScreen).evaluate().length, find.byType(PlaylistScreen).evaluate().length], [0, 1]);
  });

  screen('swiping goes to the song next to it, also halfway a song', (t) async {
    await t.play(index: 1);
    await t.show(const Shell());
    await t.hit(find.byType(MiniPlayer));
    await t.flingFrom(const Offset(300, 300), const Offset(-200, 0), 1200);
    await t.go();
    expect(audio.current?.id, 3);
    phone.main.moveTo(const Duration(seconds: 60));
    await t.go();
    await t.flingFrom(const Offset(80, 300), const Offset(200, 0), 1200);
    await t.go();
    expect(audio.current?.id, 2);
    // A small nudge changes nothing.
    await t.dragFrom(const Offset(200, 300), const Offset(-60, 0));
    await t.go();
    expect(audio.current?.id, 2);
    await t.binding.handlePopRoute();
    await t.go();
    await t.drag(find.byType(MiniPlayer), const Offset(-90, 0));
    await t.go();
    expect(audio.current?.id, 3);
  });

  screen('taking a song out of the queue can be undone, at the same place', (t) async {
    await t.play();
    await t.show(const Shell());
    showQueue(t.element(find.byType(MiniPlayer)));
    await t.go();
    await t.drag(find.text('Nummer 3').last, const Offset(-380, 0));
    await t.go();
    await t.go();
    expect(queue, [1, 2, 4]);
    await t.hit(find.text('Ongedaan maken'));
    expect(queue, [1, 2, 3, 4]);
  });

  screen('dragging in the queue changes what comes next', (t) async {
    await t.play();
    await t.show(const Shell());
    showQueue(t.element(find.byType(MiniPlayer)));
    await t.go();
    final g = await t.startGesture(t.getCenter(find.byIcon(Icons.drag_handle_rounded).at(3)));
    await t.pump(const Duration(milliseconds: 100));
    for (var i = 0; i < 12; i++) {
      await g.moveBy(const Offset(0, -10));
      await t.pump(const Duration(milliseconds: 50));
    }
    await g.up();
    await t.go();
    expect(queue, [1, 4, 2, 3]);
    expect(audio.current?.id, 1);
  });

  screen('the menu: play next, with a way back', (t) async {
    await t.play();
    await t.show(const PlaylistScreen(1));
    await t.hit(find.byTooltip('Meer').at(3));
    await t.hit(find.text('Speel hierna'));
    expect(queue, [1, 3, 2, 3, 4]);
    await t.hit(find.text('Ongedaan maken'));
    expect(queue, [1, 2, 3, 4]);
    // The whole playlist, behind what plays.
    await t.hit(find.byTooltip('Meer').first);
    await t.hit(find.text('Speel hierna'));
    expect(queue, [1, 1, 2, 3, 4, 2, 3, 4]);
  });

  screen('the menu: to a playlist in the same sheet, with a way back', (t) async {
    await t.show(const AlbumScreen(1));
    await t.hit(find.byTooltip('Meer').at(2));
    await t.hit(find.text('Aan playlist toevoegen'));
    expect(find.text('Speel hierna'), findsNothing);
    server.answers['/api/music/playlists/1'] = (_) => {'items': [...items, {...trackJson(2), 'itemId': 99}]};
    await t.hit(find.text('Mijn lijst'));
    expect(server.bodiesOf('POST /api/music/playlists/1/items').single['trackIds'], [2]);
    await t.hit(find.text('Ongedaan maken'));
    expect(server.count('DELETE /api/music/playlists/1/items/99'), 1); // the new one, not the one that was there
  });

  screen('a song taken out of a playlist goes back to its place', (t) async {
    await t.show(const PlaylistScreen(1));
    await t.hit(find.byTooltip('Meer').at(2));
    await t.hit(find.text('Uit deze playlist halen'));
    expect(server.count('DELETE /api/music/playlists/1/items/12'), 1);
    server.answers['/api/music/playlists/1'] = (_) => {'id': 1, 'name': 'Mijn lijst', 'mine': true, 'canEdit': true, 'items': [items[0], items[2], items[3], {...items[1], 'itemId': 50}]};
    await t.hit(find.text('Ongedaan maken'));
    expect(server.bodiesOf('PUT /api/music/playlists/1/order').single['itemIds'], [11, 50, 13, 14]);
  });

  screen('the song that plays: a tap in its own list pauses, in another list it starts there', (t) async {
    await t.show(const AlbumScreen(1));
    await t.hit(find.text('Nummer 2'));
    expect([audio.current?.id, audio.playbackState.value.playing, NowFrom.instance.label], [2, true, 'Album']);
    await t.hit(find.text('Nummer 2'));
    expect(audio.playbackState.value.playing, false);
    await t.show(const PlaylistScreen(1));
    await t.hit(find.text('Nummer 2'));
    expect([audio.playbackState.value.playing, NowFrom.instance.label], [true, 'Mijn lijst']);
    await t.runAsync(() async {}); // a song that was put in the queue by itself
    unawaited(audio.playNext(Track.fromJson(trackJson(9))));
    await t.go();
    unawaited(audio.skipToNext());
    await t.go();
    expect(NowFrom.instance.label, 'Uit de wachtrij');
  });

  screen('an album shows all its discs', (t) async {
    await t.show(const AlbumScreen(1));
    expect([for (var d = 1; d <= 3; d++) find.text('Schijf $d').evaluate().length], [1, 1, 1]);
  });

  screen('the library remembers what was chosen', (t) async {
    await t.show(const Shell());
    await t.hit(find.text('Bibliotheek'));
    await t.hit(find.text('Albums').last);
    await t.hit(find.text('Recent'));
    await t.hit(find.text('Artiest').last);
    await t.hit(find.byTooltip('Als raster'));
    expect(server.count('GET /api/music/albums'), 3); // everything, albums, by artist
    expect([api.prefs.getString('music_lib_filter'), api.prefs.getString('music_lib_sort'), api.prefs.getBool('music_lib_grid')], ['Albums', 'artist', true]);
  });

  screen('one list of devices; a Chromecast takes the song over', (t) async {
    await t.play();
    await t.show(const Shell());
    showDevices(t.element(find.byType(MiniPlayer)));
    await t.go();
    expect([find.text('Tablet').evaluate().length, find.text('Woonkamer').evaluate().length], [1, 1]);
    await t.hit(find.text('Woonkamer'));
    expect(server.bodiesOf('POST /api/cast/k/play').single['trackId'], 1);
    expect([audio.playbackState.value.playing, castingTo.value?['device']], [false, 'Woonkamer']);
    await t.hit(find.byTooltip('Stoppen'));
    expect([server.bodiesOf('POST /api/cast/k/control').single['cmd'], castingTo.value], ['stop', null]);
  });

  screen('nothing moves while the music is paused', (t) async {
    await t.play();
    unawaited(audio.pause());
    await t.go();
    await t.show(const Shell());
    await t.go(const Duration(seconds: 2));
    expect(SchedulerBinding.instance.transientCallbackCount, 0);
    await t.hit(find.byType(MiniPlayer));
    await t.go(const Duration(seconds: 2));
    expect(SchedulerBinding.instance.transientCallbackCount, 0);
  });

  screen('without animations everything is there at once', still: true, (t) async {
    await t.play();
    await t.show(const Shell());
    await t.tap(find.byType(MiniPlayer));
    await t.pump();
    expect([find.byType(MiniPlayer).evaluate().length, find.byType(PlayerScreen).evaluate().length], [0, 1]);
    await t.flingFrom(const Offset(300, 300), const Offset(-200, 0), 1200);
    await t.go();
    expect(audio.current?.id, 2);
    await t.tap(find.byTooltip('Sluiten'));
    await t.pump();
    expect(find.byType(PlayerScreen), findsNothing);
  });

  const pages = <String, Widget>{'album': AlbumScreen(1), 'artiest': ArtistScreen(1), 'playlist': PlaylistScreen(1), 'gelikt': LikesScreen(), 'speler': PlayerScreen(), 'songtekst': LyricsScreen(), 'home': Shell(), 'instellingen': SettingsScreen(), 'downloads': DownloadsScreen()};
  for (final p in pages.entries) {
    screen('large enough, with a name and readable: ${p.key}', size: const Size(390, 1600), (t) async {
      final handle = t.ensureSemantics();
      await t.play();
      unawaited(audio.pause());
      await t.show(p.value);
      await expectLater(t, meetsGuideline(androidTapTargetGuideline));
      await expectLater(t, meetsGuideline(labeledTapTargetGuideline));
      await expectLater(t, meetsGuideline(textContrastGuideline));
      handle.dispose();
    });
  }
  for (final tab in const ['Zoeken', 'Bibliotheek']) {
    screen('large enough, with a name and readable: $tab', size: const Size(390, 1600), (t) async {
      final handle = t.ensureSemantics();
      await t.show(const Shell());
      await t.hit(find.text(tab));
      await expectLater(t, meetsGuideline(androidTapTargetGuideline));
      await expectLater(t, meetsGuideline(labeledTapTargetGuideline));
      await expectLater(t, meetsGuideline(textContrastGuideline));
      handle.dispose();
    });
  }
}
