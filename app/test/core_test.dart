import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kinoko/core/api.dart';

import 'support/harness.dart';

/// The session in packages/kinoko_core, tested from here because CI runs these tests.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(signIn);

  test('a refusal that belongs to the session before does not end this one', () async {
    final gate = Completer<void>();
    await http.runWithClient(() async {
      final late = api.get('/api/home').then<Object?>((_) => null, onError: (Object e) => e);
      await Future<void>.delayed(Duration.zero);
      api.token = 'new';
      gate.complete();
      expect((await late as ApiException).status, 401);
      expect(api.signedIn, isTrue);
    }, () => MockClient((_) async {
          await gate.future;
          return http.Response(jsonEncode({'error': 'Niet ingelogd.'}), 401);
        }));
  });

  test('a refusal of this session does end it', () async {
    await http.runWithClient(() async {
      await expectLater(api.get('/api/home'), throwsA(isA<ApiException>()));
      expect(api.signedIn, isFalse);
    }, () => MockClient((_) async => http.Response('{}', 401)));
  });

  test('signing out does not wait for a server that is not there, but does tell it', () async {
    final sent = <String>[];
    await http.runWithClient(() async {
      await api.logout().timeout(const Duration(seconds: 1));
      expect(api.signedIn, isFalse);
      await Future<void>.delayed(Duration.zero);
      expect(sent, ['/api/auth/logout x']);
    }, () => MockClient((q) {
          sent.add('${q.url.path} ${q.headers['authorization']?.split(' ').last}');
          return Completer<http.Response>().future;
        }));
  });
}
