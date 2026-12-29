import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:kinoko/player/engine.dart';
import 'package:kinoko/player/tracks.dart';
import 'package:kinoko/services/player_prefs.dart';

/// A player that does what the test says, with the event order of media_kit:
/// opening first resets everything to zero, then the new file reports its duration.
class FakeEngine implements MediaEngine {
  final _position = StreamController<Duration>.broadcast(sync: true), _duration = StreamController<Duration>.broadcast(sync: true);
  final _playing = StreamController<bool>.broadcast(sync: true), _buffering = StreamController<bool>.broadcast(sync: true), _completed = StreamController<bool>.broadcast(sync: true);
  final _error = StreamController<String>.broadcast(sync: true);
  final _tracks = StreamController<void>.broadcast(sync: true);

  /// Everything asked of the engine, in order.
  final log = <String>[];
  final opened = <({String url, double start, bool play})>[];
  final seeks = <double>[];

  /// What the next file looks like; null: it never loads.
  double? nextDuration = 1200;
  List<MediaTrack> nextAudio = const [], nextSubs = const [];
  bool isPlaying = false, disposed = false, loaded = false;

  void at(double s) => _position.add(Duration(milliseconds: (s * 1000).round()));
  void end() {
    isPlaying = false;
    _playing.add(false);
    _completed.add(true);
  }

  void fail(String e) => _error.add(e);
  void loadedNow(double duration) {
    loaded = true;
    audioTracks = nextAudio;
    subtitleTracks = nextSubs;
    _tracks.add(null);
    _duration.add(Duration(milliseconds: (duration * 1000).round()));
    _buffering.add(false);
  }

  @override
  Stream<Duration> get position => _position.stream;
  @override
  Stream<Duration> get duration => _duration.stream;
  @override
  Stream<bool> get playing => _playing.stream;
  @override
  Stream<bool> get buffering => _buffering.stream;
  @override
  Stream<bool> get completed => _completed.stream;
  @override
  Stream<String> get error => _error.stream;
  @override
  Stream<void> get tracks => _tracks.stream;

  @override
  List<MediaTrack> audioTracks = const [];
  @override
  List<MediaTrack> subtitleTracks = const [];
  @override
  String audioId = 'auto';
  @override
  String? subtitleId;
  String? serverSub;

  @override
  Future<void> open(String url, {Duration start = Duration.zero, bool play = true}) async {
    opened.add((url: url, start: start.inMilliseconds / 1000, play: play));
    log.add('open');
    loaded = false;
    audioTracks = subtitleTracks = const [];
    audioId = 'auto';
    subtitleId = serverSub = null;
    _completed.add(false);
    _position.add(Duration.zero);
    _duration.add(Duration.zero);
    isPlaying = play;
    _playing.add(play);
    _buffering.add(true);
    final d = nextDuration;
    if (d != null) Timer(const Duration(milliseconds: 50), () => disposed ? null : loadedNow(d));
  }

  @override
  Future<void> play() async {
    log.add('play');
    isPlaying = true;
    _playing.add(true);
  }

  @override
  Future<void> pause() async {
    log.add('pause');
    isPlaying = false;
    _playing.add(false);
  }

  @override
  Future<void> seek(Duration to) async => seeks.add(to.inMilliseconds / 1000);
  @override
  Future<void> setAudio(String id) async => audioId = id;
  @override
  Future<void> setSubtitle(String? id) async {
    subtitleId = id;
    serverSub = null;
  }

  @override
  Future<void> addSubtitle(String url, {String? title, String? language}) async {
    // mpv refuses this while no file is loaded.
    if (loaded) serverSub = title;
  }

  @override
  Future<void> setSubtitleDelay(int ms) async => log.add('delay $ms');
  @override
  void setSubtitleLook(PlayerPrefs prefs) => log.add('look ${prefs['subSize']}');
  @override
  Future<void> setVolume(double percent) async => log.add('volume $percent');
  @override
  Future<void> dispose() async => disposed = true;
  @override
  Widget view() => const SizedBox.expand();
}
