import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:kinoko_core/api.dart';
import 'package:path_provider/path_provider.dart';

import '../widgets/cover.dart';
import 'library.dart';
import 'models.dart';

/// Offline music: albums, playlists and the liked tracks the user chose to
/// keep on the device. Every account on every server has a folder of its own,
/// with the audio and one index file that holds everything needed to browse
/// and play it without the server.
class MusicDownloads extends ChangeNotifier {
  MusicDownloads._() {
    Likes.instance.saved.addListener(() {
      if (!has('likes', 0)) return;
      _likesTimer?.cancel();
      _likesTimer = Timer(const Duration(seconds: 2), sync);
    });
  }
  static final instance = MusicDownloads._();

  Directory? _dir;
  Timer? _likesTimer;

  /// Goes up with every account change; work for an earlier account stops there.
  int _epoch = 0;

  /// trackId -> what is on the device
  final Map<int, _Local> _tracks = {};

  /// { kind: album|playlist|likes, id, name, cover, trackIds: [..] }
  final List<Json> collections = [];
  bool busy = false;
  String status = '';
  int _done = 0, _todo = 0;
  bool _again = false;

  bool get ready => _dir != null;
  String get progress => _todo > 0 ? '$_done van $_todo' : '';
  int get bytes => _tracks.values.fold(0, (s, t) => s + t.size);
  int get count => _tracks.length;
  List<Track> get allTracks => [for (final t in _tracks.values) if (t.sure) t.track];

  /// Room taken by downloads of other accounts on this device.
  int otherBytes = 0;

  static File _file(Directory dir, int id) => File('${dir.path}/$id.audio');

  static Future<Directory> _root() async => Directory('${(await getApplicationDocumentsDirectory()).path}/music').create(recursive: true);

  /// Opens the downloads of one account; null when it is not known (yet).
  Future<void> open(String? folder) async {
    close();
    if (folder == null) return;
    final epoch = _epoch;
    try {
      final root = await _root();
      final dir = await Directory('${root.path}/$folder').create();
      await _adopt(root, dir);
      final index = await _read(File('${dir.path}/index.json'));
      if (epoch != _epoch) return;
      final found = <int, _Local>{};
      for (final e in ((index['tracks'] as Map?) ?? const {}).entries) {
        final id = int.tryParse(e.key.toString());
        if (id != null && _file(dir, id).existsSync()) found[id] = _Local.fromJson(Map<String, dynamic>.from(e.value as Map));
      }
      await _tidy(dir, found.keys.toSet());
      final other = await _others(root, dir);
      if (epoch != _epoch) return;
      _tracks.addAll(found);
      collections.addAll(listOf(index['collections']));
      otherBytes = other;
      _dir = dir;
      for (final c in collections.where((c) => c['kind'] == 'likes')) {
        Likes.instance.learn([for (final id in (c['trackIds'] as List? ?? const [])) {'id': id, 'liked': true}]);
      }
    } catch (_) {
      // Storage not available: the app works, without downloads.
    }
    notifyListeners();
  }

  void close() {
    _epoch++;
    _likesTimer?.cancel();
    _dir = null;
    _tracks.clear();
    collections.clear();
    otherBytes = 0;
    status = '';
    _done = _todo = 0;
    _again = false;
    notifyListeners();
  }

  static Future<Json> _read(File f) async {
    try {
      if (await f.exists()) return jsonDecode(await f.readAsString()) as Json;
    } catch (_) {
      // A damaged index: start clean; [_tidy] frees the space of files nobody knows any more.
    }
    return {};
  }

  /// Versions before this one kept everything in one folder, without noting the
  /// server. It goes to the first account that opens. The songs in it count
  /// only after the server confirmed that they are the same songs ([sync]).
  static Future<void> _adopt(Directory root, Directory dir) async {
    final old = File('${root.path}/index.json');
    if (!await old.exists()) return;
    final index = await _read(old);
    final tracks = Map<String, dynamic>.from((index['tracks'] as Map?) ?? const {});
    final target = File('${dir.path}/index.json');
    if (!await target.exists()) {
      for (final id in tracks.keys) {
        final f = File('${root.path}/$id.audio');
        if (await f.exists()) await f.rename('${dir.path}/$id.audio');
      }
      await _write(target, {'tracks': {for (final e in tracks.entries) e.key: {...e.value as Map, 'check': true}}, 'collections': index['collections'] ?? const []});
    }
    await for (final f in root.list()) {
      if (f is File) await f.delete();
    }
  }

  /// Removes half files and files that are not in the index.
  static Future<void> _tidy(Directory dir, Set<int> known) async {
    await for (final f in dir.list()) {
      final name = f.path.split('/').last;
      if (f is! File || name == 'index.json') continue;
      if (name.endsWith('.audio') && known.contains(int.tryParse(name.substring(0, name.length - 6)))) continue;
      try {
        await f.delete();
      } catch (_) {
        // Next time.
      }
    }
  }

  static Future<int> _others(Directory root, Directory mine) async {
    var sum = 0;
    await for (final d in root.list()) {
      if (d is! Directory || d.path == mine.path) continue;
      await for (final f in d.list()) {
        if (f is File) sum += await f.length();
      }
    }
    return sum;
  }

  Future<void> clearOthers() async {
    final mine = _dir;
    if (mine == null) return;
    await for (final d in (await _root()).list()) {
      if (d is Directory && d.path != mine.path) await d.delete(recursive: true);
    }
    otherBytes = 0;
    notifyListeners();
  }

  /// Writes next to the old file and swaps, so the index is always whole.
  static Future<void> _write(File f, Object json) async {
    final tmp = File('${f.path}.tmp');
    await tmp.writeAsString(jsonEncode(json), flush: true);
    await tmp.rename(f.path);
  }

  Future<void> _saving = Future.value();
  Future<void> _save() {
    final dir = _dir;
    if (dir == null) return Future.value();
    // What the index says now; writes follow each other in this order.
    final json = jsonDecode(jsonEncode({'tracks': {for (final e in _tracks.entries) '${e.key}': e.value.toJson()}, 'collections': collections})) as Object;
    return _saving = _saving.then((_) => _write(File('${dir.path}/index.json'), json)).catchError((Object _) {
      if (_dir?.path == dir.path) status = 'Opslag vol';
    });
  }

  /// Path of the downloaded copy, or null when the track is not on the device.
  String? pathOf(int id) {
    final dir = _dir;
    return dir != null && (_tracks[id]?.sure ?? false) ? _file(dir, id).path : null;
  }

  bool has(String kind, int id) => collections.any((c) => c['kind'] == kind && c['id'] == id);
  static List<int> _ids(Json c) => [for (final id in (c['trackIds'] as List? ?? const [])) (id as num).toInt()];
  List<Track> tracksOfCollection(Json c) => [for (final id in _ids(c)) if (_tracks[id]?.sure ?? false) _tracks[id]!.track];

  static void _fill(Json c, List<Track> tracks) {
    c['trackIds'] = [for (final t in tracks) t.id];
    c['meta'] = {for (final t in tracks) '${t.id}': t.toJson()};
  }

  Future<void> add(String kind, int id, String name, String? cover, List<Track> tracks) async {
    if (!ready) throw ApiException(0, 'Downloaden kan pas als de server bereikbaar is geweest.');
    if (has(kind, id)) return;
    final c = <String, dynamic>{'kind': kind, 'id': id, 'name': name, 'cover': cover};
    _fill(c, tracks);
    collections.add(c);
    await _save();
    notifyListeners();
    unawaited(_pump());
  }

  Future<void> remove(String kind, int id) async {
    collections.removeWhere((c) => c['kind'] == kind && c['id'] == id);
    await _cleanup();
    await _save();
    notifyListeners();
  }

  bool _wanted(int id) => collections.any((c) => _ids(c).contains(id));

  /// Deletes audio that no kept collection refers to any more.
  Future<void> _cleanup() async {
    final wanted = {for (final c in collections) ..._ids(c)};
    for (final id in _tracks.keys.toList()) {
      if (!wanted.contains(id)) await _drop(id);
    }
  }

  Future<void> _drop(int id) async {
    final dir = _dir;
    _tracks.remove(id);
    if (dir == null) return;
    try {
      await _file(dir, id).delete();
    } catch (_) {
      // Already gone.
    }
  }

  /// Follows the server: a playlist that changed gets its new tracks and loses the removed ones.
  Future<void> sync() async {
    if (!ready || !api.signedIn || collections.isEmpty) return;
    final epoch = _epoch;
    for (final c in List.of(collections)) {
      try {
        final List<Track> now;
        Object? name;
        switch (c['kind']) {
          case 'album':
            now = tracksOf((await musicGet('/api/music/albums/${c['id']}'))['items']);
          case 'playlist':
            final p = await musicGet('/api/music/playlists/${c['id']}');
            now = tracksOf(p['items']);
            name = p['name'];
          default:
            now = tracksOf(await musicGetAll('/api/music/likes'));
        }
        if (epoch != _epoch) return;
        if (_foreign(c, now)) {
          collections.remove(c);
          continue;
        }
        if (name != null) c['name'] = name;
        _fill(c, now);
        for (final t in now) {
          final have = _tracks[t.id];
          if (have == null) continue;
          // The number is the same, but is the song? A rebuilt library numbers from 1 again.
          have.isSame(t) ? have.check = false : await _drop(t.id);
        }
      } on ApiException catch (e) {
        if (epoch != _epoch) return;
        // Gone on the server (404): keep what is on the device; the user decides.
        if (e.status != 404 && e.status != 403) return; // offline: nothing to sync against
        if (_foreign(c, const [])) collections.remove(c);
      } catch (_) {
        return;
      }
    }
    if (epoch != _epoch) return;
    await _cleanup();
    await _save();
    if (epoch != _epoch) return;
    notifyListeners();
    unawaited(_pump());
  }

  /// From before downloads were tied to a server, and nothing in it matches here:
  /// album 5 of another server, not of this one.
  bool _foreign(Json c, List<Track> now) {
    final unsure = [for (final id in _ids(c)) if (_tracks[id]?.check ?? false) id];
    return unsure.isNotEmpty && c['kind'] != 'likes' && !now.any((t) => unsure.contains(t.id) && _tracks[t.id]!.isSame(t));
  }

  bool get _mayDownload => !MusicPrefs.downloadWifiOnly || Net.onWifi;

  Future<void> _pump() async {
    if (busy) {
      _again = true;
      return;
    }
    final dir = _dir, epoch = _epoch;
    if (dir == null) return;
    final missing = <int, Json>{};
    for (final c in collections) {
      final meta = (c['meta'] as Map?) ?? const {};
      for (final id in _ids(c)) {
        if (!_tracks.containsKey(id) && meta['$id'] != null) missing[id] = Map<String, dynamic>.from(meta['$id'] as Map);
      }
    }
    if (missing.isEmpty || !_mayDownload) {
      status = missing.isEmpty ? '' : 'Wacht op wifi';
      notifyListeners();
      return;
    }
    busy = true;
    _done = 0;
    _todo = missing.length;
    status = 'Bezig met downloaden';
    notifyListeners();
    String? stopped;
    final client = http.Client();
    try {
      final all = missing.entries.toList();
      // Links in small batches: they stay valid for a day, a big download may take longer.
      for (var from = 0; from < all.length && stopped == null && epoch == _epoch; from += 100) {
        final batch = all.sublist(from, from + 100 > all.length ? all.length : from + 100);
        final r = await api.post('/api/music/play', {'trackIds': [for (final e in batch) e.key], 'quality': MusicPrefs.downloadQuality, 'format': 'opus'});
        final urls = {for (final i in listOf(r['items'])) (i['id'] as num).toInt(): i['url'].toString()};
        for (final e in batch) {
          if (epoch != _epoch) break;
          final limit = MusicPrefs.downloadLimitMb * 1024 * 1024;
          if (!_mayDownload) stopped = 'Wacht op wifi';
          if (limit > 0 && bytes + otherBytes >= limit) stopped = 'Opslaglimiet bereikt';
          if (stopped != null) break;
          final url = urls[e.key];
          if (url == null || !_wanted(e.key)) continue;
          try {
            await _fetch(client, dir, epoch, e.key, e.value, Uri.parse(api.abs(url)!));
          } on FileSystemException {
            stopped = 'Opslag vol';
          } catch (_) {
            // This one did not work; the next may.
          }
        }
      }
    } catch (e) {
      stopped = e is ApiException && e.status == 0 ? 'Geen verbinding' : 'Downloaden is mislukt';
    } finally {
      client.close();
      busy = false;
    }
    if (epoch == _epoch) {
      status = stopped ?? (_done < _todo && !_again ? 'Niet alles kon worden gedownload' : '');
      _todo = 0;
      notifyListeners();
    }
    if (_again || epoch != _epoch) {
      _again = false;
      unawaited(_pump());
    }
  }

  Future<void> _fetch(http.Client client, Directory dir, int epoch, int id, Json track, Uri url) async {
    final file = _file(dir, id), part = File('${file.path}.part');
    try {
      // The server may have to convert the song first; that takes a while before the first byte.
      final res = await client.send(http.Request('GET', url)).timeout(const Duration(minutes: 3));
      if (res.statusCode != 200) {
        await res.stream.drain<void>();
        return;
      }
      final sink = part.openWrite();
      try {
        await sink.addStream(res.stream.timeout(const Duration(seconds: 60)));
      } finally {
        await sink.close();
      }
      final size = await part.length(), promised = res.contentLength;
      if (size == 0 || (promised != null && promised > 0 && promised != size)) throw const HttpException('incomplete');
      if (epoch != _epoch || !_wanted(id)) return;
      await part.rename(file.path);
      _tracks[id] = _Local(Track.fromJson(track), size);
      _done++;
      await _save();
      // The picture as well, so it is there without a connection.
      final cover = api.abs(track['cover']);
      if (cover != null) unawaited(CoverCache.get(cover));
      notifyListeners();
    } finally {
      try {
        if (await part.exists()) await part.delete();
      } catch (_) {
        // Tidied up at the next start.
      }
    }
  }

  /// Network came back, or a setting changed: try what is still missing.
  void retry() => unawaited(_pump());

  Future<void> clearAll() async {
    collections.clear();
    await _cleanup();
    await _save();
    notifyListeners();
  }
}

/// A song on the device.
class _Local {
  final Track track;
  final int size;

  /// From before downloads were tied to a server: not used until the server confirmed it.
  bool check;
  _Local(this.track, this.size, {this.check = false});
  factory _Local.fromJson(Json j) => _Local(Track.fromJson(Map<String, dynamic>.from(j['track'] as Map)), (j['size'] as num?)?.toInt() ?? 0, check: j['check'] == true);
  Json toJson() => {'track': track.toJson(), 'size': size, if (check) 'check': true};
  bool get sure => !check;

  bool isSame(Track t) => (track.duration - t.duration).abs() < 3 && (track.title == t.title || track.artist == t.artist);
}
