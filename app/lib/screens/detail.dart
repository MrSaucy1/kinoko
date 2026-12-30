import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/theme.dart';
import '../player/tracks.dart';
import '../services/device.dart';
import '../services/downloads.dart';
import '../services/seasons.dart';
import 'social.dart';
import '../widgets/cards.dart';
import '../widgets/common.dart';
import '../widgets/page_head.dart';
import '../widgets/trailer.dart';
import '../widgets/tv.dart';
import 'browse.dart';
import 'player.dart';

/// [card]: what is known of the title already; the page shows that while the rest is on its way.
/// [hero]: the poster grows from the card with that name.
Future<void> openDetail(BuildContext context, int id, {Json? card, String? hero}) => Navigator.push(context, detailRoute(context, id, card: card, hero: hero));

Route<void> detailRoute(BuildContext context, int id, {Json? card, String? hero}) {
  final level = Motion.of(context), grows = hero != null && !Device.isTv && level != MotionLevel.off;
  return PageRouteBuilder<void>(
    pageBuilder: (_, __, ___) => DetailScreen(id, card: card, hero: grows ? hero : null),
    transitionDuration: level == MotionLevel.off || Device.isTv && level == MotionLevel.simple ? Duration.zero : grows ? KMotion.hero : KMotion.base,
    reverseTransitionDuration: level == MotionLevel.off || Device.isTv && level == MotionLevel.simple ? Duration.zero : grows ? KMotion.hero : const Duration(milliseconds: 160),
    transitionsBuilder: (_, a, __, child) => FadeTransition(opacity: grows ? a.drive(CurveTween(curve: const Interval(0, .72))) : a, child: child),
  );
}

class DetailScreen extends StatefulWidget {
  final int id;
  final Json? card;
  final String? hero;
  const DetailScreen(this.id, {super.key, this.card, this.hero});
  @override
  State<DetailScreen> createState() => _DetailScreenState();
}

class _DetailScreenState extends State<DetailScreen> {
  late Future<Json> _future = _fetch();
  int? _fileId;
  String? _quality; // null: the default for this network
  String _shownQuality = 'original';
  int? _season;
  String? _seasonError;
  int _turn = 1; // which way the episodes come in
  bool _trailer = false;
  final _scroll = ScrollController();

  /// With only the season to continue in, and the one that is on screen.
  Future<Json> _fetch() async {
    final d = await api.get(titlePath(widget.id));
    final s = _seasonOf(d, _season);
    if (s != null && seasonMissing(s)) await loadSeason(widget.id, s);
    return d;
  }

  static Json? _seasonOf(Json d, int? season) => listOf(d['seasons']).where((s) => s['season'] == season).firstOrNull;

  Future<void> _pickSeason(Json d, int season) async {
    setState(() {
      _turn = season < (_season ?? season) ? -1 : 1;
      _season = season;
      _seasonError = null;
    });
    final s = _seasonOf(d, season);
    if (s == null || !seasonMissing(s)) return;
    try {
      await loadSeason(widget.id, s);
      if (mounted) setState(() {});
    } catch (e) {
      if (mounted && _season == season) setState(() => _seasonError = '$e');
    }
  }

  @override
  void initState() {
    super.initState();
    QualityPrefs.current().then((q) {
      if (mounted) setState(() => _shownQuality = q);
    });
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  void _reload() {
    setState(() {
      _future = _fetch();
    });
  }

  Future<void> _play(Json d, {Json? episode, double? resume}) async {
    await openPlayer(context, PlayRequest(titleId: widget.id, episodeId: (episode?['id'] as num?)?.toInt(), season: (episode?['season'] as num?)?.toInt(), fileId: episode == null ? _fileId : null, quality: episode == null ? _quality : null, resume: resume));
    if (mounted) _reload();
  }

  Future<void> _together(int fileId) async {
    try {
      final r = await api.post('/api/watch', {'fileId': fileId});
      if (mounted) await openPlayer(context, PlayRequest(roomCode: r['code'] as String));
    } catch (e) {
      if (mounted) showMessage(context, e);
    }
  }

  Future<void> _download(Json d, Json version, {Json? episode}) async {
    try {
      final play = await api.post('/api/play', {'fileId': version['fileId'], 'quality': 'original', 'track': false});
      if (play['download'] == null) throw ApiException(403, 'Het origineel downloaden is voor jouw account uitgezet door de beheerder.');
      await Downloads.instance.start(play: play, meta: {
        'titleId': d['id'],
        'episodeId': episode?['id'] ?? 0,
        'fileId': version['fileId'],
        'title': d['title'],
        'subtitle': episode != null ? 'S${episode['season']} A${episode['episode']}, ${episode['name']}' : (d['year']?.toString() ?? ''),
        'poster': d['poster'],
        'resolution': version['resolution'],
        'size': version['size'],
        'server': (version['server'] as Json)['name'],
        'ext': version['container'] == 'mp4' ? 'mp4' : 'mkv',
      });
      if (mounted) showMessage(context, 'Download gestart. Je vindt hem bij Downloads.');
    } catch (e) {
      if (mounted) showMessage(context, e);
    }
  }

  Future<void> _toggleList(Json d) async {
    try {
      final r = d['inList'] == true ? await api.delete('/api/mylist/${d['id']}') : await api.put('/api/mylist/${d['id']}');
      if (mounted) setState(() => d['inList'] = r['inList']);
    } catch (e) {
      if (mounted) showMessage(context, e);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        body: FutureBuilder<Json>(
          future: _future,
          builder: (context, snap) {
            if (snap.hasError && snap.connectionState == ConnectionState.done) {
              return Stack(children: [
                KFailed(snap.error!, onRetry: _reload, padding: EdgeInsets.fromLTRB(K.pad(Device.isTv), Device.isTv ? 120 : 72, 16, 24)),
                if (!Device.isTv) SafeArea(child: _backButton()),
              ]);
            }
            final d = snap.data ?? widget.card;
            if (d == null) return Stack(children: [const SafeArea(child: Padding(padding: EdgeInsets.only(top: 64), child: KSkeleton(child: KSkeletonList()))), if (!Device.isTv) SafeArea(child: _backButton())]);
            // A failed try stays on screen until the next one is done.
            final t = _Title(d, ready: snap.data != null);
            if (t.ready) {
              _fileId ??= (t.versions.firstOrNull?['fileId'] as num?)?.toInt();
              _season ??= (t.nextUp?['season'] as num?)?.toInt() ?? (t.seasons.firstOrNull?['season'] as num?)?.toInt();
            }
            return Device.isTv ? FocusRingArea(child: _tv(t)) : _phone(t);
          },
        ),
      );

  Widget _backButton() => Padding(padding: const EdgeInsets.all(4), child: RoundIcon(Icons.arrow_back_rounded, tooltip: 'Terug', filled: _trailer, onTap: () => Navigator.maybePop(context)));

  Json? _version(_Title t) => t.versions.where((v) => v['fileId'] == _fileId).firstOrNull ?? t.versions.firstOrNull;

  /// The quality this will start in.
  String _startQuality(Json version) => _quality ?? carryQuality(_shownQuality, strings(version['qualities']));

  // ---------------------------------------------------------------- what can be done
  Widget _playButton(_Title t, {bool expand = false}) {
    final next = t.nextUp;
    final label = t.movie ? (t.resume > 0 ? 'Verder kijken' : 'Afspelen') : '${numOf((next?['progress'] as Json?)?['position']) > 0 ? 'Verder met' : 'Afspelen,'} S${next?['season']} A${next?['episode']}';
    return KButton(label, icon: Icons.play_arrow_rounded, primary: true, expand: expand, autofocus: Device.isTv, onTap: () => t.movie ? _play(t.d, resume: t.resume) : _play(t.d, episode: next));
  }

  Widget _listButton(_Title t, {bool expand = false}) {
    final on = t.d['inList'] == true;
    return Semantics(
      toggled: on,
      child: KButton('Mijn lijst', icon: on ? Icons.check_rounded : Icons.add_rounded, expand: expand, autofocus: Device.isTv && t.missing != null, onTap: () => _toggleList(t.d)),
    );
  }

  int? _togetherFile(_Title t) => ((t.movie ? _version(t) : listOf(t.nextUp?['versions']).firstOrNull)?['fileId'] as num?)?.toInt();
  bool _hasTrailer(_Title t) => (t.d['trailer'] ?? '') != '';

  void _more(_Title t) {
    final version = _version(t), together = _togetherFile(t);
    showKSheet<void>(context, title: t.d['title'].toString(), children: (ctx) {
      Widget item(IconData icon, String text, VoidCallback onTap, {String sub = '', bool first = false}) => KRow(text, icon: icon, sub: sub, autofocus: first && Device.isTv, onTap: () {
            Navigator.pop(ctx);
            onTap();
          });
      return [
        // The page of a tv has room for two lines of it.
        if (Device.isTv && (t.d['overview'] ?? '') != '')
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Text([if ((t.d['tagline'] ?? '') != '') t.d['tagline'], t.d['overview']].join('\n'), style: const TextStyle(color: K.onImage)),
          ),
        item(Icons.playlist_add_rounded, 'Aan een lijst toevoegen', () => addToListSheet(context, t.d), first: true),
        if (t.movie && t.resume > 0) item(Icons.replay_rounded, 'Vanaf het begin', () => _play(t.d, resume: 0)),
        if (Device.isTv && together != null) item(Icons.group_outlined, 'Samen kijken', () => _together(together)),
        if (!Device.isTv && t.movie && version != null) item(Icons.download_rounded, 'Downloaden', () => _download(t.d, version), sub: [version['resolution'], fmtSize(version['size'] as num?)].where((x) => '$x' != '').join(', ')),
        if (!Device.isTv && _hasTrailer(t)) item(Icons.smart_display_outlined, _trailer ? 'Trailer stoppen' : 'Trailer', _toggleTrailer),
        if (t.versions.isNotEmpty) item(Icons.tune_rounded, 'Andere versie of kwaliteit', () => _pickVersion(t)),
      ];
    });
  }

  void _toggleTrailer() {
    setState(() => _trailer = !_trailer);
    if (_trailer && _scroll.hasClients) _scroll.animateTo(0, duration: K.dur(context, KMotion.wide), curve: K.ease);
  }

  Widget _trailerView(_Title t) => TrailerBackdrop(
        trailer: t.d['trailer'] as String?,
        soundButton: Device.isTv ? null : Alignment.bottomRight,
        onActive: (on) {
          if (!on && mounted) setState(() => _trailer = false);
        },
        child: Device.isTv ? const SizedBox.shrink() : NetImage(t.d['backdrop'] ?? t.d['poster']),
      );

  void _pickVersion(_Title t) => showKSheet<void>(context, title: 'Versie en kwaliteit', children: (_) => [
        StatefulBuilder(
          builder: (ctx, set) {
            final now = _version(t);
            return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              for (final v in t.versions)
                KRow(
                  [v['resolution'], if (v['hdr'] == true) 'HDR', if ((v['edition'] ?? '') != '') v['edition']].join(' '),
                  sub: [fmtBitrate(v['bitrate'] as num?), (v['vcodec'] ?? '').toString().toUpperCase(), fmtSize(v['size'] as num?), 'op ${(v['server'] as Json)['name']}'].where((s) => s.isNotEmpty).join(', '),
                  autofocus: Device.isTv && v == now,
                  trailing: Row(mainAxisSize: MainAxisSize.min, children: [if (v['best'] == true && t.versions.length > 1) const Badge2('Beste', best: true), if (v['fileId'] == now?['fileId']) const Padding(padding: EdgeInsets.only(left: 8), child: Icon(Icons.check_rounded, color: K.orchid))]),
                  onTap: () {
                    setState(() {
                      _fileId = (v['fileId'] as num).toInt();
                      _quality = null;
                    });
                    set(() {});
                  },
                ),
              if (now != null) ...[
                const KGroup('Kwaliteit'),
                Wrap(spacing: 8, children: [
                  for (final q in strings(now['qualities']))
                    Pill(qualityLabels[q] ?? q, selected: _startQuality(now) == q, onTap: () {
                      setState(() => _quality = q);
                      set(() {});
                    }),
                ]),
                const SizedBox(height: 4),
                Text('Origineel is het mooist. Een lagere kwaliteit zet de server om; dat scheelt data.', style: K.small(Device.isTv)),
              ],
            ]);
          },
        ),
      ]);

  /// Which file this plays, from where, and whether the server has to work for it.
  Widget _versionLine(_Title t) {
    final v = _version(t)!, q = _startQuality(v), rate = fmtBitrate(v['bitrate'] as num?);
    final text = 'Speelt in ${q == 'original' ? '${v['resolution']}${v['hdr'] == true ? ' HDR' : ''}' : qualityLabels[q] ?? q} vanaf ${(v['server'] as Json)['name']}. ${q == 'original' ? 'Het origineel${rate.isEmpty ? '' : ', $rate'}.' : 'De server zet de film daarvoor om.'}';
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(text, style: K.small(Device.isTv).copyWith(color: K.onImage)),
      if (!Device.isTv) Transform.translate(offset: const Offset(-8, 0), child: KButton('Andere versie of kwaliteit', quiet: true, onTap: () => _pickVersion(t))),
    ]);
  }

  /// Director and cast like at the bottom of a poster; opens the list with everybody.
  Widget _credits(_Title t) {
    final makers = strings(t.d['directors']), cast = [for (final c in listOf(t.d['cast'])) c['name'].toString()];
    if (makers.isEmpty && cast.isEmpty) return const SizedBox.shrink();
    final small = K.credits.copyWith(fontSize: 16, fontWeight: FontWeight.w400, fontVariations: const [FontVariation('wdth', 70)], color: K.onImage), size = Device.isTv ? 22.0 : 21.0;
    final spans = <InlineSpan>[];
    void group(String label, List<String> names) {
      if (names.isEmpty) return;
      spans.add(TextSpan(text: '$label\u00a0\u00a0', style: small));
      for (final n in names) {
        spans.add(TextSpan(text: '${n.replaceAll(' ', '\u00a0')}     '));
      }
    }

    group(t.movie ? 'Regie' : 'Bedacht door', makers.take(2).toList());
    group('Met', cast.take(Device.isTv ? 5 : 6).toList());
    return Semantics(
      button: true,
      label: '${makers.isEmpty ? '' : '${t.movie ? 'Regie' : 'Bedacht door'}: ${makers.join(', ')}. '}${cast.isEmpty ? '' : 'Met ${cast.take(6).join(', ')}. '}Alle namen bekijken',
      excludeSemantics: true,
      child: Tappable(
        pressScale: .98,
        onTap: () => _people(t),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: K.touch),
          child: Align(alignment: Alignment.centerLeft, heightFactor: 1, child: Text.rich(TextSpan(children: spans), maxLines: Device.isTv ? 1 : 4, overflow: TextOverflow.ellipsis, style: K.credits.copyWith(fontSize: size))),
        ),
      ),
    );
  }

  /// Everybody, with a way to what else they made that is here.
  void _people(_Title t) {
    final makers = strings(t.d['directors']), cast = listOf(t.d['cast']).take(24).toList();
    showKSheet<void>(context, title: 'Makers en acteurs', children: (ctx) {
      Widget person(String name, String sub, Object? photo, bool first) => KRow(
            name,
            sub: sub,
            autofocus: first && Device.isTv,
            leading: ClipOval(child: SizedBox(width: 44, height: 44, child: photo == null ? Avatar(44, name: name) : NetImage(photo.toString()))),
            trailing: const Icon(Icons.chevron_right_rounded, color: K.muted),
            onTap: () {
              Navigator.pop(ctx);
              Navigator.push(context, MaterialPageRoute<void>(builder: (_) => BrowseScreen.person(name)));
            },
          );
      return [
        for (final (i, m) in makers.indexed) person(m, t.movie ? 'Regie' : 'Bedenker', null, i == 0),
        for (final (i, c) in cast.indexed) person(c['name'].toString(), (c['character'] ?? c['role'] ?? '').toString(), c['photo'], makers.isEmpty && i == 0),
      ];
    });
  }

  Widget _why(String text) => Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(color: K.surface2, borderRadius: BorderRadius.circular(K.rControl)),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [const Icon(Icons.info_outline_rounded, color: K.warn), const SizedBox(width: 12), Expanded(child: Text(text))]),
      );

  // ---------------------------------------------------------------- phone and tablet
  Widget _phone(_Title t) {
    final size = MediaQuery.sizeOf(context), top = MediaQuery.paddingOf(context).top, wide = size.width >= 700;
    final d = t.d, posterPath = (widget.card ?? d)['poster'] ?? d['poster'] ?? d['backdrop'];
    Widget poster = ClipRRect(borderRadius: BorderRadius.circular(K.rImage), child: NetImage(posterPath, fallbackText: d['title'].toString()));
    if (widget.hero != null) poster = Hero(tag: widget.hero!, createRectTween: (a, b) => RectTween(begin: a, end: b), child: poster);
    final posterWidth = wide ? 200.0 : (size.width * .52).clamp(150.0, 200.0);
    final head = _trailer
        ? AspectRatio(aspectRatio: 16 / 9, child: ClipRRect(borderRadius: BorderRadius.circular(K.rImage), child: _trailerView(t)))
        : Center(
            child: Container(
              width: posterWidth,
              height: posterWidth * 1.5,
              decoration: const BoxDecoration(boxShadow: [BoxShadow(color: Color(0xA6000000), offset: Offset(0, 16), blurRadius: 48)]),
              child: poster,
            ),
          );
    var line = 0;
    Widget enter(Widget child, {double gap = 16}) => KEnter(line++, child: Padding(padding: EdgeInsets.only(bottom: gap), child: child));
    final text = [
      enter(Semantics(header: true, child: Text(d['title'].toString(), textScaler: MediaQuery.textScalerOf(context).clamp(maxScaleFactor: 1.4), style: K.film.copyWith(fontSize: size.width < 360 ? 38 : 42))), gap: 12),
      enter(Wrap(spacing: 20, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: facts(d))),
      if (t.resume > 0 && t.duration > 0) enter(Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(_capital(fmtLeft(t.resume, t.duration)), style: K.label), const SizedBox(height: 8), KProgress(t.resume / t.duration)])),
      if (!t.ready)
        enter(KSkeleton(child: KSkeleton.block(height: K.touch, radius: K.rControl)))
      else ...[
        if (t.missing != null) enter(_why(t.missing!)),
        enter(_phoneButtons(t), gap: 12),
        enter(_credits(t), gap: 8),
      ],
      if ((d['tagline'] ?? '') != '') enter(Text(d['tagline'].toString(), style: K.story.copyWith(fontWeight: FontWeight.w600)), gap: 8),
      enter(ConstrainedBox(constraints: const BoxConstraints(maxWidth: 640), child: Text((d['overview'] ?? '') == '' ? 'Geen beschrijving beschikbaar.' : d['overview'].toString(), style: K.story.copyWith(color: K.onImage)))),
      if (t.ready && t.movie && t.versions.isNotEmpty) enter(_versionLine(t), gap: 8),
    ];
    return Stack(children: [
      // The colour of the poster behind the top of the page; it scrolls away with it.
      Positioned.fill(
        child: AnimatedBuilder(
          animation: _scroll,
          builder: (_, child) => Transform.translate(offset: Offset(0, _scroll.hasClients ? -math.max(0.0, _scroll.offset) : 0), child: child),
          child: Align(
            alignment: Alignment.topCenter,
            child: TintOf(
              posterPath?.toString(),
              told: d['tint'],
              builder: (_, tint) => TweenAnimationBuilder<Color?>(
                tween: ColorTween(begin: K.bg, end: tint),
                duration: K.dur(context, KMotion.tint),
                builder: (_, c, __) => Container(height: math.max(640, size.height * .8), decoration: BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [c!, c, K.bg], stops: const [0, .25, 1]))),
              ),
            ),
          ),
        ),
      ),
      KEntrance.page(
        child: ListView(controller: _scroll, padding: EdgeInsets.only(top: top + 56, bottom: 24), children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: wide
                ? Row(crossAxisAlignment: CrossAxisAlignment.start, children: [SizedBox(width: _trailer ? 320 : posterWidth, child: head), const SizedBox(width: 32), Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: text))])
                : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [head, const SizedBox(height: 24), ...text]),
          ),
          if (t.ready) ..._rest(t),
        ]),
      ),
      // Once the name has gone up out of sight it is in the bar.
      Positioned(
        top: 0,
        left: 0,
        right: 0,
        child: AnimatedBuilder(
          animation: _scroll,
          builder: (_, __) {
            final from = wide ? 24.0 : (_trailer ? 160.0 : posterWidth * 1.5);
            final shown = _scroll.hasClients ? ((_scroll.offset - from) / 64).clamp(0.0, 1.0) : 0.0;
            return Container(
              padding: EdgeInsets.only(top: top),
              color: K.bg.withValues(alpha: shown),
              child: Row(children: [_backButton(), Expanded(child: IgnorePointer(child: ExcludeSemantics(child: Opacity(opacity: shown, child: Padding(padding: const EdgeInsets.only(right: 16), child: Text(d['title'].toString(), maxLines: 1, overflow: TextOverflow.ellipsis, style: K.heading))))))]),
            );
          },
        ),
      ),
    ]);
  }

  static String _capital(String s) => s.isEmpty ? s : s[0].toUpperCase() + s.substring(1);

  Widget _phoneButtons(_Title t) {
    final together = _togetherFile(t);
    final more = DecoratedBox(decoration: BoxDecoration(color: K.surface2, borderRadius: BorderRadius.circular(K.rControl)), child: RoundIcon(Icons.more_horiz_rounded, tooltip: 'Meer', onTap: () => _more(t)));
    return LayoutBuilder(builder: (context, box) {
      // With large letters two buttons next to each other cannot be read.
      final narrow = box.maxWidth / MediaQuery.textScalerOf(context).scale(1) < 280;
      final play = t.playable ? _playButton(t, expand: true) : null, list = _listButton(t, expand: true);
      return ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 480),
        child: Column(children: [
          if (play == null && together == null)
            Row(children: [Expanded(child: list), const SizedBox(width: 8), more])
          else if (play != null && narrow) ...[
            play,
            const SizedBox(height: 8),
            list,
          ] else
            Row(children: [if (play != null) ...[Expanded(flex: 3, child: play), const SizedBox(width: 8)], Expanded(flex: 2, child: list)]),
          if (play != null || together != null) const SizedBox(height: 8),
          if (play != null || together != null) Row(children: [
            if (together != null) ...[Expanded(child: KButton('Samen kijken', icon: Icons.group_outlined, expand: true, onTap: () => _together(together))), const SizedBox(width: 8)],
            more,
          ]),
        ]),
      );
    });
  }

  // ---------------------------------------------------------------- tv
  Widget _tv(_Title t) {
    final size = MediaQuery.sizeOf(context), d = t.d, full = Motion.of(context) == MotionLevel.full;
    final buttons = [
      if (t.playable) _playButton(t),
      _listButton(t),
      if (_hasTrailer(t)) KButton(_trailer ? 'Trailer stoppen' : 'Trailer', onTap: _toggleTrailer),
      if (t.versions.isNotEmpty) KButton('Andere versie', onTap: () => _pickVersion(t)),
      KButton('Meer', icon: Icons.more_horiz_rounded, onTap: () => _more(t)),
    ];
    return ListView(controller: _scroll, padding: const EdgeInsets.only(bottom: tvTop), children: [
      FocusPart(
        child: Stack(children: [
          TvBackdrop(d, over: _trailer ? _trailerView(t) : null),
          Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(tvLeft, tvTop, 0, 0),
              child: SizedBox(width: size.width * .6, height: size.height * .49 - tvTop - 20, child: Align(alignment: Alignment.bottomLeft, child: TvAbout(d))),
            ),
            // The buttons take the place of the rows.
            TweenAnimationBuilder<double>(
              tween: Tween(begin: 0, end: 1),
              duration: full ? const Duration(milliseconds: 360) : Duration.zero,
              curve: const Interval(.22, 1, curve: KMotion.soft),
              builder: (_, v, child) => Transform.translate(offset: Offset(0, 16 * (1 - v)), child: child),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(tvLeft, 20, tvEdge, 12),
                child: !t.ready
                    ? Row(children: [KSkeleton(child: KSkeleton.block(width: 150, height: K.touch, radius: K.rControl))])
                    : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        if (t.missing != null) Padding(padding: const EdgeInsets.only(bottom: 16), child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 560), child: _why(t.missing!))),
                        if (t.resume > 0 && t.duration > 0)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 16),
                            child: Row(children: [SizedBox(width: 200, child: KProgress(t.resume / t.duration)), const SizedBox(width: 12), Text(_capital(fmtLeft(t.resume, t.duration)), style: K.small(true).copyWith(color: K.onImage))]),
                          ),
                        FocusTraversalGroup(child: Wrap(spacing: 10, runSpacing: 10, children: buttons)),
                        const SizedBox(height: 12),
                        _credits(t),
                        if (t.movie && t.versions.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: _versionLine(t)),
                      ]),
              ),
            ),
          ]),
        ]),
      ),
      if (t.ready) ..._rest(t),
    ]);
  }

  // ---------------------------------------------------------------- episodes and what is near it
  List<Widget> _rest(_Title t) {
    final tv = Device.isTv, pad = tv ? tvLeft : 16.0, right = tv ? tvEdge : 16.0, d = t.d;
    final collections = listOf(d['collections']), extras = listOf(d['extras']), similar = listOf(d['similar']), away = unavailableEpisodes(d);
    Widget heading(String text) => Padding(padding: EdgeInsets.fromLTRB(pad, 16, right, 8), child: Semantics(header: true, child: Text(text, style: K.heading)));
    Widget inset(Widget child) => Padding(padding: EdgeInsets.fromLTRB(pad, 0, right, 0), child: child);
    final season = _seasonOf(d, _season), awayText = away.isEmpty ? null : inset(Padding(padding: const EdgeInsets.only(top: 12), child: Text(away, style: K.small(tv))));
    final alike = [
      if (similar.isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(top: 16),
          child: Shelf(
            id: 'similar-${widget.id}',
            title: 'Lijkt hierop',
            left: pad,
            width: posterWidth(context),
            height: posterWidth(context) * 1.5 + captionHeight(context),
            items: similar,
            builder: (c, node, onFocus) {
              final hero = 'poster-similar-${widget.id}-${c['id']}';
              return PosterCard(c, hero: hero, focusNode: node, onFocus: onFocus, onTap: () => Navigator.pushReplacement(context, detailRoute(context, (c['id'] as num).toInt(), card: c, hero: hero)));
            },
          ),
        ),
    ];
    return [
      if (t.seasons.isNotEmpty) ...[
        if (t.seasons.length == 1) heading('Afleveringen') else _seasonTabs(t, pad, right),
        if (season != null && seasonMissing(season))
          _seasonError == null
              ? const KSkeleton(child: KSkeletonList(rows: 3))
              : inset(Padding(padding: const EdgeInsets.symmetric(vertical: 16), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(_seasonError!, style: const TextStyle(color: K.muted)), const SizedBox(height: 12), KButton('Opnieuw proberen', icon: Icons.refresh_rounded, onTap: () => _pickSeason(d, _season!))])))
        else
          KEntrance(
            key: ValueKey('season-$_season'),
            id: null,
            from: 0,
            each: const Duration(milliseconds: 220),
            step: const Duration(milliseconds: 22),
            child: Column(children: [for (final (i, e) in listOf(season?['episodes']).indexed) KEnter(i, child: _SlideIn(_turn, child: inset(_episode(t, e, season!))))]),
          ),
      ] else if (!t.movie && away.isNotEmpty)
        heading('Afleveringen'),
      if (awayText != null) awayText,
      if (tv && t.movie) ...alike,
      if (collections.isNotEmpty) ...[
        heading(collections.length == 1 ? 'Hoort bij' : 'Hoort bij deze reeksen'),
        for (final c in collections) inset(KRow(c['name'].toString(), icon: Icons.layers_outlined, trailing: const Icon(Icons.chevron_right_rounded, color: K.muted), onTap: () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => BrowseScreen.collection((c['id'] as num).toInt(), c['name'].toString()))))),
      ],
      if (extras.isNotEmpty) ...[
        heading("Extra's"),
        for (final x in extras)
          inset(KRow((x['name'] ?? '').toString(), sub: [(x['label'] ?? '').toString(), if (numOf(x['duration']) > 0) '${(numOf(x['duration']) / 60).ceil()} min'].join(', '), icon: Icons.play_circle_outline_rounded, onTap: () => openPlayer(context, PlayRequest(extra: x)))),
      ],
      if (!tv || !t.movie) ...alike,
    ];
  }

  Widget _seasonTabs(_Title t, double pad, double right) {
    final numbers = [for (final s in t.seasons) (s['season'] as num).toInt()];
    if (numbers.length < 8) return Padding(padding: const EdgeInsets.only(bottom: 8), child: KTabs([for (final n in numbers) seasonName(n)], index: math.max(0, numbers.indexOf(_season ?? numbers.first)), padding: EdgeInsets.fromLTRB(pad, 0, right, 0), onChanged: (i) => _pickSeason(t.d, numbers[i])));
    return Padding(
      padding: EdgeInsets.fromLTRB(pad, 8, right, 8),
      child: Align(
        alignment: Alignment.centerLeft,
        child: KButton(seasonName(_season), icon: Icons.expand_more_rounded, onTap: () => showKSheet<void>(context, title: 'Seizoen', children: (ctx) => [
              for (final n in numbers)
                KRow(seasonName(n), autofocus: Device.isTv && n == _season, trailing: n == _season ? const Icon(Icons.check_rounded, color: K.orchid) : null, onTap: () {
                  Navigator.pop(ctx);
                  _pickSeason(t.d, n);
                }),
            ])),
      ),
    );
  }

  Widget _episode(_Title t, Json e, Json season) {
    final p = e['progress'] as Json?, versions = listOf(e['versions']), tv = Device.isTv;
    // Watching it again: the bar shows how far, not that it was finished once.
    final at = resumePosition(p), dur = numOf(p?['duration']), watched = at <= 0 && p?['watched'] == true;
    String of(Json x, String Function(Json) f) => listOf(x['versions']).map(f).toSet().join(' + ');
    String resolution(Json v) => '${v['resolution']}';
    String server(Json v) => '${(v['server'] as Json)['name']}';
    // Only worth saying when it is not the same for all of them.
    bool differs(String Function(Json) f) => {for (final x in listOf(season['episodes'])) if (listOf(x['versions']).isNotEmpty) of(x, f)}.length > 1;
    final sub = [
      if (at > 0 && dur > 0) _capital(fmtLeft(at, dur)) else if (numOf(e['duration']) > 0) '${(numOf(e['duration']) / 60).round()} min',
      if (watched) 'gezien',
      if (versions.isNotEmpty && differs(resolution)) resolution(versions.first),
      if (versions.isNotEmpty && differs(server)) of(e, server),
    ].join(', ');
    final large = MediaQuery.textScalerOf(context).scale(1) > 1.5;
    return Row(children: [
      Expanded(
        child: Semantics(
          button: true,
          child: Tappable(
            radius: K.rControl,
            onTap: () => _play(t.d, episode: e, resume: at),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                SizedBox(
                  width: tv ? 176 : (large ? 96 : 128),
                  child: AspectRatio(
                    aspectRatio: 16 / 9,
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(K.rImage),
                      child: Stack(fit: StackFit.expand, children: [
                        NetImage(e['still'] ?? t.d['backdrop']),
                        if (watched) const ColoredBox(color: Color(0x8C000000)),
                        if (watched) const Align(alignment: Alignment.topRight, child: Padding(padding: EdgeInsets.all(6), child: DecoratedBox(decoration: BoxDecoration(color: Colors.black, shape: BoxShape.circle), child: Padding(padding: EdgeInsets.all(3), child: Icon(Icons.check_rounded, size: 16, color: K.text))))),
                        if (at > 0 && dur > 0) Align(alignment: Alignment.bottomCenter, child: KProgress(at / dur)),
                      ]),
                    ),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('${e['episode']}. ${e['name']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: K.label.copyWith(fontSize: tv ? 16 : 15, color: e['id'] == t.nextUp?['id'] ? K.orchid : K.text)),
                    if (sub.isNotEmpty) Text(sub, style: K.small(tv)),
                    if ((e['overview'] ?? '') != '') Text(e['overview'].toString(), maxLines: 2, overflow: TextOverflow.ellipsis, style: K.small(tv)),
                  ]),
                ),
              ]),
            ),
          ),
        ),
      ),
      if (!tv && versions.isNotEmpty) RoundIcon(Icons.download_rounded, iconSize: 22, tooltip: 'Aflevering ${e['episode']} downloaden', onTap: () => _download(t.d, versions.first, episode: e)),
    ]);
  }
}

/// A title as the server tells it, or only what the card knew ([ready] false).
class _Title {
  final Json d;
  final bool ready;
  _Title(this.d, {required this.ready});

  bool get movie => d['kind'] == 'movie';
  late final versions = ready ? listOf(d['versions']) : const <Json>[];
  late final seasons = listOf(d['seasons']);
  late final Json? nextUp = () {
    final all = [for (final s in seasons) ...listOf(s['episodes'])], id = (d['nextUp'] as Json?)?['episodeId'];
    return all.where((e) => e['id'] == id).firstOrNull ?? all.firstOrNull;
  }();
  late final double resume = () {
    final at = movie ? resumePosition(d['progress'] as Json?) : 0.0;
    return at > 30 ? at : 0.0;
  }();
  double get duration => numOf((d['progress'] as Json?)?['duration']);
  String? get missing => ready ? unavailableMessage(d) : null;
  bool get playable => movie ? versions.isNotEmpty : nextUp != null;
}

/// Comes in from the side of the season that was chosen.
class _SlideIn extends StatelessWidget {
  final int turn;
  final Widget child;
  const _SlideIn(this.turn, {required this.child});
  @override
  Widget build(BuildContext context) => TweenAnimationBuilder<double>(
        tween: Tween(begin: 1, end: 0),
        duration: Motion.simple(context) ? Duration.zero : const Duration(milliseconds: 220),
        curve: K.ease,
        builder: (_, v, child) => Transform.translate(offset: Offset(28 * turn * v, 0), child: child),
        child: child,
      );
}
