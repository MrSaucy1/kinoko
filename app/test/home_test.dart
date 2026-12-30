import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko/core/api.dart';
import 'package:kinoko/core/theme.dart';
import 'package:kinoko/screens/home.dart';
import 'package:kinoko/screens/library.dart';

import 'support/harness.dart';

void main() {
  screenTest('films, series and what to choose by', (tester, server) async {
    server.on('GET /api/browse/filters', (c) => {'genres': [{'name': 'Drama', 'count': 2}, {'name': 'Misdaad', 'count': 1}], 'years': [2021, 1994], 'resolutions': ['1080p', '720p']});
    server.on('GET /api/browse', (c) => c.query['kind'] == 'show' || c.query['genre'] == 'Misdaad' ? {'items': [], 'total': 0} : {'items': [movie(1, 'Een'), movie(2, 'Twee')], 'total': 2});
    await tester.pumpWidget(app(const LibraryScreen()));
    await tester.settle();
    expect(find.text('2 films'), findsOneWidget);
    await tester.tap(find.text('Genre'));
    await tester.settle();
    await tester.tap(find.text('Misdaad'));
    await tester.settle();
    expect(server.to('GET /api/browse').last.query, allOf(containsPair('kind', 'movie'), containsPair('genre', 'Misdaad')));
    expect(find.text('Niets met deze keuzes'), findsOneWidget);
    await tester.ensureVisible(find.text('Wissen'));
    await tester.tap(find.text('Wissen'));
    await tester.settle();
    expect(find.text('Een'), findsOneWidget);
    // Without titles there still is a way back.
    await tester.tap(find.text('Series'));
    await tester.settle();
    expect(find.textContaining('nog geen series'), findsOneWidget);
    await tester.tap(find.text('Films'));
    await tester.settle();
    expect(find.text('Een'), findsOneWidget);
  });

  screenTest('the big place is for where you were; that is not in the row below it too', (tester, server) async {
    Json going(int id, String title) => movie(id, title, extra: {'resume': {'position': 2940, 'duration': 6000}});
    server.on('GET /api/home', (_) => {'hero': [], 'rows': [{'id': 'continue', 'title': 'Verder kijken', 'style': 'wide', 'items': [going(1, 'Een'), going(2, 'Twee')]}, {'id': 'genre:x', 'title': 'Te weinig', 'items': [movie(3, 'Drie')]}], 'genres': [], 'empty': false});
    await tester.pumpWidget(app(const HomeScreen()));
    await tester.settle();
    expect(find.text('Een'), findsOneWidget);
    expect(find.text('Nog 51 min'), findsNWidgets(2));
    expect(find.text('Twee'), findsOneWidget);
    expect(find.text('Te weinig'), findsNothing);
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
