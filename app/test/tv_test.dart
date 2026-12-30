import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko/screens/shell.dart';
import 'package:kinoko/core/api.dart';
import 'package:kinoko/core/theme.dart';
import 'package:kinoko/screens/browse.dart';
import 'package:kinoko/screens/detail.dart';
import 'package:kinoko/screens/live.dart';
import 'package:kinoko/screens/player.dart';
import 'package:kinoko/services/device.dart';
import 'package:kinoko/widgets/common.dart';
import 'package:kinoko/widgets/tv.dart';

import 'support/fake_engine.dart';
import 'support/harness.dart';

const down = LogicalKeyboardKey.arrowDown, up = LogicalKeyboardKey.arrowUp, left = LogicalKeyboardKey.arrowLeft, right = LogicalKeyboardKey.arrowRight, ok = LogicalKeyboardKey.select;

Widget tvApp(Widget child) => MaterialApp(
      theme: K.theme(tv: true),
      shortcuts: {...WidgetsApp.defaultShortcuts, const SingleActivator(LogicalKeyboardKey.select): const ActivateIntent()},
      builder: (_, c) => TvKeys(child: c!),
      home: child is Scaffold ? child : Scaffold(body: child),
    );

late FakeEngine engine;
late WidgetTester tester_;
Future<void> play(WidgetTester tester, FakeServer server, {Json markers = const {}}) async {
  Phone.onWifi = () async => true;
  engine = FakeEngine();
  PlayerScreen.engine = () => engine;
  server.on('GET /api/titles/7', (_) => show(7));
  server.on('POST /api/play', (c) => {'fileId': c.body['fileId'], 'mode': 'direct', 'url': '/f', 'duration': 1200, 'markers': markers, 'subtitles': []});
  await tester.pumpWidget(tvApp(const PlayerScreen(PlayRequest(titleId: 7, episodeId: 1))));
  await tester.settle();
}

Future<void> hideControls(WidgetTester tester) async {
  await tester.pump(const Duration(seconds: 5));
  await tester.pump();
}

void main() {
  group('Home', () {
    String about() => tester_.widget<Text>(find.descendant(of: find.byType(TvAbout), matching: find.byType(Text)).first).data!;

    screenTest('the upper half tells about the card with the focus, after a moment of standing still', tv: true, (tester, server) async {
      tester_ = tester;
      await tester.pumpWidget(tvApp(const Shell()));
      await tester.settle();
      expect(focused(), 'T0-0');
      expect(about(), 'T0-0');
      for (var i = 0; i < 5; i++) {
        await tester.sendKeyEvent(right);
        await tester.pump(const Duration(milliseconds: 60));
        expect(about(), 'T0-0'); // walking past
      }
      await tester.settle();
      expect((focused(), about()), ('T0-5', 'T0-5'));
      await tester.key(down);
      await tester.settle();
      expect((focused(), about()), ('T1-0', 'T1-0'));
      final top = tester.getTopLeft(find.text('Rij 1')).dy;
      await tester.key(up);
      expect(focused(), 'T0-5'); // where it was
      expect(tester.getTopLeft(find.text('Rij 0')).dy, top); // the chosen row always stands at the same height
      await tester.pump(const Duration(seconds: 60));
      expect((focused(), about()), ('T0-5', 'T0-5')); // nothing moves by itself
    });

    screenTest('the menu only changes the page when asked to', tv: true, (tester, server) async {
      await tester.pumpWidget(tvApp(const Shell()));
      await tester.settle();
      await tester.key(left);
      expect(FocusManager.instance.primaryFocus!.debugLabel, 'menu-Home');
      await tester.key(down);
      expect(FocusManager.instance.primaryFocus!.debugLabel, 'menu-Zoeken');
      expect(find.byType(SearchScreen), findsNothing);
      await tester.key(ok);
      expect(find.byType(SearchScreen), findsOneWidget);
      expect(focused(), 'a');
      await tester.key(left);
      expect(FocusManager.instance.primaryFocus!.debugLabel, 'menu-Zoeken');
      await tester.key(up);
      await tester.key(right);
      expect(focused(), 'T0-0');
      expect(find.text('Live tv'), findsNothing); // this server has none
    });

    screenTest('down through the rows, right along one, and back', tv: true, (tester, server) async {
      await tester.pumpWidget(tvApp(const Shell()));
      await tester.settle();
      for (var i = 0; i < 4; i++) {
        await tester.key(down);
        expect(focused(), isNot('NONE'));
      }
      final before = focused();
      expect(before, startsWith('T'));
      for (var i = 0; i < 9; i++) {
        await tester.key(right);
      }
      expect(focused(), isNot(before));
      expect(focused(), startsWith(before.split('-').first)); // still the same row
      for (var i = 0; i < 9; i++) {
        await tester.key(left);
      }
      expect(focused(), startsWith(before.split('-').first));
    });

    screenTest('back: first the menu, then Home, then out', tv: true, (tester, server) async {
      final system = <String>[];
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (c) async {
        system.add(c.method);
        return null;
      });
      addTearDown(() => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
      await tester.pumpWidget(tvApp(const Shell()));
      await tester.settle();
      system.clear();
      await tester.binding.handlePopRoute();
      await tester.settle();
      expect(FocusManager.instance.primaryFocus!.debugLabel, 'menu-Home');
      expect(system, isNot(contains('SystemNavigator.pop')));
      await tester.binding.handlePopRoute();
      expect(system, contains('SystemNavigator.pop'));
    });
  });

  screenTest('a search field lets go of the focus', tv: true, (tester, server) async {
    server.on('GET /api/browse', (_) => {'items': [for (var i = 0; i < 9; i++) movie(i + 1, 'Z$i')], 'total': 9});
    await tester.pumpWidget(tvApp(const SearchScreen()));
    await tester.pump();
    await tester.tap(find.byType(TextField));
    await tester.enterText(find.byType(TextField), 'abc');
    await tester.settle();
    await tester.key(down);
    expect(focused(), 'd'); // right below the middle of the field
    await tester.key(ok); // the letters write in the field
    await tester.settle();
    expect(server.to('GET /api/browse').last.query['q'], 'abcd');
    for (var i = 0; i < 6; i++) {
      await tester.key(right);
    }
    expect(focused(), startsWith('Z'));
    for (var i = 0; i < 9 && focused().startsWith('Z'); i++) {
      await tester.key(left);
    }
    await tester.key(up);
    await tester.key(up);
    expect(FocusManager.instance.primaryFocus!.context!.findAncestorStateOfType<EditableTextState>(), isNotNull);
  });

  screenTest('holding OK is a long press, a short one a tap', tv: true, (tester, server) async {
    final log = <String>[];
    await tester.pumpWidget(tvApp(Center(child: Tappable(autofocus: true, onTap: () => log.add('tap'), onLongPress: () => log.add('long'), child: const Text('x')))));
    await tester.pump();
    await tester.sendKeyDownEvent(ok);
    await tester.pump(const Duration(milliseconds: 100));
    await tester.sendKeyUpEvent(ok);
    expect(log, ['tap']);
    await tester.sendKeyDownEvent(ok);
    for (var i = 0; i < 8; i++) {
      await tester.pump(const Duration(milliseconds: 100));
      await tester.sendKeyRepeatEvent(ok);
    }
    await tester.sendKeyUpEvent(ok);
    expect(log, ['tap', 'long']);
  });

  screenTest('still holding OK does not press what the long press opened', tv: true, (tester, server) async {
    var pressed = 0;
    await tester.pumpWidget(tvApp(Builder(builder: (context) => Center(child: Tappable(
          autofocus: true,
          onTap: () {},
          onLongPress: () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => Scaffold(body: KButton('Afspelen', autofocus: true, onTap: () => pressed++)))),
          child: const Text('x'),
        )))));
    await tester.pump();
    await tester.sendKeyDownEvent(ok);
    for (var i = 0; i < 20; i++) {
      await tester.pump(const Duration(milliseconds: 100));
      await tester.sendKeyRepeatEvent(ok);
    }
    await tester.sendKeyUpEvent(ok);
    await tester.settle();
    expect(focused(), 'Afspelen');
    expect(pressed, 0);
    await tester.sendKeyEvent(ok);
    expect(pressed, 1);
  });

  screenTest('channels can be searched and made a favourite', tv: true, (tester, server) async {
    server.on('GET /api/iptv', (_) => {'enabled': true, 'favorites': 0, 'categories': [{'name': 'A'}], 'channels': [{'id': 1, 'name': 'Zender', 'logo': null, 'favorite': false, 'url': '/x'}]});
    server.on('PUT /api/iptv/fav/1', (_) => {'favorite': true});
    await tester.pumpWidget(tvApp(const LiveScreen()));
    await tester.settle();
    expect(find.byType(TextField), findsOneWidget);
    for (var i = 0; i < 6 && focused() != 'Z|Zender'; i++) {
      await tester.key(i == 0 ? down : right);
    }
    expect(focused(), 'Z|Zender');
    await tester.sendKeyDownEvent(ok);
    await tester.pump(const Duration(milliseconds: 700));
    await tester.sendKeyUpEvent(ok);
    await tester.settle();
    expect(server.to('PUT /api/iptv/fav/1'), hasLength(1));
  });

  screenTest('every part of a series page can be reached', tv: true, (tester, server) async {
    server.on('GET /api/titles/77', (_) => {...show(77, episodes: 4), 'similar': [for (var i = 0; i < 9; i++) movie(200 + i, 'Zelfde $i')]});
    await tester.pumpWidget(tvApp(const DetailScreen(77)));
    await tester.settle();
    for (var i = 0; i < 12 && !focused().startsWith('Zelfde'); i++) {
      await tester.key(down);
      expect(focused(), isNot('NONE'));
    }
    expect(focused(), 'Zelfde 0');
    await tester.key(right);
    await tester.key(right);
    await tester.key(up);
    expect(focused(), isNot(startsWith('Zelfde')));
    await tester.key(down);
    expect(focused(), 'Zelfde 2'); // on where it was
  });

  group('the player', () {
    screenTest('left and right keep seeking, press after press', tv: true, (tester, server) async {
      await play(tester, server);
      engine.at(600);
      await hideControls(tester);
      for (var i = 0; i < 4; i++) {
        await tester.sendKeyEvent(right);
        await tester.pump(const Duration(milliseconds: 100));
      }
      await tester.pump(const Duration(milliseconds: 600));
      expect(engine.seeks, [640]);
      engine.at(640);
      await tester.sendKeyEvent(left); // the bar has the focus and still seeks
      await tester.pump(const Duration(milliseconds: 600));
      expect(engine.seeks.last, 630);
    });

    screenTest('holding goes faster and jumps on letting go', tv: true, (tester, server) async {
      await play(tester, server);
      engine.at(100);
      await hideControls(tester);
      await tester.sendKeyDownEvent(right);
      await tester.pump();
      for (var i = 0; i < 10; i++) {
        await tester.sendKeyRepeatEvent(right);
        await tester.pump(const Duration(milliseconds: 50));
      }
      expect(engine.seeks, isEmpty);
      await tester.sendKeyUpEvent(right);
      await tester.pump();
      expect(engine.seeks.single, greaterThan(250));
    });

    screenTest('OK pauses from the first moment, and with the buttons hidden', tv: true, (tester, server) async {
      await play(tester, server);
      await tester.sendKeyEvent(ok);
      await tester.settle();
      expect(engine.isPlaying, isFalse);
      await tester.sendKeyEvent(ok);
      await tester.settle();
      expect(engine.isPlaying, isTrue);
      await hideControls(tester);
      await tester.sendKeyEvent(ok);
      await tester.settle();
      expect(engine.isPlaying, isFalse);
    });

    screenTest('play means play and pause means pause', tv: true, (tester, server) async {
      await play(tester, server);
      await tester.sendKeyEvent(LogicalKeyboardKey.mediaPlay);
      await tester.pump();
      expect(engine.isPlaying, isTrue);
      await tester.sendKeyEvent(LogicalKeyboardKey.mediaPause);
      await tester.sendKeyEvent(LogicalKeyboardKey.mediaPause);
      await tester.pump();
      expect(engine.isPlaying, isFalse);
    });

    screenTest('the next-episode card: right goes to "Aftiteling kijken"', tv: true, (tester, server) async {
      await play(tester, server, markers: {'credits': {'start': 1100, 'end': 1200}});
      engine.at(1000);
      await hideControls(tester);
      engine.at(1101);
      await tester.settle(700);
      expect(find.text('Aftiteling kijken'), findsOneWidget);
      await tester.sendKeyEvent(right);
      await tester.settle(300);
      expect(focused(), 'Aftiteling kijken');
      expect(engine.seeks, isEmpty);
      await tester.sendKeyEvent(ok);
      await tester.settle(300);
      expect(find.text('Aftiteling kijken'), findsNothing);
    });

    screenTest('back and up put the buttons away first; back again leaves', tv: true, (tester, server) async {
      Phone.onWifi = () async => true;
      PlayerScreen.engine = () => engine = FakeEngine();
      server.on('GET /api/titles/7', (_) => show(7));
      server.on('POST /api/play', (c) => {'fileId': 101, 'mode': 'direct', 'url': '/f', 'duration': 1200});
      late BuildContext context;
      await tester.pumpWidget(tvApp(Builder(builder: (c) {
        context = c;
        return const SizedBox();
      })));
      openPlayer(context, const PlayRequest(titleId: 7, episodeId: 1));
      await tester.settle();
      bool shown() => tester.widget<AnimatedOpacity>(find.ancestor(of: find.byIcon(Icons.tune_rounded), matching: find.byType(AnimatedOpacity)).first).opacity == 1;
      expect(shown(), isTrue);
      await tester.key(up);
      expect(FocusManager.instance.primaryFocus!.debugLabel, 'time-bar');
      await tester.key(up);
      expect(shown(), isFalse);
      await tester.key(down);
      expect(shown(), isTrue);
      await tester.binding.handlePopRoute();
      await tester.settle();
      expect(shown(), isFalse);
      expect(find.byType(PlayerScreen), findsOneWidget);
      await tester.binding.handlePopRoute();
      await tester.settle(1000);
      expect(find.byType(PlayerScreen), findsNothing);
      // Paused, the buttons stay; then back leaves at once.
      openPlayer(context, const PlayRequest(titleId: 7, episodeId: 1));
      await tester.settle();
      await tester.key(ok);
      await tester.pump(const Duration(seconds: 6));
      expect(shown(), isTrue);
      await tester.binding.handlePopRoute();
      await tester.settle(1000);
      expect(find.byType(PlayerScreen), findsNothing);
    });

    screenTest('after the intro the arrows and OK work the picture again', tv: true, (tester, server) async {
      await play(tester, server, markers: {'intro': {'start': 10, 'end': 60}});
      await hideControls(tester);
      engine.at(12);
      await tester.settle(500);
      expect(focused(), 'Intro overslaan');
      engine.at(70);
      await tester.settle(500);
      await tester.sendKeyEvent(ok);
      await tester.settle(300);
      expect(engine.isPlaying, isFalse);
    });

    screenTest('a lost connection says so, and offers another try in the end', tv: true, (tester, server) async {
      await play(tester, server);
      engine.at(600);
      server.online = false;
      engine.end();
      await tester.pump();
      expect(find.text('Verbinding herstellen…'), findsOneWidget);
      await tester.pump(const Duration(seconds: 1));
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(seconds: 31));
      }
      expect(find.text('Opnieuw proberen'), findsOneWidget);
      server.online = true;
      await tester.sendKeyEvent(ok);
      await tester.settle();
      expect(engine.opened.last.start, 600);
      expect(find.text('Opnieuw proberen'), findsNothing);
    });
  });
}
