import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kinoko_core/about.dart';
import 'package:kinoko_core/api.dart';
import 'package:shared_preferences/shared_preferences.dart';

Future<void> show(WidgetTester tester, http.Response Function(http.Request) answer) => http.runWithClient(() async {
      SharedPreferences.setMockInitialValues({'server_url': 'http://k.test:8096', 'server_name': 'Thuis', 'token': 'x', 'user': '{"id":1}'});
      await api.load();
      await tester.pumpWidget(const MaterialApp(home: Scaffold(body: SingleChildScrollView(child: AboutKinoko()))));
      await tester.pumpAndSettle();
    }, () => MockClient((q) async => answer(q)));

void main() {
  testWidgets('says what the server uses, and not what it does not', (tester) async {
    await show(tester, (q) {
      expect(q.url.path, '/api/about');
      return http.Response(jsonEncode({
        'version': '0.2.0',
        'sources': [
          {'name': 'TMDB', 'url': 'https://t.example', 'used': false, 'text': 'niet'},
          {'name': 'Bron', 'url': 'https://b.example', 'used': true, 'text': 'Posters.'},
        ],
      }), 200);
    });
    expect(find.text('Thuis · versie 0.2.0'), findsOneWidget);
    expect(find.text('Bron'), findsOneWidget);
    expect(find.text('Posters.'), findsOneWidget);
    expect(find.text('TMDB'), findsNothing);
  });

  testWidgets('an older server without /api/about: the sources are named all the same', (tester) async {
    await show(tester, (_) => http.Response('{"error":"Niet gevonden."}', 404));
    expect(find.text('This product uses the TMDB API but is not endorsed or certified by TMDB.'), findsOneWidget);
    expect(find.text('OpenSubtitles'), findsOneWidget);
  });

  testWidgets('a request may take longer than the usual 25 seconds when asked', (tester) async {
    await http.runWithClient(() async {
      SharedPreferences.setMockInitialValues({'server_url': 'http://k.test:8096'});
      await api.load();
      final results = <String, String>{};
      unawaited(api.post('/a', const {}).then((_) => results['a'] = 'ok', onError: (Object e) => results['a'] = '$e'));
      unawaited(api.post('/b', const {}, timeout: const Duration(seconds: 60)).then((_) => results['b'] = 'ok', onError: (Object e) => results['b'] = '$e'));
      await tester.pump(const Duration(seconds: 26));
      await tester.pump(const Duration(seconds: 10));
      expect(results, {'a': 'De server reageert niet.', 'b': 'ok'});
    }, () => MockClient((_) => Future.delayed(const Duration(seconds: 30), () => http.Response('{}', 200))));
  });
}
