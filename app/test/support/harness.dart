import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kinoko/core/api.dart';
import 'package:kinoko/core/theme.dart';
import 'package:kinoko/services/player_prefs.dart';
import 'package:kinoko/services/progress.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// A Kinoko server made of closures: a test sets the answers it needs.
class FakeServer {
  final calls = <FakeCall>[];
  final routes = <String, Object? Function(FakeCall)>{};
  bool online = true;

  void on(String route, Object? Function(FakeCall) answer) => routes[route] = answer;
  List<FakeCall> to(String route) => calls.where((c) => '${c.method} ${c.path}' == route).toList();

  http.Client client() => MockClient((q) async {
        if (!online) throw const SocketException('no network');
        final call = FakeCall(q.method, q.url.path, q.url.queryParameters, q.body.isEmpty ? const {} : jsonDecode(q.body) as Json);
        calls.add(call);
        final r = routes['${q.method} ${q.url.path}'];
        Object? body = r == null ? const <String, dynamic>{} : r(call);
        var status = 200;
        if (body is FakeError) {
          status = body.status;
          body = {'error': body.message};
        }
        return http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json; charset=utf-8'});
      });
}

class FakeCall {
  final String method, path;
  final Map<String, String> query;
  final Json body;
  FakeCall(this.method, this.path, this.query, this.body);
  @override
  String toString() => '$method $path $query $body';
}

class FakeError {
  final int status;
  final String message;
  FakeError(this.status, this.message);
}

Json movie(int id, String title, {Json extra = const {}}) =>
    {'id': id, 'kind': 'movie', 'title': title, 'year': 2020, 'rating': 7.1, 'runtime': 100, 'genres': ['Drama'], 'overview': 'x', 'poster': null, 'backdrop': null, 'trailer': null, ...extra};

Json version(int fileId, {List<Json> audio = const [], List<String> qualities = const ['original', '1080', '720', '480', '360'], String server = 'Thuis'}) => {
      'fileId': fileId, 'best': true, 'server': {'id': 0, 'name': server, 'local': true}, 'resolution': '1080p', 'height': 1080, 'bitrate': 8000000, 'size': 4000000000,
      'vcodec': 'hevc', 'hdr': true, 'container': 'mkv', 'audio': audio, 'qualities': qualities, //
    };

Json show(int id, {int episodes = 3, List<Json> audio = const [], Json? prefs, Map<int, List<String>> qualities = const {}}) => {
      ...movie(id, 'Serie'), 'kind': 'show', 'prefs': prefs ?? {'audioLang': '', 'subLang': ''}, 'nextUp': {'episodeId': 1}, 'cast': [], 'extras': [], 'similar': [], 'collections': [],
      'seasons': [
        {
          'season': 1,
          'episodes': [
            for (var e = 1; e <= episodes; e++)
              {'id': e, 'season': 1, 'episode': e, 'name': 'Afl $e', 'overview': '', 'duration': 1200, 'versions': [version(100 + e, audio: audio, qualities: qualities[e] ?? const ['original', '1080', '720', '480', '360'])]},
          ],
        }
      ], //
    };

Json homeRows({List<Json>? hero, int rows = 4}) => {
      'hero': hero ?? [movie(1, 'Een'), movie(2, 'Twee')],
      'rows': [
        for (var r = 0; r < rows; r++) {'id': 'r$r', 'title': 'Rij $r', 'items': [for (var i = 0; i < 12; i++) movie(r * 20 + i + 10, 'T$r-$i')]},
      ],
      'genres': ['Drama'], 'empty': false, //
    };

Future<void> signIn({Map<String, Object> prefs = const {}}) async {
  SharedPreferences.setMockInitialValues({'server_url': 'http://k.test:8096', 'token': 'x', 'user': '{"id":1,"name":"Test"}', 'intro_seen': true, ...prefs});
  await api.load();
  Progress.instance.reset();
  PlayerPrefs.instance.reset();
}

bool _fonts = false;
Future<void> loadFonts() async {
  if (_fonts) return;
  _fonts = true;
  // The real letters, so widths mean something.
  Future<ByteData> read(String path) async => ByteData.sublistView(File(path).readAsBytesSync());
  await (FontLoader(K.font)..addFont(read('../packages/kinoko_core/fonts/archivo.ttf'))).load();
  // Part of every Flutter SDK.
  final root = Platform.environment['FLUTTER_ROOT'];
  final icons = '${root ?? File(Platform.resolvedExecutable).parent.parent.parent.parent.path}/bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf';
  if (File(icons).existsSync()) await (FontLoader('MaterialIcons')..addFont(read(icons))).load();
}

/// A widget test signed in to [FakeServer], on a screen of [size].
void screenTest(String name, Future<void> Function(WidgetTester, FakeServer) body, {bool tv = false, Size? size, double textScale = 1}) {
  testWidgets(name, (tester) async {
    Device.isTv = tv;
    addTearDown(() => Device.isTv = false);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = size ?? (tv ? const Size(960, 540) : const Size(400, 800));
    addTearDown(tester.view.reset);
    tester.platformDispatcher.textScaleFactorTestValue = textScale;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await tester.runAsync(loadFonts);
    await signIn();
    final server = FakeServer();
    server.on('GET /api/home', (_) => homeRows());
    await http.runWithClient(() async {
      await body(tester, server);
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 3));
    }, server.client);
  });
}

Widget app(Widget child, {bool tv = false}) => MaterialApp(theme: K.theme(tv: tv), home: child is Scaffold ? child : Scaffold(body: child));

extension Settle on WidgetTester {
  /// Lets answers arrive and short animations finish (pumpAndSettle would wait for the hero).
  Future<void> settle([int ms = 500]) async {
    await pump();
    await pump(const Duration(milliseconds: 20));
    await pump(Duration(milliseconds: ms));
    await pump();
  }

  Future<void> key(LogicalKeyboardKey k) async {
    await sendKeyEvent(k);
    await settle(400);
  }
}

/// The texts inside whatever has focus, or what it is called; 'NONE' when only a scope has it.
String focused() {
  final n = FocusManager.instance.primaryFocus;
  final c = n?.context;
  if (c == null || n is FocusScopeNode) return 'NONE';
  final out = <String>[];
  void visit(Element e) {
    final w = e.widget;
    if (w is Text && w.data != null) out.add(w.data!);
    e.visitChildren(visit);
  }

  (c as Element).visitChildren(visit);
  // A card on a tv has its name below it, outside of what has the focus.
  if (out.isEmpty) {
    c.visitAncestorElements((e) {
      final label = e.widget is Semantics ? (e.widget as Semantics).properties.label : null;
      if (label != null) out.add(label);
      return label == null;
    });
  }
  return out.join('|');
}
