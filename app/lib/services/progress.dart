import 'dart:async';
import 'dart:convert';

import '../core/api.dart';
import 'account.dart';

/// Where someone was in a film or episode, kept on this device because the
/// server did not hear it (yet), or because it is a download.
class LocalProgress {
  final String server, user;
  final int titleId, episodeId;
  double position, duration;
  bool watched;

  /// When it was watched, in seconds since the epoch.
  int at;

  /// The server still has to hear this.
  bool pending;

  LocalProgress({required this.server, required this.user, required this.titleId, required this.episodeId, required this.position, required this.duration, required this.watched, required this.at, required this.pending});

  Json toJson() => {'server': server, 'user': user, 'title': titleId, 'episode': episodeId, 'position': position, 'duration': duration, 'watched': watched, 'at': at, 'pending': pending};
  static LocalProgress fromJson(Json j) => LocalProgress(
        server: j['server'].toString(),
        user: j['user'].toString(),
        titleId: (j['title'] as num).toInt(),
        episodeId: (j['episode'] as num).toInt(),
        position: numOf(j['position']),
        duration: numOf(j['duration']),
        watched: j['watched'] == true,
        at: (j['at'] as num).toInt(),
        pending: j['pending'] == true,
      );
}

/// Reports viewing progress. What cannot be delivered is kept and sent when
/// the server can be reached again.
class Progress {
  Progress._();
  static final instance = Progress._();
  static const _key = 'local_progress';
  static const _max = 300;

  /// Replaced in tests.
  DateTime Function() now = DateTime.now;

  List<LocalProgress>? _items;
  final _inFlight = <Future<void>>{};
  bool _syncing = false;

  List<LocalProgress> get _all => _items ??= _read();

  List<LocalProgress> _read() {
    try {
      return [for (final j in jsonDecode(api.prefs.getString(_key) ?? '[]') as List) LocalProgress.fromJson(j as Json)];
    } catch (_) {
      return []; // unreadable: losing a position is better than not starting
    }
  }

  /// Forgets what was read, so the next use reads it from storage again.
  void reset() => _items = null;

  Future<void> _write() {
    while (_all.length > _max) {
      final old = _all.where((e) => !e.pending).firstOrNull ?? _all.first;
      _all.remove(old);
    }
    return api.prefs.setString(_key, jsonEncode([for (final e in _all) e.toJson()]));
  }

  LocalProgress? find(int titleId, int episodeId) => _all.where((e) => e.titleId == titleId && e.episodeId == episodeId && Account.owns(e.server, e.user)).firstOrNull;
  Iterable<LocalProgress> get pending => _all.where((e) => e.pending && Account.owns(e.server, e.user));

  /// [keep] also stores it when the server did hear it: for downloads, so they
  /// continue at the right place without a connection.
  void report({required int titleId, int episodeId = 0, required double position, required double duration, bool watched = false, bool paused = false, bool keep = false, int? fileId}) {
    if (!api.signedIn) return;
    final known = find(titleId, episodeId);
    LocalProgress remember(bool pending) {
      _all.removeWhere((e) => e.titleId == titleId && e.episodeId == episodeId && Account.owns(e.server, e.user));
      final e = LocalProgress(server: Account.server, user: Account.user, titleId: titleId, episodeId: episodeId, position: watched ? 0 : position, duration: duration, watched: watched || (duration > 0 && position / duration > 0.92), at: now().millisecondsSinceEpoch ~/ 1000, pending: pending);
      _all.add(e);
      unawaited(_write());
      return e;
    }

    // Written down before it is sent: the app may be gone before the answer comes.
    final entry = keep || known != null ? remember(true) : null;
    late final Future<void> sending;
    sending = _send({
      'titleId': titleId,
      'episodeId': episodeId,
      'position': position,
      'duration': duration,
      if (watched) 'watched': true,
      if (paused) 'paused': true,
      // Two episodes can be in one file; then both were seen.
      if (fileId != null) 'fileId': fileId,
    }).then((ok) {
      if (ok) {
        if (entry != null && _all.contains(entry)) {
          entry.pending = false;
          unawaited(_write());
        }
      } else if (entry == null) {
        remember(true);
      }
    }).whenComplete(() => _inFlight.remove(sending));
    _inFlight.add(sending);
  }

  /// True when the server took it, or never will.
  Future<bool> _send(Json body) async {
    try {
      await api.post('/api/progress', body);
      return true;
    } on ApiException catch (e) {
      return e.status == 400 || e.status == 403 || e.status == 404;
    } catch (_) {
      return false;
    }
  }

  /// Completes when the reports sent so far have arrived, or after a moment;
  /// screens wait for it so they don't show the position from before.
  Future<void> settled({Duration atMost = const Duration(seconds: 2)}) async {
    if (_inFlight.isEmpty) return;
    await Future.wait(_inFlight.toList()).timeout(atMost, onTimeout: () => const []);
  }

  /// Sends what was watched without a connection. A position that is further on
  /// the server (watched elsewhere meanwhile) is left alone.
  Future<void> sync() async {
    if (_syncing || !api.signedIn) return;
    _syncing = true;
    try {
      for (final e in pending.toList()) {
        final Json? there;
        try {
          there = _progressIn(await api.get('/api/titles/${e.titleId}'), e.episodeId);
        } on ApiException catch (x) {
          if (x.status != 404 && x.status != 403) return; // still no connection; try again later
          _all.remove(e);
          continue;
        }
        if (!e.pending || !_all.contains(e)) continue; // replaced meanwhile
        if (_newerOnServer(e, there) || await _send({'titleId': e.titleId, 'episodeId': e.episodeId, 'position': e.position, 'duration': e.duration, if (e.watched) 'watched': true, 'at': e.at})) {
          e.pending = false;
        }
      }
      await _write();
    } finally {
      _syncing = false;
    }
  }

  static bool _newerOnServer(LocalProgress e, Json? there) {
    if (there == null) return false;
    final updated = there['updatedAt'] as num?;
    if (updated != null) return updated > e.at;
    // Older servers don't say when: the furthest point wins.
    return !e.watched && numOf(there['position']) > e.position;
  }

  static Json? _progressIn(Json title, int episodeId) {
    if (episodeId == 0) return title['progress'] as Json?;
    for (final s in listOf(title['seasons'])) {
      for (final ep in listOf(s['episodes'])) {
        if (ep['id'] == episodeId) return ep['progress'] as Json?;
      }
    }
    return null;
  }
}
