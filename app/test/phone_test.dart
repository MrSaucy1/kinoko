import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko/app.dart';
import 'package:kinoko/screens/shell.dart';
import 'package:kinoko/core/api.dart';
import 'package:kinoko/screens/browse.dart';
import 'package:kinoko/screens/detail.dart';
import 'package:kinoko/screens/live.dart';
import 'package:kinoko/screens/player.dart';
import 'package:kinoko/services/device.dart';
import 'package:kinoko/widgets/cards.dart';
import 'package:kinoko_core/cover_image.dart';

import 'support/fake_engine.dart';
import 'support/harness.dart';

void main() {
  screenTest('back on another tab goes to Home first', (tester, server) async {
    final system = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (c) async {
      system.add(c.method);
      return null;
    });
    addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
    await tester.pumpWidget(app(const Shell()));
    await tester.settle();
    await tester.tap(find.text('Zoeken'));
    await tester.settle();
    system.clear();
    await tester.binding.handlePopRoute();
    await tester.settle();
    expect(system, isNot(contains('SystemNavigator.pop')));
    expect(find.text('Rij 0').hitTestable(), findsOneWidget);
    await tester.binding.handlePopRoute();
    expect(system, contains('SystemNavigator.pop'));
  });

  screenTest('an ended session closes the pages that were open', (tester, server) async {
    await tester.pumpWidget(const KinokoApp());
    await tester.settle();
    server.on('GET /api/titles/1', (_) => FakeError(401, 'Niet ingelogd.'));
    await tester.tap(find.bySemanticsLabel('Meer over deze titel'));
    await tester.settle(1000);
    await tester.settle(1000);
    expect(api.signedIn, isFalse);
    expect(find.byType(DetailScreen), findsNothing);
    expect(find.text('Je account op Kinoko.'), findsOneWidget);
  });

  screenTest('a channel list that fails says so and can be tried again', (tester, server) async {
    var broken = true;
    server.on('GET /api/iptv', (c) => c.query['category'] == 'B' && broken
        ? FakeError(502, 'stuk')
        : {'enabled': true, 'favorites': 0, 'categories': [], 'groups': [{'name': 'NL', 'categories': [{'name': 'A', 'label': 'A'}, {'name': 'B', 'label': 'B'}]}], 'channels': [{'id': 1, 'name': 'Zender', 'logo': null, 'favorite': false, 'url': '/x'}]});
    await tester.pumpWidget(app(const LiveScreen()));
    await tester.settle();
    await tester.tap(find.text('B'));
    await tester.settle();
    expect(find.text('stuk'), findsOneWidget);
    expect(find.byType(CircularProgressIndicator), findsNothing);
    broken = false;
    await tester.tap(find.text('Opnieuw'));
    await tester.settle();
    expect(find.text('Zender'), findsOneWidget);
  });

  screenTest('closing the player: the last position is sent before the page asks again', (tester, server) async {
    Phone.onWifi = () async => true;
    final engine = FakeEngine();
    PlayerScreen.engine = () => engine;
    server.on('GET /api/titles/5', (_) => movie(5, 'Film', extra: {'versions': [version(1)]}));
    server.on('POST /api/play', (_) => {'fileId': 1, 'mode': 'direct', 'url': '/f', 'duration': 1200});
    late BuildContext context;
    await tester.pumpWidget(app(Builder(builder: (c) {
      context = c;
      return const SizedBox();
    })));
    var done = 0;
    openPlayer(context, const PlayRequest(titleId: 5)).then((_) => done = server.to('POST /api/progress').length);
    await tester.settle();
    engine.at(444);
    Navigator.of(context).pop();
    await tester.settle();
    expect(done, 1);
    expect(server.to('POST /api/progress').single.body['position'], 444);
    expect(engine.disposed, isTrue);
    expect(PlayerScreen.open, 0);
  });

  screenTest('the position does not rebuild the player', (tester, server) async {
    Phone.onWifi = () async => true;
    final engine = FakeEngine();
    PlayerScreen.engine = () => engine;
    server.on('GET /api/titles/5', (_) => movie(5, 'Film', extra: {'versions': [version(1)]}));
    server.on('POST /api/play', (_) => {'fileId': 1, 'mode': 'direct', 'url': '/f', 'duration': 1200});
    await tester.pumpWidget(app(const PlayerScreen(PlayRequest(titleId: 5))));
    await tester.settle();
    final title = tester.widget(find.text('Film'));
    engine.at(61);
    await tester.pump();
    expect(find.text('1:01'), findsOneWidget);
    expect(identical(tester.widget(find.text('Film')), title), isTrue);
  });

  screenTest('another episode from the list plays in the same visit', (tester, server) async {
    Phone.onWifi = () async => true;
    final engines = <FakeEngine>[];
    PlayerScreen.engine = () {
      engines.add(FakeEngine());
      return engines.last;
    };
    server.on('GET /api/titles/7', (_) => show(7));
    server.on('POST /api/play', (c) => {'fileId': c.body['fileId'], 'mode': 'direct', 'url': '/f${c.body['fileId']}', 'duration': 1200});
    late BuildContext context;
    await tester.pumpWidget(app(Builder(builder: (c) {
      context = c;
      return const SizedBox();
    })));
    var closed = false;
    openPlayer(context, const PlayRequest(titleId: 7, episodeId: 1)).then((_) => closed = true);
    await tester.settle();
    engines.last.at(300);
    await tester.tap(find.byIcon(Icons.video_library_outlined));
    await tester.settle();
    await tester.tap(find.text('3. Afl 3'));
    await tester.settle(1000);
    expect(engines, hasLength(2));
    expect(engines.first.disposed, isTrue);
    expect(engines.last.opened.single.url, contains('/f103'));
    expect(server.to('POST /api/progress').first.body, allOf(containsPair('episodeId', 1), containsPair('position', 300)));
    expect((closed, PlayerScreen.open), (false, 1));
    Navigator.of(context).pop();
    await tester.settle(1000);
    expect((closed, PlayerScreen.open), (true, 0));
  });

  screenTest('the time bar: tap, drag, and what a screen reader does', (tester, server) async {
    final handle = tester.ensureSemantics();
    Phone.onWifi = () async => true;
    final engine = FakeEngine();
    PlayerScreen.engine = () => engine;
    server.on('GET /api/titles/5', (_) => movie(5, 'Film', extra: {'versions': [version(1)]}));
    server.on('POST /api/play', (_) => {'fileId': 1, 'mode': 'direct', 'url': '/f', 'duration': 1200});
    await tester.pumpWidget(app(const PlayerScreen(PlayRequest(titleId: 5))));
    await tester.settle();
    engine.at(100);
    await tester.pump();
    final bar = find.bySemanticsLabel('Tijdbalk'), box = tester.getRect(bar);
    expect(box.height, greaterThanOrEqualTo(48));
    await tester.tapAt(box.center);
    await tester.pump(const Duration(milliseconds: 600));
    expect(engine.seeks.last, closeTo(600, 5));
    engine.at(600);
    final finger = await tester.startGesture(box.center);
    await finger.moveBy(Offset(box.width / 8, 0));
    await finger.moveBy(Offset(box.width / 8, 0));
    await tester.pump();
    expect(engine.seeks, hasLength(1)); // only on letting go
    await finger.up();
    await tester.pump(const Duration(milliseconds: 600));
    expect(engine.seeks.last, closeTo(900, 30));
    final before = engine.seeks.last;
    tester.semantics.increase(find.semantics.byLabel('Tijdbalk'));
    await tester.pump(const Duration(milliseconds: 600));
    expect(engine.seeks.last, closeTo(before + 10, .01));
    handle.dispose();
  });

  screenTest('waiting says why after a while, not at once', (tester, server) async {
    Phone.onWifi = () async => true;
    final engine = FakeEngine()..nextDuration = null;
    PlayerScreen.engine = () => engine;
    server.on('GET /api/titles/5', (_) => movie(5, 'Film', extra: {'versions': [version(1)]}));
    server.on('POST /api/play', (_) => {'fileId': 1, 'mode': 'hls', 'method': 'transcode', 'quality': '720', 'url': '/f', 'duration': 1200});
    await tester.pumpWidget(app(const PlayerScreen(PlayRequest(titleId: 5))));
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.byType(CircularProgressIndicator), findsNothing);
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    await tester.pump(const Duration(seconds: 4));
    expect(find.textContaining('zet de film om'), findsOneWidget);
  });

  screenTest('with less motion asked for, nothing moves by itself and all is there', (tester, server) async {
    tester.platformDispatcher.accessibilityFeaturesTestValue = const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
    server.on('GET /api/titles/1', (_) => {...movie(1, 'Een'), 'versions': [version(1)]});
    await tester.pumpWidget(app(const Shell()));
    await tester.settle();
    expect(tester.binding.transientCallbackCount, 0);
    expect(find.text('Rij 0'), findsOneWidget);
    await tester.tap(find.bySemanticsLabel('Meer over deze titel'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 20));
    await tester.pump();
    expect(find.byType(DetailScreen), findsOneWidget);
    expect(find.text('Afspelen').hitTestable(), findsWidgets);
    expect(tester.binding.transientCallbackCount, 0);
  });

  screenTest('all player buttons fit on a narrow screen', size: const Size(320, 568), (tester, server) async {
    Phone.onWifi = () async => true;
    PlayerScreen.engine = FakeEngine.new;
    server.on('GET /api/titles/7', (_) => show(7));
    server.on('POST /api/play', (_) => {'fileId': 101, 'mode': 'direct', 'url': '/f', 'duration': 1200});
    await tester.pumpWidget(app(const PlayerScreen(PlayRequest(titleId: 7, episodeId: 1))));
    await tester.settle();
    for (final icon in [Icons.replay_10_rounded, Icons.skip_next_rounded, Icons.tune_rounded]) {
      expect(find.byIcon(icon).hitTestable(), findsOneWidget);
    }
  });

  screenTest('a large library is fetched in parts', (tester, server) async {
    server.on('GET /api/browse', (c) {
      final from = int.parse(c.query['offset'] ?? '0');
      return {'items': [for (var i = from; i < from + 60 && i < 100; i++) movie(i + 1, 'M$i')], 'total': 100};
    });
    await tester.pumpWidget(app(BrowseScreen.genre('Drama')));
    await tester.settle();
    for (var i = 0; i < 10; i++) {
      await tester.drag(find.byType(GridView), const Offset(0, -2000));
      await tester.settle(100);
    }
    expect(find.text('M99'), findsOneWidget);
  });

  screenTest('an older server sends one part: the rest is mentioned', (tester, server) async {
    server.on('GET /api/browse', (_) => {'items': [for (var i = 0; i < 60; i++) movie(i + 1, 'M$i')], 'total': 100});
    await tester.pumpWidget(app(BrowseScreen.genre('Drama')));
    await tester.settle();
    for (var i = 0; i < 5; i++) {
      await tester.drag(find.byType(GridView), const Offset(0, -2000));
      await tester.settle(100);
    }
    expect(find.textContaining('60 van de 100'), findsOneWidget);
    expect(server.to('GET /api/browse').length, lessThan(4));
  });

  screenTest('a row only builds the cards near the screen', (tester, server) async {
    var built = 0;
    await tester.pumpWidget(app(Shelf(title: 'Rij', width: 100, height: 250, items: [for (var i = 0; i < 100; i++) movie(i, 'T$i')], builder: (c, _, __) {
      built++;
      return PosterCard(c, onTap: () {});
    })));
    await tester.pump();
    expect(built, lessThan(15));
  });

  test('pictures are decoded to cover their box, never larger than they are', () {
    expect(CoverImage.target(1280, 720, const Size(320, 192)), (342, 192));
    expect(CoverImage.target(500, 750, const Size(320, 192)), (320, 480));
    expect(CoverImage.target(100, 100, const Size(320, 192)), (100, 100));
  });

  for (final (size, scale) in [(const Size(320, 568), 1.0), (const Size(360, 740), 1.3), (const Size(360, 740), 2.0), (const Size(800, 360), 1.0)]) {
    screenTest('nothing falls off the screen at ${size.width.toInt()}x${size.height.toInt()} with text x$scale', size: size, textScale: scale, (tester, server) async {
      server.on('GET /api/titles/1', (_) => {...movie(1, 'Een lange titel van een film die over twee regels gaat'), 'versions': [version(1, server: 'Huisbioscoop van de buren')], 'cast': [], 'similar': [], 'extras': [], 'collections': []});
      await tester.pumpWidget(app(const Shell()));
      await tester.settle();
      expect(tester.takeException(), isNull, reason: 'Home');
      await tester.pumpWidget(app(const Scaffold(body: DetailScreen(1))));
      await tester.settle();
      expect(tester.takeException(), isNull, reason: 'detail');
    });
  }
}
