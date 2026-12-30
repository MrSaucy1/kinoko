import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';

double contrast(Color a, Color b) {
  final x = a.computeLuminance(), y = b.computeLuminance();
  return ((x > y ? x : y) + .05) / ((x > y ? y : x) + .05);
}

ByteData pixels(List<int> rgb) => ByteData.sublistView(Uint8List.fromList([for (var i = 0; i < 64; i++) ...[...rgb, 255]]));

Future<void> prefs([Map<String, Object> kept = const {}]) async {
  SharedPreferences.setMockInitialValues(kept);
  await api.load();
}

Widget page(Widget child) => MaterialApp(theme: K.theme(tv: false), home: Scaffold(body: child));

void main() {
  test('text can be read on everything it stands on (WCAG AA)', () {
    for (final on in [K.bg, K.surface, K.surface2]) {
      for (final c in [K.text, K.muted, K.faint, K.orchid, K.ok, K.warn, K.bad]) {
        expect(contrast(c, on), greaterThanOrEqualTo(4.5), reason: '$c on $on');
      }
      expect(contrast(K.line, on), greaterThanOrEqualTo(3));
    }
    for (final c in [K.text, K.muted, K.orchid, K.bad]) {
      expect(contrast(c, K.surface3), greaterThanOrEqualTo(4.5));
      expect(contrast(c, K.violetTint), greaterThanOrEqualTo(4.5));
    }
    expect(contrast(Colors.white, K.violet), greaterThanOrEqualTo(4.5));
    expect(contrast(K.violet, K.bg), greaterThanOrEqualTo(3));
  });

  test('whatever the poster, small text stays readable on its tint', () {
    for (final rgb in [[255, 0, 0], [0, 255, 0], [20, 20, 255], [255, 255, 0], [250, 250, 250], [0, 0, 0], [230, 120, 200], [10, 60, 70]]) {
      final c = KTint.average(pixels(rgb));
      for (final (light, least) in [(KTint.page, 5.5), (KTint.album, 4.5)]) {
        final tint = KTint.dark(c, light);
        expect(tint.computeLuminance(), lessThanOrEqualTo(light + .002));
        expect(contrast(K.muted, tint), greaterThanOrEqualTo(least), reason: '$rgb');
      }
      expect(contrast(Colors.white, KTint.dark(c, KTint.player)), greaterThanOrEqualTo(7));
    }
    // The colourful part decides, not the grey around it.
    final mixed = ByteData.sublistView(Uint8List.fromList([for (var i = 0; i < 40; i++) ...(i.isEven ? [120, 120, 120, 255] : [20, 40, 200, 255])]));
    expect(HSLColor.fromColor(KTint.average(mixed)).hue, closeTo(233, 12));
  });

  test('springs begin and end where they should', () {
    for (final c in [KMotion.spring, KMotion.soft, KMotion.loose]) {
      expect(c.transform(0), 0);
      expect(c.transform(1), 1);
      expect(c.transform(.98), closeTo(1, .02));
    }
    double most(Curve c) => [for (var i = 0; i <= 100; i++) c.transform(i / 100)].reduce((a, b) => a > b ? a : b);
    expect(most(KMotion.spring), inInclusiveRange(1.03, 1.08));
    expect(most(KMotion.soft), lessThan(1.01));
    expect(most(KMotion.loose), inInclusiveRange(1.15, 1.25));
  });

  group('how much moves', () {
    void measure(int slow, int fine) {
      for (var i = 0; i < slow + fine; i++) {
        Motion.instance.record(Duration(milliseconds: i < slow ? 30 : 10));
      }
    }

    testWidgets('a slow device gets the simple movements, and keeps them for this version', (tester) async {
      await prefs();
      Motion.instance.start('1.0');
      measure(48, 191);
      expect(Motion.instance.level, MotionLevel.full); // not decided yet
      measure(1, 0);
      expect(Motion.instance.level, MotionLevel.simple); // 49 of 240
      measure(0, 500);
      expect(Motion.instance.level, MotionLevel.simple);
      Motion.instance.start('1.0');
      expect(Motion.instance.level, MotionLevel.simple);
      Motion.instance.start('1.1');
      expect(Motion.instance.level, MotionLevel.full);
      measure(48, 192);
      expect(Motion.instance.level, MotionLevel.full); // 48 is just 20%
    });

    testWidgets('a choice goes first, and the system before that', (tester) async {
      await prefs({'motion': 'simple'});
      Motion.instance.start('1.0');
      expect(Motion.instance.level, MotionLevel.simple);
      late BuildContext context;
      await tester.pumpWidget(MotionScope(child: page(Builder(builder: (c) {
        context = c;
        Motion.of(c);
        return const SizedBox();
      }))));
      Motion.instance.choose(MotionChoice.full);
      await tester.pump();
      expect(K.dur(context, KMotion.base), KMotion.base);
      tester.platformDispatcher.accessibilityFeaturesTestValue = const FakeAccessibilityFeatures(disableAnimations: true);
      addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
      await tester.pump();
      expect(K.dur(context, KMotion.base), Duration.zero);
      Motion.instance.choose(MotionChoice.auto);
    });
  });

  testWidgets('everything to press is at least 48 high', (tester) async {
    await tester.pumpWidget(page(Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
      KButton('Knop', onTap: () {}),
      KButton('Stil', quiet: true, onTap: () {}),
      Pill('Keuze', onTap: () {}),
      RoundIcon(Icons.close, tooltip: 'Sluiten', onTap: () {}),
      KSwitchRow('Aan', value: true, onChanged: (_) {}),
      KTabs(const ['A', 'B'], index: 0, onChanged: (_) {}),
      KNavBar(const [('Home', Icons.home), ('Zoeken', Icons.search)], index: 0, onChanged: (_) {}),
    ])));
    for (final e in find.byType(Tappable).evaluate()) {
      expect(e.size!.height, greaterThanOrEqualTo(48), reason: '${e.widget}');
    }
    final handle = tester.ensureSemantics();
    await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
    await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
    handle.dispose();
  });

  testWidgets('asking for a name: enter, the button, or nothing', (tester) async {
    late BuildContext context;
    await tester.pumpWidget(page(Builder(builder: (c) {
      context = c;
      return const SizedBox();
    })));
    Future<String?> ask() => askDialog(context, title: 'Nieuwe lijst', label: 'Naam', value: 'Oud', ok: 'Maken');
    var got = ask();
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'Een');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expect(await got, 'Een');
    got = ask();
    await tester.pumpAndSettle();
    await tester.tap(find.text('Maken'));
    await tester.pumpAndSettle();
    expect(await got, 'Oud');
    got = ask();
    await tester.pumpAndSettle();
    await tester.tap(find.text('Annuleren'));
    await tester.pumpAndSettle();
    expect(await got, isNull);
  });

  testWidgets('one white line for all, that ends around what has the focus', (tester) async {
    FocusManager.instance.highlightStrategy = FocusHighlightStrategy.alwaysTraditional;
    addTearDown(() => FocusManager.instance.highlightStrategy = FocusHighlightStrategy.automatic);
    await tester.pumpWidget(page(FocusRingArea(
      child: Row(children: [
        for (var i = 0; i < 3; i++) Padding(padding: const EdgeInsets.all(20), child: Tappable(autofocus: i == 0, onTap: () {}, child: const SizedBox(width: 60, height: 90))),
        KButton('Knop', onTap: () {}),
      ]),
    )));
    await tester.pumpAndSettle();
    final paper = find.descendant(of: find.byType(FocusRingArea), matching: find.byWidgetPredicate((w) => w is CustomPaint && w.key != null));
    RRect line(double left) => RRect.fromRectAndRadius(Rect.fromLTWH(left, 20, 60, 90).inflate(4.5), const Radius.circular(8.5));
    expect(paper, paints..rrect(rrect: line(20), strokeWidth: 3));
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 40));
    expect(paper, isNot(paints..rrect(rrect: line(120)))); // on its way
    await tester.pumpAndSettle();
    expect(paper, paints..rrect(rrect: line(120)));
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.pumpAndSettle();
    expect(paper, paintsNothing); // the button shows it itself
  });
}
