import 'package:flutter/material.dart';
import 'package:media_kit/media_kit.dart';
import 'package:media_kit_video/media_kit_video.dart';

import '../services/player_prefs.dart';
import 'engine.dart';
import 'tracks.dart';

/// Subtitles as text are drawn by media_kit, not by mpv. The sizes are for a
/// 1920x1080 screen; media_kit makes them fit smaller ones.
SubtitleViewConfiguration subtitleLook(PlayerPrefs p) {
  final shadow = p['subBackground'] == 'shadow';
  return SubtitleViewConfiguration(
    style: TextStyle(
      height: 1.4,
      fontSize: switch (p['subSize']) { 'small' => 26, 'large' => 42, 'huge' => 54, _ => 32 },
      color: p['subColor'] == 'yellow' ? const Color(0xFFFFE066) : const Color(0xFFFFFFFF),
      backgroundColor: p['subBackground'] == 'box' ? const Color(0xAA000000) : null,
      shadows: shadow ? const [Shadow(blurRadius: 4), Shadow(blurRadius: 4, offset: Offset(1, 1)), Shadow(blurRadius: 8)] : null,
    ),
    padding: EdgeInsets.fromLTRB(16, 0, 16, p['subPosition'] == 'high' ? 96 : 24),
  );
}

/// libmpv through media_kit.
class MediaKitEngine implements MediaEngine {
  final Player _player = Player(configuration: const PlayerConfiguration(title: 'Kinoko'));
  late final VideoController _video = VideoController(_player);
  Future<void>? _setup;

  /// The server may take up to 45 s for a segment it still has to convert.
  /// media_kit's default of 5 s makes mpv skip such a segment: missing film.
  Future<void> _prepare() => _setup ??= _set('network-timeout', '60');

  Future<void> _set(String name, String value) async {
    final p = _player.platform;
    if (p is! NativePlayer) return;
    try {
      await p.setProperty(name, value);
    } catch (_) {
      // Only a preference; playback works without it.
    }
  }

  static bool _real(String id) => id != 'auto' && id != 'no';

  @override
  Stream<Duration> get position => _player.stream.position;
  @override
  Stream<Duration> get duration => _player.stream.duration;
  @override
  Stream<bool> get playing => _player.stream.playing;
  @override
  Stream<bool> get buffering => _player.stream.buffering;
  @override
  Stream<bool> get completed => _player.stream.completed;
  @override
  Stream<String> get error => _player.stream.error;
  @override
  Stream<void> get tracks => _player.stream.tracks;

  @override
  List<MediaTrack> get audioTracks => [for (final t in _player.state.tracks.audio) if (_real(t.id)) MediaTrack(t.id, title: t.title, language: t.language)];
  @override
  List<MediaTrack> get subtitleTracks => [for (final t in _player.state.tracks.subtitle) if (_real(t.id) && !t.uri) MediaTrack(t.id, title: t.title, language: t.language, codec: t.codec)];
  @override
  String get audioId => _player.state.track.audio.id;
  @override
  String? get subtitleId {
    final s = _player.state.track.subtitle;
    return s.uri || !_real(s.id) ? null : s.id;
  }

  @override
  Future<void> open(String url, {Duration start = Duration.zero, bool play = true}) async {
    await _prepare();
    await _player.open(Media(url, start: start), play: play);
  }

  @override
  Future<void> play() => _player.play();
  @override
  Future<void> pause() => _player.pause();
  @override
  Future<void> seek(Duration to) => _player.seek(to);
  @override
  Future<void> setAudio(String id) async {
    final t = _player.state.tracks.audio.where((t) => t.id == id).firstOrNull;
    if (t != null) await _player.setAudioTrack(t);
  }

  @override
  Future<void> setSubtitle(String? id) async {
    final t = id == null ? null : _player.state.tracks.subtitle.where((t) => t.id == id).firstOrNull;
    await _player.setSubtitleTrack(t ?? SubtitleTrack.no());
  }

  @override
  Future<void> addSubtitle(String url, {String? title, String? language}) => _player.setSubtitleTrack(SubtitleTrack.uri(url, title: title, language: language));

  /// mpv shifts subtitles itself; positive = later.
  @override
  Future<void> setSubtitleDelay(int ms) => _set('sub-delay', (ms / 1000).toStringAsFixed(3));
  final _look = ValueNotifier(const SubtitleViewConfiguration());
  final _videoKey = GlobalKey<VideoState>();

  @override
  void setSubtitleLook(PlayerPrefs prefs) {
    _look.value = subtitleLook(prefs);
    // The padding is only read when the text is first drawn, so say it again.
    _videoKey.currentState?.setSubtitleViewPadding(_look.value.padding);
  }

  @override
  Future<void> setVolume(double percent) => _player.setVolume(percent);
  @override
  Future<void> dispose() {
    _look.dispose();
    return _player.dispose();
  }

  @override
  Widget view() => ValueListenableBuilder(
        valueListenable: _look,
        builder: (_, look, __) => Video(key: _videoKey, controller: _video, controls: NoVideoControls, fill: Colors.black, subtitleViewConfiguration: look),
      );
}
