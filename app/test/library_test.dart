import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko/core/api.dart';
import 'package:kinoko/core/theme.dart';
import 'package:kinoko/player/media_kit_engine.dart';
import 'package:kinoko/player/tracks.dart';
import 'package:kinoko/screens/browse.dart';
import 'package:kinoko/screens/detail.dart';
import 'package:kinoko/screens/home.dart';
import 'package:kinoko/screens/library.dart';
import 'package:kinoko/screens/player.dart';
import 'package:kinoko/screens/profile.dart';
import 'package:kinoko/services/device.dart';
import 'package:kinoko/services/player_prefs.dart';
import 'package:kinoko/services/seasons.dart';
import 'package:kinoko/widgets/cards.dart';
import 'package:kinoko/widgets/common.dart';

import 'support/fake_engine.dart';
import 'support/harness.dart';

Json ep(int season, int n) => {'id': season * 100 + n, 'season': season, 'episode': n, 'name': 'Afl $season-$n', 'overview': '', 'duration': 1200, 'versions': [version(season * 100 + n)]};

/// Specials and three seasons, of which only the asked one is filled in.
Json series(FakeCall q, {Json extra = const {}}) {
  final want = int.tryParse(q.query['season'] ?? '') ?? 2;
  return {
    ...show(7), 'nextUp': {'episodeId': 201, 'season': 2, 'episode': 1}, 'season': want,
    'seasons': [for (final s in [0, 1, 2]) {'season': s, 'count': 2, 'episodes': [if (s == want) for (final n in [1, 2]) ep(s, n)]}], ...extra, //
  };
}

Json away(int id, String title) => movie(id, title, extra: {
      'versions': [], 'cast': [], 'similar': [], 'extras': [], 'collections': [], 'available': false,
      'unavailable': {'since': 1, 'message': 'Deze titel is tijdelijk niet beschikbaar: de bestanden zijn niet gevonden op de server.'}, //
    });

void main() {
  group('away for now', () {
    for (final tv in [false, true]) {
      screenTest('the page says why there is no play button${tv ? ' (tv)' : ''}', tv: tv, (tester, server) async {
        server.on('GET /api/titles/5', (_) => away(5, 'Film'));
        await tester.pumpWidget(app(const DetailScreen(5), tv: tv));
        await tester.settle();
        expect(find.textContaining('tijdelijk niet beschikbaar'), findsOneWidget);
        expect(find.text('Afspelen'), findsNothing);
        expect(find.byIcon(Icons.groups_rounded), findsNothing);
        expect(tester.takeException(), isNull);
        if (tv) expect(FocusManager.instance.primaryFocus, isNot(isA<FocusScopeNode>())); // the remote has somewhere to start
      });
    }

    test('an older server gives no reason, so we do', () {
      expect(unavailableMessage({'kind': 'movie', 'versions': []}), contains('geen bestand'));
      expect(unavailableMessage({'kind': 'show', 'seasons': []}), contains('geen bestand'));
      expect(unavailableMessage({'kind': 'movie', 'versions': [version(1)]}), isNull);
      expect(unavailableEpisodes({'unavailableEpisodes': [for (var i = 1; i < 26; i++) {'season': 1, 'episode': i}]}), endsWith('S1 A20 en nog 5'));
      expect(unavailableEpisodes(const {}), '');
    });

    screenTest('episodes that are away are named under the season', (tester, server) async {
      server.on('GET /api/titles/7', (q) => series(q, extra: {'unavailableEpisodes': [{'id': 9, 'season': 1, 'episode': 3, 'name': 'x'}]}));
      await tester.pumpWidget(app(const DetailScreen(7)));
      await tester.settle();
      await tester.scrollUntilVisible(find.text('Nu niet beschikbaar: S1 A3'), 200, scrollable: find.byType(Scrollable).first);
      expect(find.text('Nu niet beschikbaar: S1 A3'), findsOneWidget);
    });

    screenTest('"Verder kijken" opens the page instead of a player that cannot play', (tester, server) async {
      final c = {...away(5, 'Weg'), 'resume': {'position': 300, 'duration': 1200}};
      server.on('GET /api/home', (_) => {'hero': [], 'rows': [{'id': 'continue', 'title': 'Verder kijken', 'style': 'wide', 'items': [c]}], 'genres': [], 'empty': false, 'unavailable': 1});
      server.on('GET /api/titles/5', (_) => away(5, 'Weg'));
      await tester.pumpWidget(app(const HomeScreen()));
      await tester.settle();
      expect(find.text('Niet beschikbaar'), findsOneWidget);
      await tester.tap(find.byType(WideCard));
      await tester.settle(1000);
      expect(find.byType(DetailScreen), findsOneWidget);
      expect(find.byType(PlayerScreen), findsNothing);
    });

    screenTest('everything away is not an empty library', (tester, server) async {
      server.on('GET /api/home', (_) => {'hero': [], 'rows': [], 'genres': [], 'empty': false, 'unavailable': 12});
      await tester.pumpWidget(app(const HomeScreen()));
      await tester.settle();
      expect(find.textContaining('nu niet beschikbaar'), findsOneWidget);
      expect(find.textContaining('nog geen films'), findsNothing);
    });
  });

  screenTest('a tv page shows two lines of the story, and all of it under Meer', tv: true, (tester, server) async {
    server.on('GET /api/titles/5', (_) => movie(5, 'Film', extra: {'versions': [version(1)], 'overview': 'Het hele verhaal.', 'tagline': 'Een zin.'}));
    await tester.pumpWidget(app(const DetailScreen(5), tv: true));
    await tester.settle();
    await tester.tap(find.text('Meer'));
    await tester.settle();
    expect(find.text('Een zin.\nHet hele verhaal.'), findsOneWidget);
    expect(focused(), 'Aan een lijst toevoegen');
  });

  group('seasons', () {
    screenTest('one season at a time; season 0 is called Specials', (tester, server) async {
      server.on('GET /api/titles/7', series);
      await tester.pumpWidget(app(const DetailScreen(7)));
      await tester.settle();
      List<String?> asked() => [for (final q in server.to('GET /api/titles/7')) q.query['season']];
      expect(asked(), ['next']);
      expect(find.text('1. Afl 2-1'), findsOneWidget);
      expect(find.text('Seizoen 0'), findsNothing);
      await tester.ensureVisible(find.text('Specials'));
      await tester.tap(find.text('Specials'));
      await tester.settle();
      expect(asked(), ['next', '0']);
      expect(find.text('1. Afl 0-1'), findsOneWidget);
      // Back to one we have: nothing to ask.
      await tester.tap(find.text('Seizoen 2'));
      await tester.settle();
      expect(asked(), ['next', '0']);
      expect(find.text('Afspelen, S2 A1'), findsOneWidget);
    });

    screenTest('a season that fails says so and can be tried again', (tester, server) async {
      var broken = true;
      server.on('GET /api/titles/7', (q) => q.query['season'] == '1' && broken ? FakeError(500, 'Even stuk') : series(q));
      await tester.pumpWidget(app(const DetailScreen(7)));
      await tester.settle();
      await tester.ensureVisible(find.text('Seizoen 1'));
      await tester.tap(find.text('Seizoen 1'));
      await tester.settle();
      expect(find.text('Even stuk'), findsOneWidget);
      broken = false;
      await tester.ensureVisible(find.text('Opnieuw proberen'));
      await tester.tap(find.text('Opnieuw proberen'));
      await tester.settle();
      expect(find.text('1. Afl 1-1'), findsOneWidget);
    });
  });

  group('lists', () {
    screenTest('searching goes on past the first hundred', (tester, server) async {
      server.on('GET /api/browse', (q) {
        final from = int.parse(q.query['offset'] ?? '0'), n = int.parse(q.query['limit']!);
        return {'items': [for (var i = from; i < from + n && i < 230; i++) movie(i + 1, '${q.query['q']}$i')], 'total': 230, 'offset': from, 'limit': n};
      });
      await tester.pumpWidget(app(const SearchScreen()));
      await tester.enterText(find.byType(TextField), 'M');
      await tester.settle();
      for (var i = 0; i < 12; i++) {
        await tester.drag(find.byType(GridView), const Offset(0, -3000));
        await tester.settle(100);
      }
      expect(find.text('M229'), findsOneWidget);
      expect([for (final q in server.to('GET /api/browse')) q.query['offset']], [null, '100', '200']);
      // Another word: from the start again.
      await tester.enterText(find.byType(TextField), 'N');
      await tester.settle();
      expect(server.to('GET /api/browse').last.query, allOf(containsPair('q', 'N'), isNot(contains('offset'))));
      expect(find.textContaining('M2'), findsNothing);
    });

    Future<void> myList(WidgetTester tester) async {
      await tester.pumpWidget(app(const LibraryScreen()));
      await tester.settle();
      await tester.tap(find.text('Lijsten'));
      await tester.settle();
      await tester.tap(find.text('Mijn lijst'));
      await tester.settle(1000);
    }

    screenTest('my own list has its own address', (tester, server) async {
      server.on('GET /api/mylist', (_) => {'items': [movie(1, 'Bewaard')]});
      await myList(tester);
      expect(find.text('Bewaard'), findsOneWidget);
      expect(server.to('GET /api/home'), isEmpty);
    });

    screenTest('an older server: my own list comes from Home', (tester, server) async {
      server.on('GET /api/mylist', (_) => FakeError(404, 'Niet gevonden.'));
      server.on('GET /api/home', (_) => {'rows': [{'id': 'mylist', 'items': [movie(1, 'Bewaard')]}]});
      await myList(tester);
      expect(find.text('Bewaard'), findsOneWidget);
    });

    screenTest('the profile tells where texts and pictures come from', (tester, server) async {
      server.on('GET /api/about', (_) => {'version': '0.2.0', 'sources': [{'name': 'Bron', 'text': 'Posters.', 'used': true}]});
      await tester.pumpWidget(app(const ProfileScreen()));
      await tester.settle();
      await tester.scrollUntilVisible(find.text('Over Kinoko'), 200);
      await tester.ensureVisible(find.text('Over Kinoko'));
      await tester.pump();
      await tester.tap(find.text('Over Kinoko'));
      await tester.settle(1000);
      expect(find.text('Posters.'), findsOneWidget);
    });
  });

  group('in the player', () {
    Future<FakeEngine> play(WidgetTester tester, FakeServer server, {bool tv = false}) async {
      Phone.onWifi = () async => true;
      final engine = FakeEngine();
      PlayerScreen.engine = () => engine;
      server.on('GET /api/titles/7', (_) => show(7));
      server.on('POST /api/play', (_) => {
            'fileId': 101, 'method': 'direct', 'mode': 'direct', 'url': '/f', 'duration': 1200, 'subtitles': [], 'markers': {},
            'chapters': [{'start': 0, 'end': 300, 'title': 'Begin'}, {'start': 300, 'end': 1200, 'title': 'De brug'}], //
          });
      await tester.pumpWidget(MaterialApp(theme: K.theme(tv: tv), home: const PlayerScreen(PlayRequest(titleId: 7, episodeId: 1))));
      await tester.settle();
      return engine;
    }

    for (final tv in [false, true]) {
      screenTest('chapters, and how subtitles look${tv ? ' (tv)' : ''}', tv: tv, (tester, server) async {
        final engine = await play(tester, server, tv: tv);
        await tester.tap(find.byIcon(Icons.format_list_bulleted_rounded));
        await tester.settle();
        if (tv) expect(focused(), contains('Begin'));
        await tester.tap(find.text('De brug'));
        await tester.settle();
        expect(engine.seeks, [300]);

        await tester.tap(find.byIcon(Icons.subtitles_rounded));
        await tester.settle();
        if (tv) expect(focused(), 'Uit');
        await tester.ensureVisible(find.text('Groot'));
        await tester.tap(find.text('Groot'));
        await tester.settle();
        expect(engine.log.last, 'look large');
        expect(server.to('PUT /api/player/prefs').single.body, {'subSize': 'large'});
        expect(find.text('Zo zien ze eruit'), findsOneWidget); // still open
        expect(tester.takeException(), isNull);
      });
    }

    for (final tv in [false, true]) {
      screenTest('picture subtitles are in the menu, once${tv ? ' (tv)' : ''}', tv: tv, (tester, server) async {
        final engine = await play(tester, server, tv: tv);
        server.on('POST /api/play', (q) => {
              'fileId': 101, 'method': 'direct', 'mode': 'direct', 'url': '/f', 'duration': 1200, 'subtitles': [], 'markers': {}, 'burnSub': q.body['burnSub'],
              'burnSubs': [{'index': 0, 'lang': 'nl', 'title': '', 'forced': false}], //
            });
        engine.nextSubs = const [MediaTrack('1', title: 'PGS', language: 'nld', codec: 'hdmv_pgs_subtitle')];
        await tester.pumpWidget(const SizedBox());
        await tester.pumpWidget(MaterialApp(theme: K.theme(tv: tv), home: const PlayerScreen(PlayRequest(titleId: 7, episodeId: 1))));
        await tester.settle();
        await tester.tap(find.byIcon(Icons.subtitles_rounded));
        await tester.settle();
        expect(find.textContaining('PGS'), findsNothing);
        expect(find.textContaining('moet de film hiervoor omzetten'), findsOneWidget);
        await tester.tap(find.text('Nederlands'));
        await tester.settle();
        expect(server.to('POST /api/play').last.body['burnSub'], 0);
        expect(tester.takeException(), isNull);
      });
    }

    screenTest('the next episode by itself can be switched off', (tester, server) async {
      await play(tester, server);
      await tester.tap(find.byIcon(Icons.tune_rounded));
      await tester.settle();
      await tester.ensureVisible(find.text('Vanzelf starten'));
      await tester.tap(find.text('Vanzelf starten'));
      await tester.settle();
      expect(PlayerPrefs.instance.autoNext, isFalse);
      expect(server.to('PUT /api/player/prefs').single.body, {'autoNext': false});
    });

    screenTest('the looks become what is drawn', (tester, server) async {
      final p = PlayerPrefs.instance;
      await p.load();
      final usual = subtitleLook(p);
      await p.set('subSize', 'huge');
      await p.set('subColor', 'yellow');
      await p.set('subBackground', 'shadow');
      await p.set('subPosition', 'high');
      final look = subtitleLook(p);
      expect(look.style.fontSize, greaterThan(usual.style.fontSize!));
      expect(look.style.color, isNot(usual.style.color));
      expect((usual.style.backgroundColor, look.style.backgroundColor), (const Color(0xAA000000), null));
      expect(look.style.shadows, isNotEmpty);
      expect(look.padding.bottom, greaterThan(usual.padding.bottom));
    });
  });

  testWidgets('a card of something that is there has no mark', (tester) async {
    await tester.pumpWidget(app(PosterCard(movie(1, 'Een'), onTap: () {})));
    expect(find.text('Niet beschikbaar'), findsNothing);
    expect(find.byType(Badge2), findsNothing);
  });
}
