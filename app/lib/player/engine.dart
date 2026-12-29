import 'package:flutter/widgets.dart';

import '../services/player_prefs.dart';
import 'tracks.dart';

/// The bare video player underneath [PlaybackController]. The app uses
/// [MediaKitEngine]; tests use one without libmpv.
abstract class MediaEngine {
  Stream<Duration> get position;
  Stream<Duration> get duration;
  Stream<bool> get playing;
  Stream<bool> get buffering;
  Stream<bool> get completed;
  Stream<String> get error;

  /// Fires when the list of tracks in the file is known or changes.
  Stream<void> get tracks;

  List<MediaTrack> get audioTracks;
  List<MediaTrack> get subtitleTracks;
  String get audioId;

  /// The embedded subtitle that is on, or null.
  String? get subtitleId;

  Future<void> open(String url, {Duration start = Duration.zero, bool play = true});
  Future<void> play();
  Future<void> pause();
  Future<void> seek(Duration to);
  Future<void> setAudio(String id);

  /// An embedded subtitle; null turns subtitles off.
  Future<void> setSubtitle(String? id);
  Future<void> addSubtitle(String url, {String? title, String? language});
  Future<void> setSubtitleDelay(int ms);

  /// How subtitles look from now on.
  void setSubtitleLook(PlayerPrefs prefs);
  Future<void> setVolume(double percent);
  Future<void> dispose();

  /// The picture itself.
  Widget view();
}
