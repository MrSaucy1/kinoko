import 'package:flutter/foundation.dart';
import 'package:kinoko_core/api.dart';

import 'models.dart';

/// Reads something from the music library. Every fresh answer also says which
/// songs the user likes; that is noted here, once, and never again from JSON
/// that a screen happens to redraw.
Future<Json> musicGet(String path) async {
  final mark = Likes.instance.mark;
  final j = await api.get(path);
  Likes.instance.learn(j, since: mark);
  return j;
}

/// The server hands out at most 200 items at a time; this walks all pages.
Future<List<Json>> musicGetAll(String path, {int max = 10000}) async {
  final out = <Json>[];
  while (out.length < max) {
    final d = await musicGet('$path${path.contains('?') ? '&' : '?'}limit=200&offset=${out.length}');
    final page = listOf(d['items']);
    out.addAll(page);
    final total = (d['total'] as num?)?.toInt();
    if (page.isEmpty || (total != null ? out.length >= total : page.length < 200)) break;
  }
  return out;
}

/// A list of anything; empty when the server sent something else.
List<Object?> listOf2(Object? v) => v is List ? v : const [];

/// Goes up when a playlist was made, changed or removed, so lists of them are read again.
final playlistsChanged = ValueNotifier<int>(0);
