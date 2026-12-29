import 'dart:async';

import 'package:audio_session/audio_session.dart';

import 'controller.dart';

/// Shares the phone's sound with other apps: ours stops their music, a call
/// pauses the film, and pulling out the headphones does too.
class AudioFocus {
  AudioFocus(this.c) {
    c.addListener(_onChange);
    _init();
  }

  final PlaybackController c;
  final _subs = <StreamSubscription<dynamic>>[];
  AudioSession? _session;
  bool _active = false, _resume = false, _gone = false;

  Future<void> _init() async {
    try {
      final s = await AudioSession.instance;
      await s.configure(const AudioSessionConfiguration(
        avAudioSessionCategory: AVAudioSessionCategory.playback,
        avAudioSessionMode: AVAudioSessionMode.moviePlayback,
        androidAudioAttributes: AndroidAudioAttributes(contentType: AndroidAudioContentType.movie, usage: AndroidAudioUsage.media),
        androidAudioFocusGainType: AndroidAudioFocusGainType.gain,
      ));
      if (_gone) return;
      _session = s;
      _subs.add(s.interruptionEventStream.listen((e) {
        if (e.type == AudioInterruptionType.duck) {
          c.engine.setVolume(e.begin ? 30 : 100);
        } else if (e.begin) {
          _resume = c.wantsToPlay && e.type == AudioInterruptionType.pause;
          _active = false;
          if (c.wantsToPlay) c.pause();
        } else if (_resume) {
          _resume = false;
          c.play();
        }
      }));
      _subs.add(s.becomingNoisyEventStream.listen((_) {
        if (c.wantsToPlay) c.pause();
      }));
      _onChange();
    } catch (_) {
      // No audio session on this platform: the film simply plays.
    }
  }

  void _onChange() {
    if (_session == null || _active || !c.wantsToPlay) return;
    _active = true;
    _session!.setActive(true).catchError((_) => false);
  }

  void dispose() {
    _gone = true;
    c.removeListener(_onChange);
    for (final s in _subs) {
      s.cancel();
    }
    if (_active) _session?.setActive(false).catchError((_) => false);
  }
}
