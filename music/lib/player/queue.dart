import 'dart:math' as math;

import '../data/models.dart';

/// One place in the queue. The same song may be in there twice, so every
/// place has a number of its own.
class QueueEntry {
  static int _last = 0;
  final int uid = ++_last;
  final Track track;

  /// Where the player finds it: a link of a day, or a file on the device.
  Uri? uri;
  QueueEntry(this.track, [this.uri]);
  bool get local => uri?.scheme == 'file';
}

/// The queue in the order in which it really plays. Shuffling reorders the
/// list itself and remembers the original order, so "speel hierna", dragging
/// and the list on screen always agree with what comes next.
///
/// Pure bookkeeping: the audio handler makes the player follow it.
class PlayQueue {
  List<QueueEntry> _items = [];
  List<int>? _original;
  int _index = -1;

  List<QueueEntry> get items => List.unmodifiable(_items);
  int get length => _items.length;
  bool get isEmpty => _items.isEmpty;
  int get index => _index;
  set index(int i) => _index = _items.isEmpty ? -1 : i.clamp(0, _items.length - 1);
  QueueEntry? get current => _index >= 0 && _index < _items.length ? _items[_index] : null;
  bool get shuffled => _original != null;

  QueueEntry operator [](int i) => _items[i];

  void set(List<QueueEntry> items, int index) {
    _items = List.of(items);
    _original = null;
    this.index = index;
  }

  void clear() => set(const [], -1);

  int? nextIndex({bool loop = false}) => _index + 1 < _items.length ? _index + 1 : (loop && _items.isNotEmpty ? 0 : null);
  int? previousIndex({bool loop = false}) => _index > 0 ? _index - 1 : (loop && _items.isNotEmpty ? _items.length - 1 : null);

  /// Right behind what plays now, also while shuffling. Returns where they went.
  int insertNext(List<QueueEntry> more) {
    final at = _index + 1, after = current?.uid;
    _items.insertAll(at, more);
    final o = _original;
    if (o != null) o.insertAll(after == null ? 0 : o.indexOf(after) + 1, [for (final e in more) e.uid]);
    if (_index < 0) _index = 0;
    return at;
  }

  void append(List<QueueEntry> more) {
    _items.addAll(more);
    _original?.addAll([for (final e in more) e.uid]);
    if (_index < 0 && _items.isNotEmpty) _index = 0;
  }

  void removeAt(int i) {
    final gone = _items.removeAt(i);
    _original?.remove(gone.uid);
    if (_items.isEmpty) {
      _index = -1;
    } else if (i < _index) {
      _index--;
    } else if (_index >= _items.length) {
      _index = _items.length - 1;
    }
  }

  /// [to] is the place after the entry was taken out, as reorderable lists report it.
  void move(int from, int to) {
    final playing = current;
    _items.insert(to, _items.removeAt(from));
    if (playing != null) _index = _items.indexOf(playing);
  }

  /// What plays stays; everything else comes behind it in a random order.
  void shuffle([math.Random? random]) {
    final playing = current;
    _original ??= [for (final e in _items) e.uid];
    final rest = [for (final e in _items) if (e != playing) e]..shuffle(random);
    _items = [if (playing != null) playing, ...rest];
    if (_items.isNotEmpty) _index = 0;
  }

  /// Back to the order from before [shuffle], still at the same song.
  void unshuffle() {
    final o = _original, playing = current;
    if (o == null) return;
    final byId = {for (final e in _items) e.uid: e};
    _items = [for (final id in o) if (byId[id] != null) byId[id]!];
    _original = null;
    if (playing != null) _index = _items.indexOf(playing);
  }
}

/// Decides what to do each time playing fails, without knowing about the player.
/// - no server: wait a little longer every time, and stop after about ten minutes;
/// - the server answers but the song does not play: one more try, then the next song;
/// - several songs in a row that do not play: stop instead of racing through the queue.
class RecoveryPlan {
  static const _waits = [1, 2, 4, 8, 15];
  static const maxWaits = 24, maxBadSongs = 3;
  int _waited = 0, _bad = 0;
  int? _song;
  int _songFails = 0;
  Duration _at = Duration.zero;

  /// How long to wait for the server, or null to give up.
  Duration? offline() {
    if (_waited >= maxWaits) return null;
    final s = _waited < _waits.length ? _waits[_waited] : 30;
    _waited++;
    return Duration(seconds: s);
  }

  int get waited => _waited;

  /// The server was reached.
  void online() => _waited = 0;

  /// A song failed at [position] although the server answers.
  RecoveryStep failed(int song, Duration position) {
    final sameSpot = song == _song && (position - _at).abs() < const Duration(seconds: 5);
    _songFails = sameSpot ? _songFails + 1 : 1;
    _song = song;
    _at = position;
    if (_songFails < 2) return RecoveryStep.retry;
    _songFails = 0;
    _song = null;
    return ++_bad >= maxBadSongs ? RecoveryStep.stop : RecoveryStep.skip;
  }

  /// Music has been playing for a while: earlier trouble no longer counts.
  void playedWell() => _bad = 0;
}

enum RecoveryStep { retry, skip, stop }
