import '../core/api.dart';

/// An audio or subtitle track the way the player engine reports it.
class MediaTrack {
  final String id;
  final String? title;
  final String? language;
  final String? codec;
  const MediaTrack(this.id, {this.title, this.language, this.codec});

  /// Subtitles that are drawings (Blu-ray, dvd, broadcasts), not text.
  bool get picture => const {'hdmv_pgs_subtitle', 'dvd_subtitle', 'dvb_subtitle', 'xsub'}.contains(codec);

  String get label {
    final parts = [title, language].where((x) => x != null && x.isNotEmpty).join(' · ');
    return parts.isEmpty ? 'Spoor $id' : parts;
  }
}

const _lang3 = {'nld': 'nl', 'dut': 'nl', 'eng': 'en', 'ger': 'de', 'deu': 'de', 'fre': 'fr', 'fra': 'fr', 'spa': 'es', 'ita': 'it', 'jpn': 'ja', 'kor': 'ko', 'chi': 'zh', 'zho': 'zh', 'por': 'pt', 'tur': 'tr', 'pol': 'pl', 'swe': 'sv', 'nor': 'no', 'dan': 'da', 'fin': 'fi', 'rus': 'ru', 'ara': 'ar', 'hin': 'hi'};

const _names = {'nl': 'Nederlands', 'en': 'Engels', 'de': 'Duits', 'fr': 'Frans', 'es': 'Spaans', 'it': 'Italiaans', 'ja': 'Japans', 'ko': 'Koreaans', 'zh': 'Chinees', 'pt': 'Portugees', 'tr': 'Turks', 'pl': 'Pools', 'sv': 'Zweeds', 'no': 'Noors', 'da': 'Deens', 'fi': 'Fins', 'ru': 'Russisch', 'ar': 'Arabisch', 'hi': 'Hindi'};

/// What the menu calls one of the server's `burnSubs`.
String pictureLabel(Json s) {
  final lang = normLang(s['lang']), title = (s['title'] ?? '').toString();
  return '${lang.isEmpty ? 'Onbekende taal' : _names[lang] ?? lang.toUpperCase()}${s['forced'] == true ? ' (geforceerd)' : ''}${title.isEmpty ? '' : ' · $title'}';
}

/// "jpn", "ja" and "ja-JP" are the same language; '' when unknown.
String normLang(Object? lang) {
  final l = (lang ?? '').toString().toLowerCase().trim();
  if (l.isEmpty || l == 'und') return '';
  final base = l.split(RegExp(r'[-_]')).first;
  return _lang3[base] ?? base;
}

/// The track the viewer picked by hand: the language carries over to other
/// episodes, the place in the file tells two tracks of one language apart.
class AudioWish {
  final String lang;
  final int ordinal;
  const AudioWish(this.lang, this.ordinal);
}

/// Which of [langs] (one entry per audio track, in file order) fits; -1 to keep the default.
int pickAudio(List<String?> langs, {AudioWish? wish, String prefLang = '', bool sameFile = false}) {
  final norm = [for (final l in langs) normLang(l)];
  if (wish != null) {
    final there = wish.ordinal >= 0 && wish.ordinal < norm.length;
    if (there && (sameFile || (wish.lang.isNotEmpty && norm[wish.ordinal] == wish.lang))) return wish.ordinal;
    if (wish.lang.isNotEmpty) {
      final i = norm.indexOf(wish.lang);
      if (i >= 0) return i;
    }
  }
  final pref = normLang(prefLang);
  return pref.isEmpty ? -1 : norm.indexOf(pref);
}

/// Subtitles off, or a language (and, within the same file, the exact label).
class SubWish {
  final String lang;
  final String? label;
  final String? embeddedId;
  const SubWish(this.lang, {this.label, this.embeddedId});
  static const off = SubWish('');
  bool get isOff => lang.isEmpty && label == null && embeddedId == null;
}

/// Result of [pickSubtitle]: one of the two is set, or neither for "off".
class SubPick {
  final Json? server;
  final MediaTrack? embedded;
  const SubPick({this.server, this.embedded});
}

SubPick pickSubtitle(SubWish wish, List<Json> server, List<MediaTrack> embedded, {bool sameFile = false}) {
  if (wish.isOff) return const SubPick();
  if (sameFile) {
    final e = embedded.where((t) => t.id == wish.embeddedId).firstOrNull;
    if (e != null) return SubPick(embedded: e);
    final s = wish.label == null ? null : server.where((s) => s['label']?.toString() == wish.label).firstOrNull;
    if (s != null) return SubPick(server: s);
  }
  if (wish.lang.isEmpty) return const SubPick();
  // "Forced" lines only cover the foreign parts of a film: the last resort.
  final mine = server.where((s) => normLang(s['lang']) == wish.lang);
  final whole = mine.where((s) => s['forced'] != true).firstOrNull;
  if (whole != null) return SubPick(server: whole);
  final e = embedded.where((t) => normLang(t.language) == wish.lang).firstOrNull;
  return e != null ? SubPick(embedded: e) : SubPick(server: mine.firstOrNull);
}

/// Whether the player's words mean that it cannot show this file, rather than
/// that it could not get at it.
bool cannotPlay(String error) => RegExp(r'recogni[sz]e file format|initiali[sz]e .*(decoder|codec)|open codec|no video or audio streams', caseSensitive: false).hasMatch(error);

/// Keeps the viewer's quality when switching to a file that may not offer it:
/// the same, else the nearest lower one, else the original.
String carryQuality(String wanted, List<String> offered) {
  if (wanted == 'original' || offered.isEmpty || offered.contains(wanted)) return wanted;
  final want = int.tryParse(wanted) ?? 0;
  final lower = offered.map(int.tryParse).whereType<int>().where((q) => q <= want).toList()..sort();
  return lower.isEmpty ? 'original' : '${lower.last}';
}

/// Whether playback that stopped at [position] really reached the end. A dropped
/// connection also looks like "end of file" to the player.
bool isRealEnd({required double position, required double duration, double? credits}) {
  if (duration <= 0) return true; // nothing to compare with
  if (credits != null && credits > 0 && position >= credits) return true;
  final slack = duration * 0.1 < 15 ? duration * 0.1 : 15.0;
  return position >= duration - slack;
}

/// Seconds per press while a remote's arrow is held down: slow first, then faster.
double seekStep(int repeats) => repeats < 5 ? 10 : repeats < 15 ? 30 : repeats < 40 ? 60 : 120;

/// Where to continue. The server keeps "watched" when a title is watched again,
/// so a position after that still counts.
double resumePosition(Json? progress) {
  final at = numOf(progress?['position']), total = numOf(progress?['duration']);
  if (at <= 0 || (total > 0 && at / total > 0.98)) return 0;
  return at;
}
