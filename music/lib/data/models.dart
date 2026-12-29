import 'package:audio_service/audio_service.dart';
import 'package:flutter/foundation.dart';
import 'package:kinoko_core/api.dart';

/// One song, as the server describes it.
class Track {
  final int id, artistId, albumId, trackNo, discNo;
  final String title, artist, album;
  final double duration;
  final String? cover;
  final bool explicit;
  final double? gainTrack, gainAlbum;

  /// Present when the track was loaded as part of a playlist.
  final int? itemId;

  const Track({required this.id, required this.title, required this.artist, required this.artistId, required this.album, required this.albumId, this.trackNo = 0, this.discNo = 1, this.duration = 0, this.cover, this.explicit = false, this.gainTrack, this.gainAlbum, this.itemId});

  factory Track.fromJson(Json j) => Track(
        id: (j['id'] as num).toInt(),
        title: (j['title'] ?? '').toString(),
        artist: (j['artist'] ?? '').toString(),
        artistId: (j['artistId'] as num?)?.toInt() ?? 0,
        album: (j['album'] ?? '').toString(),
        albumId: (j['albumId'] as num?)?.toInt() ?? 0,
        trackNo: (j['trackNo'] as num?)?.toInt() ?? 0,
        discNo: (j['discNo'] as num?)?.toInt() ?? 1,
        duration: numOf(j['duration']),
        cover: j['cover'] as String?,
        explicit: j['explicit'] == true,
        gainTrack: ((j['gain'] as Json?)?['track'] as num?)?.toDouble(),
        gainAlbum: ((j['gain'] as Json?)?['album'] as num?)?.toDouble(),
        itemId: (j['itemId'] as num?)?.toInt(),
      );

  /// Straight after [before] on the same album, also from one disc to the next.
  bool follows(Track before) => albumId > 0 && albumId == before.albumId && (discNo == before.discNo ? trackNo == before.trackNo + 1 : discNo == before.discNo + 1 && trackNo == 1);

  Json toJson() => {'id': id, 'title': title, 'artist': artist, 'artistId': artistId, 'album': album, 'albumId': albumId, 'trackNo': trackNo, 'discNo': discNo, 'duration': duration, 'cover': cover, 'explicit': explicit, 'gain': {'track': gainTrack, 'album': gainAlbum}};

  /// What the system (notification, lock screen, Android Auto) shows.
  MediaItem toMediaItem() => MediaItem(
        id: '$id',
        title: title,
        artist: artist,
        album: album,
        duration: duration > 0 ? Duration(milliseconds: (duration * 1000).round()) : null,
        artUri: cover == null ? null : Uri.tryParse(api.abs(cover)!),
        extras: {'track': toJson()},
      );

  static Track? ofItem(MediaItem? item) {
    final j = item?.extras?['track'];
    return j is Map ? Track.fromJson(Map<String, dynamic>.from(j)) : null;
  }
}

List<Track> tracksOf(Object? list) => [for (final j in listOf(list)) Track.fromJson(j)];

/// Which tracks the user likes. Changes show at once; the server follows, and
/// a refusal puts the heart back.
class Likes extends ChangeNotifier {
  Likes._();
  static final instance = Likes._();
  final _liked = <int>{};
  final _sending = <int>{};
  final _touched = <int, int>{};

  /// Counts the user's own changes. An answer asked for before a change does not undo it.
  int mark = 0;

  /// Bumped after a change has reached the server.
  final saved = ValueNotifier<int>(0);

  bool has(int id) => _liked.contains(id);

  /// Takes over the hearts from a fresh server answer, wherever the tracks are in it.
  void learn(Object? json, {int? since}) {
    final from = since ?? mark;
    var changed = false;
    void walk(Object? v) {
      if (v is List) {
        v.forEach(walk);
      } else if (v is Map) {
        final id = v['id'], liked = v['liked'];
        if (id is num && liked is bool) {
          final i = id.toInt();
          if (_sending.contains(i) || (_touched[i] ?? 0) > from) return;
          if (liked ? _liked.add(i) : _liked.remove(i)) changed = true;
        } else {
          v.values.forEach(walk);
        }
      }
    }

    walk(json);
    if (changed) notifyListeners();
  }

  void _set(int id, bool liked) {
    liked ? _liked.add(id) : _liked.remove(id);
    _touched[id] = ++mark;
    notifyListeners();
  }

  /// Quick taps are sent one after the other, so the last one always wins.
  Future<bool> toggle(int id) async {
    final before = _liked.contains(id);
    _set(id, !before);
    if (!_sending.add(id)) return !before;
    final session = api.token;
    var onServer = before;
    try {
      while (session == api.token && _liked.contains(id) != onServer) {
        final want = _liked.contains(id);
        want ? await api.put('/api/music/likes/$id') : await api.delete('/api/music/likes/$id');
        onServer = want;
      }
      if (onServer != before) saved.value++;
    } catch (_) {
      if (session == api.token) _set(id, onServer);
      rethrow;
    } finally {
      _sending.remove(id);
    }
    return onServer;
  }

  /// Another account: its hearts are not ours.
  void clear() {
    _liked.clear();
    _touched.clear();
    notifyListeners();
  }
}

/// User settings of the music app.
class MusicPrefs {
  static const qualities = {'original': 'Origineel', '320': 'Hoog (320 kbps)', '160': 'Normaal (160 kbps)', '96': 'Zuinig (96 kbps)'};
  static String _s(String k, String d) => api.prefs.getString(k) ?? d;

  /// Separate choices for wifi and for mobile data.
  static String get qualityWifi => _s('music_quality', 'original');
  static set qualityWifi(String v) => api.prefs.setString('music_quality', v);
  static String get qualityMobile => _s('music_quality_mobile', '160');
  static set qualityMobile(String v) => api.prefs.setString('music_quality_mobile', v);

  /// The quality to ask for right now.
  static String get quality => Net.onWifi ? qualityWifi : qualityMobile;

  /// Seconds of crossfade between tracks; 0 = off.
  static int get crossfade => (api.prefs.getInt('music_crossfade') ?? 0).clamp(0, 12);
  static set crossfade(int v) => api.prefs.setInt('music_crossfade', v.clamp(0, 12));

  /// Volume levelling: 'track', 'album' or 'off'.
  static String get normalize => _s('music_normalize', 'track');
  static set normalize(String v) => api.prefs.setString('music_normalize', v);

  /// Keep playing similar music when the queue runs out.
  static bool get autoplay => api.prefs.getBool('music_autoplay') ?? true;
  static set autoplay(bool v) => api.prefs.setBool('music_autoplay', v);

  static String get downloadQuality => _s('music_dl_quality', '320');
  static set downloadQuality(String v) => api.prefs.setString('music_dl_quality', v);
  static bool get downloadWifiOnly => api.prefs.getBool('music_dl_wifi') ?? true;
  static set downloadWifiOnly(bool v) => api.prefs.setBool('music_dl_wifi', v);

  /// Storage limit for downloads in MB; 0 = no limit.
  static int get downloadLimitMb => api.prefs.getInt('music_dl_limit') ?? 4096;
  static set downloadLimitMb(int v) => api.prefs.setInt('music_dl_limit', v);
}

/// Whether the device is on wifi (or cable) rather than mobile data. Kept up to date in main().
class Net {
  static bool onWifi = true;
  static final changed = ValueNotifier<int>(0);
}
