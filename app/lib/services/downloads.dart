import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';

import '../core/api.dart';
import 'account.dart';
import 'device.dart';

/// One downloaded (or downloading) film or episode.
class DownloadItem {
  final String id;
  final Json meta; // title, subtitle, duration, markers, poster, titleId, episodeId, fileId, resolution, server
  int received;
  int total;

  /// queued | downloading | waiting (for the network) | paused | failed | done
  String status;
  String? error;

  /// Paused by us, not by the viewer: goes on once there is wifi.
  bool held;

  /// Who it belongs to, see [Account].
  String server, user;

  /// Names inside the download folder.
  final String fileName, posterName;

  DownloadItem({required this.id, required this.meta, required this.server, required this.user, required this.fileName, required this.posterName, this.received = 0, this.total = 0, this.status = 'queued', this.error, this.held = false});

  double get progress => total > 0 ? (received / total).clamp(0, 1).toDouble() : 0;

  /// Should continue by itself.
  bool get busy => status == 'queued' || status == 'downloading' || status == 'waiting';

  Json toJson() => {'id': id, 'meta': meta, 'received': received, 'total': total, 'status': status, 'error': error, 'held': held, 'account': server, 'user': user, 'file': fileName, 'posterFile': posterName};

  static DownloadItem fromJson(Json j) {
    final id = j['id'] as String, meta = (j['meta'] as Map).cast<String, dynamic>();
    // Items from before downloads belonged to an account: named after "<title>:<episode>".
    final old = id.replaceAll(':', '_');
    return DownloadItem(
      id: id,
      meta: meta,
      received: (j['received'] as num?)?.toInt() ?? 0,
      total: (j['total'] as num?)?.toInt() ?? 0,
      status: (j['status'] ?? 'paused') as String,
      error: j['error'] as String?,
      held: j['held'] == true,
      server: (j['account'] ?? '') as String,
      user: (j['user'] ?? '') as String,
      fileName: (j['file'] ?? '$old.${meta['ext'] ?? 'mkv'}') as String,
      posterName: (j['posterFile'] ?? '$old.jpg') as String,
    );
  }
}

/// The reason a transfer cannot simply be tried again.
class _Stop implements Exception {
  final String message;
  _Stop(this.message);
}

class _Changed implements Exception {}

/// Started on wifi, and that is gone: not without asking on mobile data.
class _NoWifi implements Exception {}

class _Job {
  final client = http.Client();
  final done = Completer<void>();
  bool cancelled = false;
  void cancel() {
    cancelled = true;
    client.close();
  }
}

/// Downloads original files for offline viewing. Transfers resume where they
/// stopped, also after the app was closed, and what is on disk is checked
/// against the server's file before anything is added to it.
class Downloads extends ChangeNotifier {
  Downloads._();
  static final Downloads instance = Downloads._();

  /// For tests: a fresh one, as after restarting the app.
  @visibleForTesting
  factory Downloads.fresh() => Downloads._();

  static const _parallel = 2;
  static const _overlap = 64 * 1024;
  static const _reserve = 200 * 1000 * 1000; // leave the phone some room
  @visibleForTesting
  List<int> retrySeconds = const [5, 15, 30, 60, 60, 60, 60, 60, 60, 60];

  final List<DownloadItem> _all = [];
  Directory? _dir;
  final Map<String, _Job> _jobs = {};
  final Map<String, Timer> _retries = {};
  final Map<String, int> _attempts = {};
  final Map<String, String> _links = {}; // fresh links from the detail page
  DateTime _lastTick = DateTime.fromMillisecondsSinceEpoch(0), _lastSave = DateTime.fromMillisecondsSinceEpoch(0);
  Future<void> _saving = Future.value();
  bool _keptAwake = false;

  /// The downloads of who is signed in now.
  List<DownloadItem> get items => [for (final d in _all) if (Account.owns(d.server, d.user)) d];

  /// Space taken by downloads of other accounts on this device.
  int get othersBytes => _all.where((d) => !Account.owns(d.server, d.user)).fold(0, (n, d) => n + d.received);

  File get _index => File('${_dir!.path}/index.json');
  File fileOf(DownloadItem d) => File('${_dir!.path}/${d.fileName}');
  File posterOf(DownloadItem d) => File('${_dir!.path}/${d.posterName}');
  DownloadItem? find(int titleId, int episodeId, int fileId) =>
      items.where((d) => d.meta['titleId'] == titleId && (d.meta['episodeId'] ?? 0) == episodeId && d.meta['fileId'] == fileId).firstOrNull;

  // ------------------------------------------------------------------ the list
  Future<void> load() async {
    final base = await getApplicationDocumentsDirectory();
    final dir = _dir = Directory('${base.path}/downloads');
    await dir.create(recursive: true);
    for (final f in [_index, File('${_index.path}.bak')]) {
      if (!await f.exists()) continue;
      try {
        final list = [for (final e in jsonDecode(await f.readAsString()) as List) DownloadItem.fromJson((e as Map).cast<String, dynamic>())];
        _all.addAll(list);
        break;
      } catch (_) {
        // Damaged: the copy of last time may still be good.
      }
    }
    _adopt();
    for (final d in _all.toList()) {
      final f = fileOf(d);
      final size = await f.exists() ? await f.length() : 0;
      if (d.status == 'done') {
        if (size == 0 || (d.total > 0 && size != d.total)) {
          d.status = 'failed';
          d.error = 'Het bestand is niet compleet. Hervat de download.';
        }
      } else if (d.busy) {
        d.status = 'queued'; // the app was closed in the middle of it
      }
      d.received = size;
    }
    await _sweep();
    await _save();
    api.addListener(_onAccount);
    unawaited(_continueLater());
  }

  /// Downloads from before they belonged to an account go to who is signed in.
  void _adopt() {
    if (!api.signedIn) return;
    for (final d in _all) {
      if (d.server.isNotEmpty) continue;
      d.server = Account.server;
      d.user = Account.user;
    }
  }

  /// Removes leftovers nothing refers to, such as half files from a version of
  /// the app that forgot about them.
  Future<void> _sweep() async {
    final keep = {'index.json', 'index.json.bak', for (final d in _all) ...[d.fileName, d.posterName]};
    try {
      await for (final f in _dir!.list(followLinks: false)) {
        if (f is File && !keep.contains(f.uri.pathSegments.last)) await f.delete();
      }
    } catch (_) {
      // Then they stay; nothing depends on it.
    }
  }

  /// One write at a time, and never a half-written list: first next to it, then in its place.
  Future<void> _save() {
    _lastSave = DateTime.now();
    return _saving = _saving.then((_) async {
      try {
        final tmp = File('${_index.path}.tmp');
        await tmp.writeAsString(jsonEncode([for (final d in _all) d.toJson()]), flush: true);
        if (await _index.exists()) await _index.copy('${_index.path}.bak');
        await tmp.rename(_index.path);
      } catch (_) {
        // Storage full: the list in memory still works, and a later save may succeed.
      }
    });
  }

  void _onAccount() {
    _adopt();
    for (final d in _all) {
      if (d.busy && !Account.owns(d.server, d.user) && _jobs.containsKey(d.id)) {
        d.status = 'queued'; // goes on when its owner is back
        _jobs[d.id]!.cancel();
      }
    }
    notifyListeners();
    unawaited(_continueLater());
  }

  /// Picks up what was interrupted, but never by itself on mobile data.
  Future<void> _continueLater() async {
    if (!items.any((d) => d.status == 'queued' && !_jobs.containsKey(d.id))) return;
    if (await Phone.onWifi() == true) return _pump();
    for (final d in items) {
      if (d.status != 'queued' || _jobs.containsKey(d.id)) continue;
      _hold(d);
    }
    notifyListeners();
    await _save();
  }

  void _hold(DownloadItem d) {
    d.status = 'paused';
    d.held = true;
    d.error = 'Wacht op wifi. Hervat hem zelf om nu verder te gaan.';
  }

  // ------------------------------------------------------------------ actions
  /// Queues a download. [play] is the server's play response for the original file.
  Future<void> start({required Json meta, required Json play}) async {
    final title = (meta['titleId'] as num).toInt(), episode = (meta['episodeId'] as num?)?.toInt() ?? 0, file = (meta['fileId'] as num).toInt();
    var item = find(title, episode, file);
    if (item == null) {
      // Names carry the owner and the version, so another one never lands in the same file.
      final owner = '${Account.server}|${Account.user}'.codeUnits.fold(17, (h, c) => (h * 31 + c) & 0x3fffffff).toRadixString(36);
      final name = '${owner}_${title}_${episode}_$file';
      item = DownloadItem(
        id: name,
        meta: {...meta, 'markers': play['markers'], 'duration': play['duration']},
        server: Account.server,
        user: Account.user,
        fileName: '$name.${meta['ext'] ?? 'mkv'}',
        posterName: '$name.jpg',
      );
      _all.insert(0, item);
      unawaited(_fetchPoster(item));
    }
    if (item.status == 'done' || _jobs.containsKey(item.id)) return;
    if (play['download'] != null) _links[item.id] = play['download'].toString();
    await _queue(item);
  }

  Future<void> _fetchPoster(DownloadItem item) async {
    final url = api.abs(item.meta['poster']);
    if (url == null) return;
    try {
      final r = await http.get(Uri.parse(url));
      if (r.statusCode == 200) await posterOf(item).writeAsBytes(r.bodyBytes);
      notifyListeners();
    } catch (_) {
      // Only the artwork of the offline list.
    }
  }

  /// Continues a paused or failed download.
  Future<void> resume(DownloadItem item) => _queue(item);

  Future<void> _queue(DownloadItem item) async {
    _retries.remove(item.id)?.cancel();
    _attempts.remove(item.id);
    item.status = 'queued';
    item.error = null;
    item.held = false;
    item.meta.remove('wifi'); // asked for by hand: this network will do
    notifyListeners();
    await _save(); // before the first byte: closing the app now costs nothing
    _pump();
  }

  void pause(DownloadItem item) {
    item.status = 'paused';
    item.held = false;
    item.error = null;
    _retries.remove(item.id)?.cancel();
    _jobs[item.id]?.cancel();
    notifyListeners();
    unawaited(_save());
    _pump();
  }

  Future<void> remove(DownloadItem item) async {
    item.status = 'paused';
    _all.remove(item);
    _retries.remove(item.id)?.cancel();
    notifyListeners();
    final job = _jobs[item.id];
    job?.cancel();
    await job?.done.future; // it may still be writing
    for (final f in [fileOf(item), posterOf(item)]) {
      try {
        if (await f.exists()) await f.delete();
      } catch (_) {
        // Swept up at the next start.
      }
    }
    await _save();
    _pump();
  }

  /// Another try for what is waiting: the network seems to be back.
  Future<void> nudge() async {
    if (items.any((d) => d.held) && await Phone.onWifi() == true) {
      for (final d in items.where((d) => d.held)) {
        d.status = 'queued';
        d.error = null;
        d.held = false;
      }
      notifyListeners();
    }
    for (final d in items) {
      if (d.status == 'waiting') {
        _retries.remove(d.id)?.cancel();
        d.status = 'queued';
      }
    }
    _pump();
  }

  // ------------------------------------------------------------------ transfer
  void _pump() {
    if (_gone) return;
    for (final d in items.reversed) {
      if (_jobs.length >= _parallel) break;
      if (d.status == 'queued' && !_jobs.containsKey(d.id)) unawaited(_run(d));
    }
    _stayAwake();
  }

  Future<void> _run(DownloadItem item) async {
    final job = _jobs[item.id] = _Job();
    item.status = 'downloading';
    item.error = null;
    notifyListeners();
    try {
      try {
        await _transfer(item, job);
      } on _Changed {
        await _transfer(item, job, fresh: true); // not the file we have a piece of
      }
      item.status = 'done';
      item.error = null;
      _attempts.remove(item.id);
    } catch (e) {
      if (!job.cancelled) await _failed(item, e);
    } finally {
      job.client.close();
      _jobs.remove(item.id);
      job.done.complete();
      await _save();
      notifyListeners();
      _pump();
    }
  }

  Future<void> _failed(DownloadItem item, Object e) async {
    String? stop;
    if (e is _Stop) stop = e.message;
    if (e is _Changed) stop = 'Het bestand op de server verandert steeds. Probeer het later opnieuw.';
    if (e is FileSystemException) stop = e.osError?.errorCode == 28 ? _full : 'Schrijven naar de opslag van dit toestel lukt niet.';
    if (e is ApiException && e.status >= 400 && e.status < 500) stop = e.message;
    final noWifi = e is _NoWifi || stop == null && item.meta['wifi'] == true && await Phone.onWifi() == false;
    if (item.status != 'downloading') return; // paused or removed while we asked
    if (noWifi) return _hold(item);
    final n = _attempts[item.id] ?? 0;
    if (stop == null && n >= retrySeconds.length) stop = 'Verbinding verbroken.';
    if (stop != null) {
      item.status = 'failed';
      item.error = stop;
      return;
    }
    _attempts[item.id] = n + 1;
    item.status = 'waiting';
    _retries[item.id] = Timer(Duration(seconds: retrySeconds[n]), () {
      _retries.remove(item.id);
      if (item.status == 'waiting') item.status = 'queued';
      _pump();
    });
  }

  static const _full = 'De opslag van dit toestel is vol. Maak ruimte en hervat de download.';

  Future<void> _transfer(DownloadItem item, _Job job, {bool fresh = false}) async {
    final wifi = await Phone.onWifi();
    if (wifi == false && item.meta['wifi'] == true) throw _NoWifi();
    if (wifi != null) item.meta['wifi'] = wifi;
    var link = _links.remove(item.id);
    if (link == null) {
      final play = await api.post('/api/play', {'fileId': item.meta['fileId'], 'quality': 'original', 'track': false});
      if (play['download'] == null) throw _Stop('Het origineel downloaden is voor jouw account uitgezet door de beheerder.');
      link = play['download'].toString();
    }
    final file = fileOf(item);
    var have = !fresh && await file.exists() ? await file.length() : 0;
    if (item.total > 0 && have > item.total) have = 0;
    // Ask for the last piece again: if it differs, the file on the server is another one.
    final check = math.min(have, _overlap);
    final req = http.Request('GET', Uri.parse(api.abs(link)!))..headers['Range'] = 'bytes=${have - check}-';
    final res = await job.client.send(req).timeout(const Duration(seconds: 60));
    if (job.cancelled) throw _Stop('');
    int total;
    if (res.statusCode == 206) {
      total = int.tryParse((res.headers['content-range'] ?? '').split('/').last) ?? (have - check + (res.contentLength ?? 0));
      if (have > 0 && item.total > 0 && total != item.total) throw _Changed();
    } else if (res.statusCode == 200) {
      total = res.contentLength ?? 0;
      have = 0; // no ranges here: from the start
    } else if (res.statusCode == 416 && have > 0) {
      throw _Changed();
    } else {
      throw ApiException(res.statusCode, 'Download geweigerd (${res.statusCode}).');
    }
    if (total <= 0) total = (item.meta['size'] as num?)?.toInt() ?? 0;
    final free = await Phone.freeBytes();
    if (free != null && total > 0 && free < total - have + _reserve) throw _Stop(_full);

    item.total = total;
    item.received = have;
    final out = await file.open(mode: have > 0 ? FileMode.append : FileMode.write);
    try {
      var tail = Uint8List(0);
      if (have > 0 && check > 0) {
        final r = await file.open();
        await r.setPosition(have - check);
        tail = await r.read(check);
        await r.close();
      }
      var compared = 0;
      final buffer = BytesBuilder(copy: false);
      // Waiting for each write also slows the download down to what the
      // storage can take, and lets a full disk be noticed at once.
      Future<void> flush() async {
        if (buffer.isEmpty) return;
        final bytes = buffer.takeBytes();
        await out.writeFrom(bytes);
        item.received += bytes.length;
      }

      try {
        await for (final raw in res.stream.timeout(const Duration(seconds: 60))) {
          var chunk = raw is Uint8List ? raw : Uint8List.fromList(raw);
          if (compared < tail.length) {
            final n = math.min(chunk.length, tail.length - compared);
            for (var i = 0; i < n; i++) {
              if (chunk[i] != tail[compared + i]) throw _Changed();
            }
            compared += n;
            chunk = Uint8List.sublistView(chunk, n);
          }
          if (chunk.isEmpty) continue;
          buffer.add(chunk);
          if (buffer.length >= 512 * 1024) await flush();
          _progressed(item);
        }
      } on _Changed {
        rethrow;
      } on FileSystemException {
        rethrow;
      } catch (_) {
        await flush(); // keep what did arrive
        rethrow;
      }
      await flush();
      await out.flush();
    } finally {
      await out.close();
    }
    final size = await file.length();
    if (item.total <= 0) item.total = size;
    if (size != item.total) throw ApiException(0, 'Verbinding verbroken.'); // ended early: go on from here
  }

  void _progressed(DownloadItem item) {
    final now = DateTime.now();
    if (now.difference(_lastTick).inMilliseconds > 500) {
      _lastTick = now;
      _attempts.remove(item.id);
      notifyListeners();
      _stayAwake();
    }
    if (now.difference(_lastSave).inSeconds >= 5) unawaited(_save());
  }

  /// While something downloads Android is told, so it does not freeze the app.
  void _stayAwake() {
    final running = [for (final d in _all) if (d.status == 'downloading' || d.status == 'waiting') d];
    if (running.isEmpty) {
      if (_keptAwake) unawaited(Phone.letSleep());
      _keptAwake = false;
      return;
    }
    _keptAwake = true;
    final total = running.fold(0, (n, d) => n + d.total), got = running.fold(0, (n, d) => n + d.received);
    unawaited(Phone.keepAwake(running.length == 1 ? running.first.meta['title'].toString() : '${running.length} downloads', total > 0 ? got * 100 ~/ total : 0));
  }

  bool _gone = false;
  @override
  void notifyListeners() {
    if (!_gone) super.notifyListeners(); // a transfer may outlive us for a moment
  }

  @override
  void dispose() {
    _gone = true;
    api.removeListener(_onAccount);
    for (final t in _retries.values) {
      t.cancel();
    }
    for (final j in _jobs.values) {
      j.cancel();
    }
    super.dispose();
  }
}
