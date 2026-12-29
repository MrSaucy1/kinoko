import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/server_address.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  const table = {
    // At home: Kinoko's own port first.
    '192.168.1.5': ['http://192.168.1.5:8096', 'http://192.168.1.5', 'https://192.168.1.5'],
    ' nas ': ['http://nas:8096', 'http://nas', 'https://nas'],
    'nas.lan': ['http://nas.lan:8096', 'http://nas.lan', 'https://nas.lan'],
    'kinoko.home.arpa': ['http://kinoko.home.arpa:8096', 'http://kinoko.home.arpa', 'https://kinoko.home.arpa'],
    'localhost': ['http://localhost:8096', 'http://localhost', 'https://localhost'],
    // A port that was typed stays.
    'nas.lan:8096': ['http://nas.lan:8096', 'https://nas.lan:8096'],
    '192.168.1.5:9000': ['http://192.168.1.5:9000', 'https://192.168.1.5:9000'],
    'nas.lan:80': ['http://nas.lan'],
    'nas.lan:443': ['https://nas.lan'],
    'http://192.168.1.10:80': ['http://192.168.1.10'],
    'https://kinoko.example.org:443/': ['https://kinoko.example.org'],
    'https://kinoko.example.org:8443': ['https://kinoko.example.org:8443'],
    'kinoko.example.org:8096': ['https://kinoko.example.org:8096', 'http://kinoko.example.org:8096'],
    // So does a scheme.
    'http://media.example.org': ['http://media.example.org', 'http://media.example.org:8096'],
    'https://nas.lan': ['https://nas.lan'],
    'HTTP://NAS:8096': ['http://nas:8096'],
    // On the internet: encrypted, unless somebody asks otherwise.
    'kinoko.example.org': ['https://kinoko.example.org'],
    'Kinoko.Example.org//': ['https://kinoko.example.org'],
    // Below a path, and an address copied from the browser.
    'http://nas.lan/kinoko/': ['http://nas.lan/kinoko', 'http://nas.lan:8096/kinoko', 'http://nas.lan', 'http://nas.lan:8096'],
    'example.org/kinoko': ['https://example.org/kinoko', 'https://example.org'],
    'http://nas:8096/login?next=1#x': ['http://nas:8096/login', 'http://nas:8096'],
    // IPv6, with and without brackets.
    '[fd00::5]:8096': ['http://[fd00::5]:8096', 'https://[fd00::5]:8096'],
    'fd00::5': ['http://[fd00::5]:8096', 'http://[fd00::5]', 'https://[fd00::5]'],
    'http://[fd00::5]': ['http://[fd00::5]', 'http://[fd00::5]:8096'],
    // No address.
    '': <String>[],
    'http://': <String>[],
    'mijn server': <String>[],
    'ftp://nas': <String>[],
    'nas:99999': <String>[],
    'nas:abc': <String>[],
  };
  for (final MapEntry(key: input, value: want) in table.entries) {
    test('"$input"', () {
      expect(serverAddresses(input), want);
      expect(Session.cleanUrl(input), want.isEmpty ? '' : want.first);
    });
  }

  group('connect', () {
    setUp(() async {
      SharedPreferences.setMockInitialValues({});
      await api.load();
    });
    http.Response kinoko([Map<String, Object> more = const {}]) => http.Response(jsonEncode({'product': 'kinoko', 'name': 'Thuis', ...more}), 200);

    test('keeps the address that answers', () async {
      await api.connect('nas.lan', client: MockClient((r) async => r.url.port == 80 ? kinoko() : throw http.ClientException('dicht')));
      expect([api.serverUrl, api.serverName], ['http://nas.lan', 'Thuis']);
      expect(api.wsUrl('/ws'), 'ws://nas.lan/ws');
    });
    test('prefers the best guess when several answer', () async {
      await api.connect('nas.lan', client: MockClient((r) async {
        if (r.url.port == 8096) await Future<void>.delayed(const Duration(milliseconds: 100));
        return kinoko();
      }));
      expect(api.serverUrl, 'http://nas.lan:8096');
    });
    test('does not wait for a silent address once another one answered', () async {
      final watch = Stopwatch()..start();
      await api.connect('nas.lan', client: MockClient((r) => r.url.scheme == 'https' ? Future.value(kinoko()) : Completer<http.Response>().future));
      expect(api.serverUrl, 'https://nas.lan');
      expect(watch.elapsed, lessThan(const Duration(seconds: 5)));
    });
    test('something else on the first port does not stop the search', () async {
      await api.connect('nas.lan', client: MockClient((r) async => r.url.port == 8096 ? http.Response('<html>', 200) : kinoko()));
      expect(api.serverUrl, 'http://nas.lan');
    });
    test('says what is wrong', () async {
      Future<String> error(String input, http.Client client) async {
        try {
          await api.connect(input, client: client);
          return '';
        } on ApiException catch (e) {
          return e.message;
        }
      }

      final closed = MockClient((_) async => throw http.ClientException('dicht'));
      expect(await error('nas.lan', closed), 'Kan de server niet bereiken. Controleer het adres en je verbinding.');
      expect(await error('kinoko.example.org', closed), contains('http://'));
      expect(await error('nas.lan', MockClient((_) async => http.Response('hoi', 200))), contains('geen Kinoko-server'));
      expect(await error('mijn server', closed), contains('geen geldig adres'));
      expect(await error('nas.lan', MockClient((_) async => kinoko({'needsSetup': true}))), contains('http://nas.lan:8096'));
      expect(api.serverUrl, '');
    });
  });
}
