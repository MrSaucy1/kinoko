import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko/core/theme.dart';
import 'package:kinoko/screens/home.dart';
import 'package:kinoko/widgets/common.dart';

import 'support/harness.dart';

void main() {
  screenTest('a filter without titles keeps the filter pills, so there is a way back', (tester, server) async {
    server.on('GET /api/home', (c) => c.query['kind'] == 'show' ? {'hero': [], 'rows': [], 'genres': [], 'empty': true} : homeRows());
    await tester.pumpWidget(app(const HomeScreen()));
    await tester.settle();
    await tester.ensureVisible(find.widgetWithText(Pill, 'Series'));
    await tester.tap(find.widgetWithText(Pill, 'Series'));
    await tester.settle();
    expect(find.text('Hier staat nog niets'), findsNothing);
    expect(find.textContaining('nog geen series'), findsOneWidget);
    await tester.tap(find.widgetWithText(Pill, 'Alles'));
    await tester.settle();
    expect(find.text('Rij 0'), findsOneWidget);
  });

  screenTest('an empty server still explains how to add a library, and Vernieuwen works', (tester, server) async {
    var empty = true;
    server.on('GET /api/home', (_) => empty ? {'hero': [], 'rows': [], 'genres': [], 'empty': true} : homeRows());
    await tester.pumpWidget(app(const HomeScreen()));
    await tester.settle();
    expect(find.text('Hier staat nog niets'), findsOneWidget);
    empty = false;
    await tester.tap(find.text('Vernieuwen'));
    await tester.settle();
    expect(tester.takeException(), isNull);
    expect(find.text('Rij 0'), findsOneWidget);
  });

  testWidgets('the tv theme builds and its text is larger', (tester) async {
    double size(ThemeData t) => t.textTheme.bodyMedium?.fontSize ?? 14;
    expect(size(K.theme(tv: true)), greaterThan(size(K.theme(tv: false))));
    await tester.pumpWidget(MaterialApp(theme: K.theme(tv: true), home: const Text('x')));
    expect(tester.takeException(), isNull);
  });
}
