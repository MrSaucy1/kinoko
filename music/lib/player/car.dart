import 'package:audio_service/audio_service.dart';
import 'package:flutter/foundation.dart';
import 'package:kinoko_core/api.dart';

import '../data/downloads.dart';
import '../data/library.dart';
import '../data/models.dart';

/// The tree Android Auto browses. A car shows at most four tabs, so liked and
/// downloaded music is found under Home.
///
/// Ids: "home", "playlists", "albums", "artists", "likes", "downloads",
/// "albums@B" (a letter), "album:12", "artist:5", "playlist:3", "dl:album:12".
/// A playable track is "`context`|`trackId`", so playing it queues the rest of
/// where it came from.
class CarLibrary {
  static const _roots = [('home', 'Home'), ('playlists', 'Playlists'), ('albums', 'Albums'), ('artists', 'Artiesten')];

  /// From this many on, a list is split up by first letter.
  static const _split = 150;

  /// The lists as last shown: what is tapped is exactly what plays.
  final _shown = <String, List<Track>>{};
  final _whole = <String, ({DateTime at, List<Json> items})>{};

  void clear() {
    _shown.clear();
    _whole.clear();
  }

  /// The car does not fetch pictures from the network itself; it asks this
  /// app's CoverProvider for them.
  static Uri? art(String? path) {
    if (path == null || path.isEmpty) return null;
    final u = Uri.tryParse(path);
    if (u == null) return null;
    if (defaultTargetPlatform != TargetPlatform.android || !path.startsWith('/api/music/cover/')) return Uri.tryParse(api.abs(path)!);
    return Uri(scheme: 'content', host: 'nl.kinoko.music.covers', path: u.path, query: u.hasQuery ? u.query : null);
  }

  static MediaItem _folder(String id, String title, {String? subtitle, String? cover}) => MediaItem(id: id, title: title, artist: subtitle, playable: false, artUri: art(cover));
  MediaItem playable(String context, Track t) => t.toMediaItem().copyWith(id: '$context|${t.id}', playable: true, artUri: art(t.cover));
  List<MediaItem> _tracks(String context, List<Track> list) {
    _shown.remove(context);
    _shown[context] = list;
    if (_shown.length > 40) _shown.remove(_shown.keys.first);
    return [for (final t in list) playable(context, t)];
  }

  /// What plays for a "`context`|`trackId`": the list and the place in it.
  Future<(List<Track>, int)?> find(String mediaId) async {
    final cut = mediaId.lastIndexOf('|');
    if (cut < 0) return null;
    final context = mediaId.substring(0, cut), id = int.tryParse(mediaId.substring(cut + 1));
    (List<Track>, int)? pick(List<Track> list) {
      final at = list.indexWhere((t) => t.id == id);
      return at < 0 ? null : (list, at);
    }

    return pick(_shown[context] ?? const []) ?? pick(await tracksOfContext(context));
  }

  Future<List<Track>> tracksOfContext(String context) async {
    final parts = context.split(':'), dl = MusicDownloads.instance;
    switch (parts.first) {
      case 'album':
        return tracksOf((await musicGet('/api/music/albums/${parts[1]}'))['items']);
      case 'playlist':
        return tracksOf((await musicGet('/api/music/playlists/${parts[1]}'))['items']);
      case 'artist':
        return tracksOf((await musicGet('/api/music/artists/${parts[1]}'))['topTracks']);
      case 'likes':
        return tracksOf(await musicGetAll('/api/music/likes', max: 2000));
      case 'recent':
        final seen = <int>{};
        return [for (final t in tracksOf((await musicGet('/api/music/history?limit=50'))['items'])) if (seen.add(t.id)) t];
      case 'search':
        return tracksOf((await musicGet('/api/music/search?q=${Uri.encodeQueryComponent(parts.sublist(1).join(':'))}'))['tracks']);
      case 'downloads':
        return dl.allTracks;
      case 'dl':
        for (final c in dl.collections) {
          if (c['kind'] == parts[1] && '${c['id']}' == parts[2]) return dl.tracksOfCollection(c);
        }
        return const [];
      default:
        return const [];
    }
  }

  static MediaItem _album(Json a, {bool year = false}) => _folder('album:${a['id']}', a['title'].toString(), subtitle: (year ? a['year'] : a['artist'])?.toString(), cover: a['cover'] as String?);
  static MediaItem _artist(Json a) => _folder('artist:${a['id']}', a['name'].toString(), cover: a['image'] as String?);

  /// All albums or artists, kept for a few minutes so stepping through letters is quick.
  Future<List<Json>> _all(String path) async {
    final have = _whole[path];
    if (have != null && DateTime.now().difference(have.at) < const Duration(minutes: 5)) return have.items;
    final items = await musicGetAll(path);
    _whole[path] = (at: DateTime.now(), items: items);
    return items;
  }

  static String _letter(String name) {
    final c = name.trim().isEmpty ? '#' : name.trim()[0].toUpperCase();
    return RegExp(r'[A-Z]').hasMatch(c) ? c : '#';
  }

  Future<List<MediaItem>> _library(String node, String path, String Function(Json) name, MediaItem Function(Json) item) async {
    final cut = node.indexOf('@'), items = await _all(path);
    if (cut >= 0) return [for (final a in items) if (_letter(name(a)) == node.substring(cut + 1)) item(a)];
    if (items.length <= _split) return [for (final a in items) item(a)];
    final counts = <String, int>{};
    for (final a in items) {
      counts.update(_letter(name(a)), (n) => n + 1, ifAbsent: () => 1);
    }
    return [for (final l in counts.keys.toList()..sort()) _folder('$node@$l', l, subtitle: '${counts[l]}')];
  }

  List<MediaItem> _downloads() {
    final dl = MusicDownloads.instance;
    return [
      for (final c in dl.collections)
        if (dl.tracksOfCollection(c).isNotEmpty) _folder('dl:${c['kind']}:${c['id']}', (c['name'] ?? '').toString(), subtitle: '${dl.tracksOfCollection(c).length} nummers', cover: c['cover'] as String?),
      ..._tracks('downloads', dl.allTracks),
    ];
  }

  Future<List<MediaItem>> children(String id, {Track? current}) async {
    if (!api.signedIn) return const [];
    if (id == AudioService.browsableRootId) return [for (final (id, title) in _roots) _folder(id, title)];
    if (id == AudioService.recentRootId) return current == null ? const [] : [playable('recent', current)];
    final offline = MusicDownloads.instance.count > 0;
    try {
      switch (id.split(RegExp('[:@]')).first) {
        case 'home':
          final recent = await tracksOfContext('recent');
          final albums = listOf((await musicGet('/api/music/albums?sort=recent&limit=20'))['items']);
          return [
            _folder('likes', 'Gelikete nummers'),
            if (offline) _folder('downloads', 'Downloads', subtitle: 'Ook zonder verbinding'),
            ..._tracks('recent', recent.take(15).toList()),
            for (final a in albums) _album(a),
          ];
        case 'playlists':
          return [for (final p in listOf((await musicGet('/api/music/playlists'))['items'])) _folder('playlist:${p['id']}', p['name'].toString(), subtitle: '${p['count']} nummers', cover: (p['covers'] as List?)?.firstOrNull as String?)];
        case 'albums':
          return await _library(id, '/api/music/albums?sort=artist', (a) => '${a['artist']}', _album);
        case 'artists':
          return await _library(id, '/api/music/artists', (a) => '${a['name']}', _artist);
        case 'artist':
          final a = await musicGet('/api/music/artists/${id.split(':')[1]}');
          return [..._tracks(id, tracksOf(a['topTracks'])), for (final al in listOf(a['albums'])) _album(al, year: true)];
        case 'downloads':
          return _downloads();
        default:
          return _tracks(id, await tracksOfContext(id));
      }
    } catch (_) {
      // No connection: at least what is on the device.
      return id == 'home' && offline ? _downloads() : const [];
    }
  }
}
