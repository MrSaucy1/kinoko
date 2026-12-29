import 'dart:io';

import 'package:flutter/services.dart';
import 'package:kinoko_core/home_widget.dart';
import 'package:path_provider/path_provider.dart';

import '../core/api.dart';

const _tv = MethodChannel('kinoko/tvhome');

/// What the device's own home screen shows of Kinoko: a widget on a phone, two
/// rows on Android TV. [home] is the server's unfiltered answer for Home.
Future<void> feedHomeRows(Json home) => Device.isTv ? _feedTv(home) : _feedWidget(home);

/// After signing out: nothing of the previous viewer stays behind.
Future<void> clearHomeRows() async {
  if (Device.isTv) return _sendTv(const [], const []);
  await HomeWidget.update(const {'title': '', 'subtitle': '', 'cover': ''});
}

List<Json> _row(Json home, String id) => listOf(listOf(home['rows']).where((r) => r['id'] == id).firstOrNull?['items']);

Future<void> _feedTv(Json home) {
  List<Json> cards(String id) => [
        for (final c in _row(home, id).take(12))
          {
            'id': '${c['id']}',
            'title': c['title'].toString(),
            'subtitle': (c['resume'] as Json?)?['episodeId'] != null ? 'S${(c['resume'] as Json)['season']} · A${(c['resume'] as Json)['episode']}' : (c['year']?.toString() ?? ''),
            'poster': api.abs(c['poster']) ?? '',
          },
      ];
  return _sendTv(cards('continue'), cards('recent'));
}

Future<void> _sendTv(List<Json> watching, List<Json> recent) async {
  try {
    await _tv.invokeMethod<void>('update', {'continue': watching, 'recent': recent});
  } catch (_) {
    // Not a TV with a home-screen provider: nothing to fill.
  }
}

/// The widget shows what the "Verder kijken" row starts with.
Future<void> _feedWidget(Json home) async {
  try {
    final c = _row(home, 'continue').firstOrNull;
    if (c == null) return clearHomeRows();
    final r = c['resume'] as Json?;
    final sub = r != null && r['episodeId'] != null ? 'S${r['season']} · A${r['episode']} — verder kijken' : 'Verder kijken';
    final poster = api.abs(c['poster'] ?? c['backdrop']);
    final dir = await getApplicationCacheDirectory();
    final cover = await HomeWidget.picture(poster, File('${dir.path}/widget-${c['id']}.img'));
    if (!api.signedIn) return;
    await HomeWidget.update({'title': c['title'].toString(), 'subtitle': sub, 'cover': cover});
  } catch (_) {
    // The widget is a convenience; home works without it.
  }
}
