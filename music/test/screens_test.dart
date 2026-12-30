import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_music/data/models.dart';
import 'package:kinoko_music/player/handler.dart';
import 'package:kinoko_core/widgets.dart';
import 'package:kinoko_music/screens/collection.dart';
import 'package:kinoko_music/screens/downloads.dart';
import 'package:kinoko_music/screens/lyrics.dart';
import 'package:kinoko_music/screens/player.dart';
import 'package:kinoko_music/screens/settings.dart';
import 'package:kinoko_music/screens/shell.dart';
import 'package:kinoko_music/widgets/common.dart';

import 'support/fakes.dart';

late FakeServer server;

/// Real letters: the test font is much wider than what a phone shows.
Future<void> loadFonts() async {
  final root = Platform.environment['FLUTTER_ROOT'];
  final dir = Directory('$root/bin/cache/artifacts/material_fonts');
  if (root == null || !dir.existsSync()) return;
  final l = FontLoader('Roboto');
  for (final f in ['Regular', 'Medium', 'Bold', 'Black']) {
    l.addFont(File('${dir.path}/Roboto-$f.ttf').readAsBytes().then((b) => ByteData.view(b.buffer)));
  }
  await l.load();
  // The apps' own letter, by the name the theme uses.
  await (FontLoader('packages/kinoko_core/Archivo')..addFont(File('../packages/kinoko_core/fonts/archivo.ttf').readAsBytes().then((b) => ByteData.view(b.buffer)))).load();
}

void answers() {
  final album = {'id': 1, 'title': 'Een album met een behoorlijk lange titel', 'artist': 'Artiest', 'year': 2000};
  server.answers.addAll({
    '/api/music/home': (_) => {
          'rows': [
            {'id': 'recent-played', 'title': 'Recent gespeeld', 'kind': 'tracks', 'items': [for (var i = 1; i < 6; i++) trackJson(i, liked: i == 1)]},
            {'id': 'new', 'title': 'Recent toegevoegd', 'kind': 'albums', 'items': [album, {...album, 'id': 2}]},
          ],
          'liked': 1,
        },
    '/api/music/albums/1': (_) => {...album, 'duration': 900, 'items': [for (var i = 1; i < 400; i++) trackJson(i, liked: i == 1)]},
    '/api/music/artists/1': (_) => {'id': 1, 'name': 'Artiest', 'albums': [album], 'topTracks': [trackJson(1)]},
    '/api/music/albums': (_) => {'total': 3, 'items': [album, {...album, 'id': 2}, {...album, 'id': 3}]},
    '/api/music/artists': (_) => {'total': 1, 'items': [{'id': 1, 'name': 'Artiest'}]},
    '/api/music/playlists': (_) => {'items': [{'id': 1, 'name': 'Mijn lijst', 'count': 2, 'covers': [], 'mine': true, 'canEdit': true}]},
    '/api/music/playlists/1': (_) => {'id': 1, 'name': 'Mijn lijst', 'count': 2, 'covers': [], 'mine': true, 'canEdit': true, 'items': [{...trackJson(1), 'itemId': 11}, {...trackJson(2), 'itemId': 12}]},
    '/api/music/scrobble': (_) => {'listenbrainz': false, 'lastfm': false, 'lastfmAvailable': true},
    '/api/music/tracks/1/lyrics': (_) => {'lines': [{'t': 0, 'text': 'eerste nummer'}]},
    '/api/music/tracks/2/lyrics': (_) => {'lines': [{'t': 0, 'text': 'tweede nummer'}]},
  });
}

void screen(String name, Future<void> Function(WidgetTester t) body, {Size size = const Size(400, 800), double text = 1}) => testWidgets(name, (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = size;
      addTearDown(t.view.reset);
      t.platformDispatcher.textScaleFactorTestValue = text;
      addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
      FakeAudio.install();
      server = FakeServer();
      answers();
      await http.runWithClient(() async {
        await signIn(prefs: {'music_autoplay': false});
        Likes.instance.clear();
        audio = KinokoAudioHandler();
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
  }

  Future<void> show(Widget w) async {
    await pumpWidget(MaterialApp(theme: K.theme(tv: false), home: w));
    await go();
  }

  int get bar => widget<KNavBar>(find.byType(KNavBar)).index;
  int? get page => widget<IndexedStack>(find.byType(IndexedStack).first).index;
}

void main() {
  setUpAll(loadFonts);

  screen('the menu of a song closes itself and not the page below it (M1)', (t) async {
    await t.show(const Shell());
    await t.tap(find.text('Nummers'));
    await t.go();
    await t.longPress(find.text('Nummer 2').first);
    await t.go();
    await t.tap(find.text('Aan playlist toevoegen'));
    await t.go();
    expect(find.text('Speel hierna'), findsNothing);
    expect(find.byType(MixScreen), findsOneWidget);
    await t.tap(find.text('Mijn lijst').last);
    await t.go();
    expect(server.bodiesOf('POST /api/music/playlists/1/items').single['trackIds'], [2]);
    expect(find.text('Toegevoegd aan Mijn lijst'), findsWidgets);
  });

  screen('to the album from the menu, on an album page and from the big player', (t) async {
    await t.show(const Shell());
    await t.tap(find.text('Nummers'));
    await t.go();
    await t.longPress(find.text('Nummer 2').first);
    await t.go();
    await t.tap(find.text('Naar artiest'));
    await t.go();
    expect(find.byType(ArtistScreen), findsOneWidget);
    unawaited(audio.playTracks(tracksOf([trackJson(1)])));
    await t.go();
    openPlayer(t.element(find.byType(MiniPlayer)));
    await t.go();
    await t.tap(find.descendant(of: find.byType(PlayerScreen), matching: find.byTooltip('Meer')));
    await t.go();
    await t.tap(find.text('Naar album'));
    await t.go();
    expect([find.byType(PlayerScreen).evaluate().length, find.byType(AlbumScreen).evaluate().length, find.byType(MiniPlayer).evaluate().length], [0, 1, 1]);
  });

  screen('back: page, then Home, then out of the app (M2, M3)', (t) async {
    final system = <String>[];
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (c) async {
      system.add(c.method);
      return null;
    });
    await t.show(const Shell());
    await t.tap(find.text('Bibliotheek'));
    await t.go();
    expect([t.bar, t.page], [2, 2]);
    await t.tap(find.text('Mijn lijst').last);
    await t.go();
    expect(find.byType(PlaylistScreen), findsOneWidget);
    await t.binding.handlePopRoute();
    await t.go();
    expect([find.byType(PlaylistScreen).evaluate().length, t.bar], [0, 2]);
    await t.binding.handlePopRoute();
    await t.go();
    expect([t.bar, t.page], [0, 0]);
    expect(system, isNot(contains('SystemNavigator.pop')));
    await t.binding.handlePopRoute();
    await t.go();
    expect(system, contains('SystemNavigator.pop'));
  });

  screen('only visible rows of a long album are built, and pulling to refresh works (A3)', (t) async {
    await t.show(const AlbumScreen(1));
    expect(find.byType(TrackTile).evaluate().length, lessThan(40));
    await t.show(const Shell());
    final before = server.count('GET /api/music/home');
    await t.fling(find.text('Recent gespeeld'), const Offset(0, 400), 1000);
    await t.go(const Duration(seconds: 1));
    expect(server.count('GET /api/music/home'), before + 1);
  });

  screen('retry after an error (A3)', (t) async {
    server.online = false;
    await t.show(const AlbumScreen(1));
    server.online = true;
    await t.tap(find.text('Opnieuw proberen'));
    await t.go();
    expect(find.text('Nummer 1'), findsOneWidget);
  });

  screen('Home loads by itself when the connection is back', (t) async {
    server.online = false;
    await t.show(const Shell());
    expect(find.text('Recent gespeeld'), findsNothing);
    server.online = true;
    Net.changed.value++;
    await t.go();
    expect(find.text('Recent gespeeld'), findsOneWidget);
  });

  screen('deleting a playlist asks first', (t) async {
    await t.show(const PlaylistScreen(1));
    await t.tap(find.byTooltip('Meer').first);
    await t.go();
    await t.tap(find.text('Verwijderen'));
    await t.go();
    expect(server.count('DELETE'), 0);
    await t.tap(find.text('Annuleren'));
    await t.go();
    expect([server.count('DELETE'), find.byType(PlaylistScreen).evaluate().length], [0, 1]);
  });

  screen('the lyrics move on to the next song', (t) async {
    unawaited(audio.playTracks(tracksOf([trackJson(1), trackJson(2)])));
    await t.go();
    await t.show(const LyricsScreen());
    expect(find.text('eerste nummer'), findsOneWidget);
    unawaited(audio.skipToNext());
    await t.go();
    expect([find.text('eerste nummer').evaluate().length, find.text('tweede nummer').evaluate().length], [0, 1]);
  });

  screen('the message about the connection is visible', (t) async {
    unawaited(audio.playTracks(tracksOf([trackJson(1)])));
    await t.show(const Shell());
    audio.problem.value = 'Geen verbinding. Kinoko probeert het opnieuw…';
    await t.go();
    expect(find.textContaining('Geen verbinding'), findsOneWidget);
    openPlayer(t.element(find.byType(MiniPlayer)));
    await t.go();
    expect(find.descendant(of: find.byType(PlayerScreen), matching: find.textContaining('Geen verbinding')), findsOneWidget);
  });

  // M5: nothing falls off the screen, on small phones, sideways and with large text.
  const pages = <String, Widget>{'album': AlbumScreen(1), 'artiest': ArtistScreen(1), 'playlist': PlaylistScreen(1), 'speler': PlayerScreen(), 'shell': Shell(), 'instellingen': SettingsScreen(), 'downloads': DownloadsScreen()};
  for (final size in const [Size(320, 640), Size(360, 740), Size(412, 900), Size(740, 360), Size(1000, 700)]) {
    for (final text in const [1.0, 1.3, 2.0]) {
      screen('fits: ${size.width.round()}x${size.height.round()}, text ×$text', size: size, text: text, (t) async {
        final wrong = <String>[];
        final old = FlutterError.onError;
        var where = '';
        FlutterError.onError = (d) => wrong.add('$where: ${d.exceptionAsString().split('\n').first}');
        try {
          unawaited(audio.playTracks([Track.fromJson({...trackJson(1), 'title': 'Een nummer met een tamelijk lange naam', 'album': 'En een lange albumnaam'})]));
          await t.go();
          for (final p in pages.entries) {
            where = p.key;
            await t.show(p.value);
          }
          where = 'bibliotheek';
          await t.show(const Shell());
          await t.tap(find.text('Bibliotheek'));
          await t.go();
          await t.tap(find.text('Albums'));
          await t.go();
          where = 'wachtrij';
          showQueue(t.element(find.byType(MiniPlayer)));
          await t.go();
        } finally {
          FlutterError.onError = old;
        }
        expect(wrong, isEmpty);
      });
    }
  }

}
