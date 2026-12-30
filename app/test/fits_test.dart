import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko/core/api.dart';
import 'package:kinoko/screens/browse.dart';
import 'package:kinoko/screens/detail.dart';
import 'package:kinoko/screens/library.dart';
import 'package:kinoko/screens/live.dart';
import 'package:kinoko/screens/onboarding.dart';
import 'package:kinoko/screens/player.dart';
import 'package:kinoko/screens/profile.dart';
import 'package:kinoko/screens/shell.dart';
import 'package:kinoko/screens/social.dart';
import 'package:kinoko/screens/watch_night.dart';
import 'package:kinoko/services/device.dart';

import 'support/fake_engine.dart';
import 'support/harness.dart';

const _long = 'Een lange titel van een film die over twee of meer regels gaat';

void _answers(FakeServer s) {
  Json full(int id, {bool series = false}) => {
        ...(series ? show(id, episodes: 3) : movie(id, _long)), 'title': _long, 'tagline': 'Een zin die blijft hangen', 'trailer': 'x', 'overview': 'Tekst. ' * 40, 'directors': ['Iemand Met Een Lange Naam'],
        'cast': [for (var i = 0; i < 9; i++) {'name': 'Speler Nummer $i', 'role': 'Rol $i'}], 'similar': [movie(50, _long)], 'extras': [{'id': 1, 'name': _long, 'label': 'Making of', 'duration': 90}], 'collections': [{'id': 1, 'name': _long}],
        if (!series) 'versions': [version(1, server: 'Huisbioscoop van de buren'), {...version(2), 'best': false}], 'progress': {'position': 600, 'duration': 6000}, //
      };
  s
    ..on('GET /api/titles/1', (_) => full(1))
    ..on('GET /api/titles/7', (_) => full(7, series: true))
    ..on('GET /api/browse', (q) => {'items': q.query['q'] == 'niets' ? [] : [for (var i = 1; i < 30; i++) movie(i, _long)], 'total': 29})
    ..on('GET /api/browse/filters', (_) => {'genres': [{'name': 'Drama'}, {'name': 'Misdaad'}], 'years': [2021, 1994], 'resolutions': ['4k', '1080p']})
    ..on('GET /api/lists', (_) => {'lists': [{'id': 1, 'name': _long, 'count': 1, 'mine': true, 'shared': 2, 'canEdit': true}]})
    ..on('GET /api/lists/1', (_) => {'id': 1, 'name': _long, 'count': 1, 'mine': true, 'canEdit': true, 'items': [movie(3, _long)]})
    ..on('GET /api/iptv', (_) => {'enabled': true, 'favorites': 1, 'categories': [], 'groups': [{'name': 'Nederland', 'categories': [{'name': 'A', 'label': 'Algemeen'}]}, {'name': 'Verweggistan', 'categories': []}], 'channels': [for (var i = 0; i < 9; i++) {'id': i, 'name': 'Zender met een lange naam $i', 'logo': null, 'favorite': i == 0, 'url': '/x'}]})
    ..on('GET /api/auth/sessions', (_) => {'sessions': [{'id': 1, 'device': 'Een toestel met een lange naam', 'current': true, 'last_seen': 1}, {'id': 2, 'device': 'Nog een toestel met een lange naam', 'last_seen': 1}]})
    ..on('GET /api/requests', (_) => {'requests': [{'id': 1, 'title': _long, 'year': 2024, 'status': 'pending'}]})
    ..on('GET /api/requests/search', (_) => {'results': [{...movie(1, _long)}, {...movie(2, _long), 'available': true}]})
    ..on('GET /api/watchnight', (_) => {'theme': {'name': 'Valentijnsavond', 'tagline': 'Voor twee. Of voor één, met extra popcorn.', 'particle': 'hearts', 'colors': ['#ff6fb5', '#b388ff']}, 'picks': [for (var i = 1; i < 4; i++) {...movie(i, _long), 'fit': 'past bij het seizoen'}], 'reel': [], 'poolSize': 23})
    ..on('GET /api/wrapped', (_) => {'name': 'Test', 'year': 2026, 'years': [2026, 2025], 'seconds': 412000, 'days': 121, 'movies': 48, 'shows': 1, 'months': [for (var i = 0; i < 12; i++) i * 900], 'topTitles': [{...movie(1, _long), 'seconds': 4000}], 'topGenres': [{'name': 'Documentaire', 'share': 44}], 'favoriteDay': {'name': 'donderdag', 'seconds': 90000}, 'longestSession': {'seconds': 20000, 'title': _long, 'day': '3 mei'}, 'music': {'seconds': 9000, 'tracks': 3, 'artists': 2, 'topArtists': [{'name': _long, 'seconds': 300}], 'topTracks': [{'title': _long, 'artist': _long, 'plays': 3}]}, 'sharePath': '/w/abc'})
    ..on('POST /api/play', (q) => {'fileId': 101, 'mode': 'direct', 'url': '/f', 'duration': 1200, 'markers': {'intro': {'start': 10, 'end': 60}, 'credits': {'start': 1100, 'end': 1200}}, 'subtitles': [{'id': 1, 'label': 'Nederlands (voor doven en slechthorenden)', 'lang': 'nl'}], 'chapters': [{'start': 0, 'end': 300, 'title': 'Begin'}, {'start': 300, 'end': 1200, 'title': 'De brug'}]});
}

final _pages = <String, Widget Function()>{
  'home': () => const Shell(),
  'bladeren': () => const Scaffold(body: LibraryScreen()),
  'zoeken': () => const Scaffold(body: SearchScreen()),
  'film': () => const DetailScreen(1),
  'serie': () => const DetailScreen(7),
  'lijst': () => const ListScreen(1),
  'mijn lijst': () => const MyListScreen(),
  'live': () => const Scaffold(body: LiveScreen()),
  'profiel': () => const ProfileScreen(),
  'aanvragen': () => const RequestsScreen(query: 'iets'),
  'jaar': () => const WrappedScreen(),
  'dobbelen': () => const WatchNightScreen(),
  'start': () => const OnboardingScreen(),
};

void main() {
  for (final (size, text, tv) in [
    (const Size(320, 568), 1.0, false), (const Size(320, 640), 2.0, false), (const Size(390, 844), 1.3, false), (const Size(800, 360), 1.3, false), (const Size(820, 1180), 1.0, false), (const Size(960, 540), 1.0, true), (const Size(960, 540), 1.3, true), (const Size(1280, 720), 1.0, true), //
  ]) {
    screenTest('everything fits at ${size.width.toInt()}x${size.height.toInt()}, text x$text${tv ? ' (tv)' : ''}', size: size, textScale: text, tv: tv, (tester, server) async {
      _answers(server);
      final wrong = <String>[];
      var where = '';
      final old = FlutterError.onError;
      FlutterError.onError = (d) => wrong.add('$where: ${d.exceptionAsString().split('\n').first}');
      try {
        for (final p in _pages.entries) {
          where = p.key;
          await tester.pumpWidget(app(KeyedSubtree(key: ValueKey(p.key), child: p.value()), tv: tv));
          await tester.settle();
          for (final s in find.byType(Scrollable).evaluate().take(3).toList()) {
            if (s.mounted && axisDirectionToAxis((s.widget as Scrollable).axisDirection) == Axis.vertical) await tester.drag(find.byWidget(s.widget), const Offset(0, -500), warnIfMissed: false);
            await tester.settle(100);
          }
        }
        Phone.onWifi = () async => true;
        final engine = FakeEngine();
        PlayerScreen.engine = () => engine;
        where = 'speler';
        await tester.pumpWidget(app(const PlayerScreen(PlayRequest(titleId: 7, episodeId: 1)), tv: tv));
        await tester.settle();
        for (final (name, at) in [('intro', 20.0), ('straks', 1110.0)]) {
          where = 'speler, $name';
          engine.at(at);
          await tester.settle();
        }
        for (final icon in [Icons.video_library_outlined, Icons.format_list_bulleted_rounded, Icons.subtitles_rounded, Icons.tune_rounded]) {
          where = 'speler, $icon';
          await tester.tap(find.byIcon(icon).first, warnIfMissed: false);
          await tester.settle();
          await tester.binding.handlePopRoute();
          await tester.settle();
        }
      } finally {
        FlutterError.onError = old;
      }
      expect(wrong.toSet(), isEmpty);
    });
  }

  for (final page in ['home', 'bladeren', 'film', 'serie', 'live', 'profiel', 'start']) {
    screenTest('$page: large enough to press, and with a name', (tester, server) async {
      final handle = tester.ensureSemantics();
      _answers(server);
      await tester.pumpWidget(app(_pages[page]!()));
      await tester.settle();
      await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
      await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
      await expectLater(tester, meetsGuideline(textContrastGuideline));
      handle.dispose();
    });
  }
}
