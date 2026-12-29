import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko/player/tracks.dart';

void main() {
  test('only the end of the film is the end', () {
    expect(isRealEnd(position: 1190, duration: 1200), isTrue);
    expect(isRealEnd(position: 700, duration: 1200), isFalse);
    expect(isRealEnd(position: 1100, duration: 1200, credits: 1090), isTrue);
    expect(isRealEnd(position: 20, duration: 40), isFalse); // short clips too
  });

  test('a chosen audio language carries over, a chosen track only within the file', () {
    expect(pickAudio(['eng', 'jpn'], wish: const AudioWish('ja', 5)), 1);
    expect(pickAudio(['en', 'en', 'ja'], wish: const AudioWish('en', 1)), 1); // the commentary track
    expect(pickAudio(['en', 'en'], wish: const AudioWish('', 1)), -1);
    expect(pickAudio(['en', null], wish: const AudioWish('', 1), sameFile: true), 1);
    expect(pickAudio(['en', 'nl'], prefLang: 'nld'), 1);
    expect(pickAudio(['en'], wish: const AudioWish('ja', 0), prefLang: 'en'), 0);
  });

  test('quality carries over to what the next file offers', () {
    expect(carryQuality('480', ['original', '720', '480']), '480');
    expect(carryQuality('1080', ['original', '720', '480']), '720');
    expect(carryQuality('360', ['original', '720']), 'original');
    expect(carryQuality('720', []), '720');
  });

  test('subtitles: same language in the next file, server first', () {
    final server = [{'lang': 'en', 'label': 'English'}, {'lang': 'nl', 'label': 'Nederlands'}];
    expect(pickSubtitle(const SubWish('nl'), server, const []).server?['label'], 'Nederlands');
    expect(pickSubtitle(const SubWish('ja'), server, const [MediaTrack('3', language: 'jpn')]).embedded?.id, '3');
    expect(pickSubtitle(SubWish.off, server, const []).server, isNull);
  });

  test('a second viewing keeps its place, a finished one starts over', () {
    expect(resumePosition({'position': 700, 'duration': 6000, 'watched': true}), 700);
    expect(resumePosition({'position': 0, 'duration': 6000, 'watched': true}), 0);
    expect(resumePosition(null), 0);
  });
}
