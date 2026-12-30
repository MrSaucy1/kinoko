import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show ScrollDirection;
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';

import '../data/library.dart';
import '../data/models.dart';
import '../player/handler.dart';
import '../widgets/cover.dart';
import 'player.dart';

void showLyrics(BuildContext context) => showTallSheet(context, color: K.bg, builder: (_) => const LyricsScreen());

/// The words of what plays now; moves on with the music.
class LyricsScreen extends StatefulWidget {
  const LyricsScreen({super.key});
  @override
  State<LyricsScreen> createState() => _LyricsScreenState();
}

class _LyricsScreenState extends State<LyricsScreen> {
  Track? _track = audio.current;
  late Future<Json> _future = _fetch();
  final _keys = <int, GlobalKey>{};
  final _subs = <StreamSubscription<Object?>>[];
  List<Json> _lines = [];
  int _at = -1;

  /// Somebody scrolls: do not pull the page away for a moment.
  bool _reading = false;
  Timer? _read;

  Future<Json> _fetch() async => _track == null ? {} : musicGet('/api/music/tracks/${_track!.id}/lyrics');

  @override
  void initState() {
    super.initState();
    _subs.add(audio.positionStream.listen(_onPosition));
    _subs.add(audio.mediaItem.listen((_) {
      final now = audio.current;
      if (now == null || now.id == _track?.id || !mounted) return;
      setState(() {
        _track = now;
        _lines = [];
        _keys.clear();
        _at = -1;
        _reading = false;
        _future = _fetch();
      });
    }));
  }

  @override
  void dispose() {
    _read?.cancel();
    for (final s in _subs) {
      s.cancel();
    }
    super.dispose();
  }

  void _onPosition(Duration p) {
    if (_lines.isEmpty || !mounted) return;
    final s = p.inMilliseconds / 1000 + 0.2;
    var i = -1;
    for (var k = 0; k < _lines.length && numOf(_lines[k]['t']) <= s; k++) {
      i = k;
    }
    if (i == _at) return;
    setState(() => _at = i);
    _follow();
  }

  /// Keeps the line being sung at a third of the height.
  void _follow() {
    final ctx = _keys[_at]?.currentContext;
    if (ctx != null && !_reading) Scrollable.ensureVisible(ctx, alignment: 0.33, duration: K.dur(context, const Duration(milliseconds: 300)), curve: K.ease);
  }

  bool _onScroll(UserScrollNotification n) {
    if (n.direction == ScrollDirection.idle) return false;
    _reading = true;
    _read?.cancel();
    _read = Timer(const Duration(seconds: 4), () {
      _reading = false;
      if (mounted) _follow();
    });
    return false;
  }

  Widget _line(BuildContext context, int i) {
    final words = (_lines[i]['text'] ?? '').toString(), now = i == _at;
    return Semantics(
      button: true,
      selected: now,
      child: InkWell(
        key: _keys[i] ??= GlobalKey(),
        // Tap a line to jump there.
        onTap: () {
          _reading = false;
          audio.seek(Duration(milliseconds: (numOf(_lines[i]['t']) * 1000).round()));
        },
        child: Container(
          constraints: const BoxConstraints(minHeight: K.touch),
          alignment: Alignment.centerLeft,
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 8),
          child: AnimatedOpacity(
            opacity: now ? 1 : (i < _at ? .72 : .55),
            duration: K.dur(context, const Duration(milliseconds: 240)),
            child: AnimatedScale(
              scale: now ? 1 : .96,
              alignment: Alignment.centerLeft,
              duration: K.dur(context, const Duration(milliseconds: 300)),
              curve: KMotion.soft,
              child: words.isEmpty ? const Icon(Icons.music_note_rounded, size: 28, semanticLabel: 'Muziek') : Text(words, style: K.page.copyWith(fontSize: 25, height: 1.25, color: Colors.white, fontVariations: const [FontVariation('wdth', 92)])),
            ),
          ),
        ),
      ),
    );
  }

  Widget _words(BuildContext context, Json d) {
    _lines = listOf(d['lines']);
    final plain = (d['plain'] ?? '').toString(), below = MediaQuery.paddingOf(context).bottom;
    if (_lines.isEmpty && plain.isEmpty) {
      return const KEmpty('Geen songtekst gevonden', 'Zet een .lrc-bestand met dezelfde naam naast het nummer op de server, dan staat de tekst hier. De beheerder kan songteksten ook online laten opzoeken.', padding: EdgeInsets.all(20));
    }
    if (_lines.isEmpty) return SingleChildScrollView(padding: EdgeInsets.fromLTRB(20, 8, 20, 40 + below), child: SizedBox(width: double.infinity, child: Text(plain, style: K.story.copyWith(fontSize: 18))));
    // Also when it is paused, and no new position comes.
    if (_at < 0) WidgetsBinding.instance.addPostFrameCallback((_) => _onPosition(audio.position));
    return NotificationListener<UserScrollNotification>(
      onNotification: _onScroll,
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(0, 16, 0, MediaQuery.sizeOf(context).height * .5),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [for (var i = 0; i < _lines.length; i++) _line(context, i)]),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => CoverTint(
        _track?.cover,
        builder: (context, c) => Material(
          color: K.bg,
          child: Stack(children: [
            Positioned.fill(child: TintLayer(BoxDecoration(color: coverTint(c, KTint.album)))),
            Column(children: [
              SheetTop(_track?.title ?? 'Songtekst', sub: _track?.artist ?? ''),
              Expanded(
                child: Loader<Json>(
                  key: ValueKey(_track?.id), // no old words under a new title while loading
                  future: _future,
                  onRetry: () => setState(() {
                    _future = _fetch();
                  }),
                  skeleton: Padding(
                    padding: const EdgeInsets.all(20),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [for (final w in const [.8, .6, .7, .5]) Padding(padding: const EdgeInsets.only(bottom: 24), child: FractionallySizedBox(widthFactor: w, child: Opacity(opacity: .6, child: KSkeleton.block(height: 22))))]),
                  ),
                  builder: _words,
                ),
              ),
            ]),
          ]),
        ),
      );
}
