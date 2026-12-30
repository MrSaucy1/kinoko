import 'package:flutter/foundation.dart';

import '../player/handler.dart';
import 'models.dart';

/// The list a song was started from: an album, a playlist, a mix.
@immutable
class PlaySource {
  final String kind;
  final int id;
  final String name;
  const PlaySource(this.kind, this.id, this.name);
  @override
  bool operator ==(Object other) => other is PlaySource && other.kind == kind && other.id == id && (id != 0 || other.name == name);
  @override
  int get hashCode => Object.hash(kind, id);
}

/// Remembers for the screens from which list the music comes. The player itself does not need it:
/// it only knows its queue, and every place in that queue has a number of its own.
class NowFrom extends ChangeNotifier {
  NowFrom._();
  static final instance = NowFrom._();
  PlaySource? _source;
  Set<int> _places = const {};
  int _turn = 0;

  int? get _place {
    final i = audio.currentIndex;
    return i == null ? null : audio.entries[i].uid;
  }

  /// Null when the song was added to the queue by itself, or the queue came from elsewhere.
  PlaySource? get source => _places.contains(_place) ? _source : null;

  /// What to call the place where the current song comes from.
  String get label {
    final s = source;
    if (s != null) return s.name;
    if (audio.entries.any((e) => _places.contains(e.uid))) return 'Uit de wachtrij';
    return audio.current?.album ?? '';
  }

  /// Plays [tracks] and notes that they come [from] there.
  Future<void> play(PlaySource? from, List<Track> tracks, {int index = 0, bool exact = false, bool? shuffle}) async {
    final turn = ++_turn;
    await audio.playTracks(tracks, index: index, exact: exact, shuffle: shuffle);
    // Somebody else, or another tap, was quicker.
    if (turn != _turn || !tracks.any((t) => t.id == audio.current?.id)) return;
    _source = from;
    _places = {for (final e in audio.entries) e.uid};
    notifyListeners();
  }

  void forget() {
    _source = null;
    _places = const {};
    notifyListeners();
  }
}
