import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show ScrollCacheExtent;

import '../core/api.dart';
import '../core/theme.dart';
import '../services/home_rows.dart';
import '../widgets/cards.dart';
import '../widgets/common.dart';
import '../widgets/page_head.dart';
import '../widgets/tv.dart';
import 'browse.dart';
import 'detail.dart';
import 'player.dart';
import 'watch_night.dart';

/// What the phone and the tv version of Home share: the rows, and what a card does.
mixin _HomeData<T extends StatefulWidget> on State<T> {
  late Future<Json> _future = _fetch();

  Future<Json> _fetch() async {
    final d = await api.get('/api/home');
    unawaited(feedHomeRows(d));
    return d;
  }

  void _reload() => setState(() {
        _future = _fetch();
      });

  /// After another screen; that one may outlive this one (signed out meanwhile).
  void _refresh() {
    if (mounted) _reload();
  }

  void _openItem(Json c, {String? hero}) {
    if (c['kind'] == 'collection') {
      Navigator.push(context, MaterialPageRoute<void>(builder: (_) => BrowseScreen.collection((c['id'] as num).toInt(), c['title'].toString())));
    } else if (c['resume'] != null && c['available'] != false) {
      _play(c);
    } else {
      _openPage(c, hero: hero);
    }
  }

  void _openPage(Json c, {String? hero}) => openDetail(context, (c['id'] as num).toInt(), card: c, hero: hero).then((_) => _refresh());

  void _play(Json c) {
    final r = c['resume'] as Json?;
    openPlayer(context, PlayRequest(titleId: (c['id'] as num).toInt(), episodeId: (r?['episodeId'] as num?)?.toInt(), season: (r?['season'] as num?)?.toInt(), resume: r == null ? null : numOf(r['position']))).then((_) => _refresh());
  }

  /// The rows worth showing. One or two films of a genre is not a row.
  static List<Json> _rows(Json home) => [
        for (final r in listOf(home['rows']))
          if (listOf(r['items']).length >= (RegExp('^(genre|top|foryou|because|peer)').hasMatch('${r['id']}') ? 3 : 1)) r,
      ];

  /// What takes the big place: where you were, otherwise what is new.
  static Json? _first(Json home, List<Json> rows) {
    List<Json> row(String id) => listOf(rows.where((r) => r['id'] == id).firstOrNull?['items']).where((c) => c['available'] != false).toList();
    return row('continue').firstOrNull ?? row('recent').firstOrNull ?? listOf(home['hero']).firstOrNull;
  }

  Widget _nothing(Json home) => SafeArea(
        child: home['empty'] == true
            ? KEmpty('Hier staat nog niets', 'Voeg in het beheer van ${api.serverName} een map met films of series toe. Open daarvoor ${api.serverUrl} in een browser.', padding: _emptyPad, actions: [KButton('Vernieuwen', icon: Icons.refresh_rounded, onTap: _reload, autofocus: Device.isTv)])
            : KEmpty(
                'Nu niets te kijken',
                numOf(home['unavailable']) > 0 ? 'Alle titels zijn nu niet beschikbaar: de bestanden zijn niet gevonden op de server.' : 'Er staan nog geen films of series op ${api.serverName}.',
                padding: _emptyPad,
                actions: [KButton('Vernieuwen', icon: Icons.refresh_rounded, onTap: _reload, autofocus: Device.isTv)],
              ),
      );

  static EdgeInsets? get _emptyPad => Device.isTv ? const EdgeInsets.fromLTRB(tvLeft, 120, tvEdge, 24) : const EdgeInsets.fromLTRB(16, 80, 16, 24);
}

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});
  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> with _HomeData {
  final _scroll = ScrollController();

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Loader<Json>(
        future: _future,
        onRetry: _reload,
        skeleton: const _HomeSkeleton(),
        builder: (context, data) {
          final rows = _HomeData._rows(data), first = _HomeData._first(data, rows);
          if (first == null && rows.isEmpty) return Stack(children: [_nothing(data), const Positioned(top: 0, left: 0, right: 0, child: HomeTop())]);
          // What is at the top already is not in the row below it too.
          final shown = [
            for (final r in rows)
              if (r['id'] == 'continue' && identical(listOf(r['items']).firstOrNull, first)) {...r, 'items': listOf(r['items']).skip(1).toList()} else r,
          ].where((r) => listOf(r['items']).isNotEmpty).toList();
          final teaser = math.min(1, shown.length);
          return RefreshIndicator(
            color: K.orchid,
            backgroundColor: K.surface2,
            onRefresh: () async {
              _reload();
              await _future.then((_) {}, onError: (_) {});
            },
            child: ListView.builder(
              controller: _scroll,
              padding: const EdgeInsets.only(bottom: 24),
              itemCount: shown.length + 2,
              itemBuilder: (context, i) {
                if (i == 0) return first == null ? const SafeArea(bottom: false, child: HomeTop()) : _Hero(first, _scroll, onOpen: () => _openPage(first), onPlay: () => _play(first));
                if (i == teaser + 1) return const _WatchNightLine();
                return _shelf(shown[i > teaser + 1 ? i - 2 : i - 1]);
              },
            ),
          );
        },
      );

  Widget _shelf(Json row) {
    final wide = row['style'] == 'wide' || row['style'] == 'collection', id = '${row['id'] ?? row['title']}', genre = row['genre'];
    return Shelf(
      key: ValueKey(id),
      id: 'home-$id',
      title: row['title'].toString(),
      onMore: genre != null
          ? () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => BrowseScreen.genre(genre.toString())))
          : null,
      width: wide ? wideWidth(context) : posterWidth(context),
      height: (wide ? wideWidth(context) * 9 / 16 : posterWidth(context) * 1.5) + captionHeight(context),
      items: listOf(row['items']),
      builder: (c, _, __) {
        final hero = 'poster-$id-${c['id']}';
        return c['kind'] == 'collection'
            ? CollectionCard(c, onTap: () => _openItem(c))
            : row['style'] == 'wide'
                ? WideCard(c, onTap: () => _openItem(c), onLongPress: () => _openPage(c))
                : PosterCard(c, hero: hero, onTap: () => _openItem(c, hero: hero));
      },
    );
  }
}

/// The mark and who is watching, over the picture.
class HomeTop extends StatelessWidget {
  const HomeTop({super.key});
  @override
  Widget build(BuildContext context) => const SafeArea(
        bottom: false,
        child: Padding(padding: EdgeInsets.fromLTRB(16, 4, 8, 4), child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [Mushroom(size: 28), ProfileButton()])),
      );
}

/// The place for one title: a large picture that stays put, its name and what to do.
class _Hero extends StatelessWidget {
  final Json item;
  final ScrollController scroll;
  final VoidCallback onOpen, onPlay;
  const _Hero(this.item, this.scroll, {required this.onOpen, required this.onPlay});

  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context), r = item['resume'] as Json?;
    final dur = numOf(r?['duration']), pos = numOf(r?['position']), busy = dur > 0 && pos > 0;
    final picture = math.min(size.width * .82, math.max(240.0, size.height * .5)) + MediaQuery.paddingOf(context).top;
    return Stack(children: [
      Positioned(
        left: 0,
        right: 0,
        top: 0,
        height: picture,
        child: ClipRect(
          // Gives way a little slower than the page.
          child: AnimatedBuilder(
            animation: scroll,
            builder: (context, child) {
              final at = scroll.hasClients && Motion.of(context) == MotionLevel.full ? scroll.offset.clamp(0.0, picture) / picture : 0.0;
              return Transform.translate(offset: Offset(0, 90 * at), child: Transform.scale(scale: 1 + .04 * at, child: child));
            },
            child: NetImage(item['backdrop'] ?? item['poster'], alignment: Alignment.topCenter),
          ),
        ),
      ),
      Positioned(
        left: 0,
        right: 0,
        top: 0,
        height: picture + 1,
        child: const DecoratedBox(decoration: BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0x99000000), Color(0x00000000), Color(0x00000000), Color(0xCC000000), K.bg], stops: [0, .3, .5, .82, 1]))),
      ),
      const Positioned(top: 0, left: 0, right: 0, child: HomeTop()),
      Padding(
        padding: EdgeInsets.fromLTRB(16, picture - 64, 16, 32),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 520),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Semantics(header: true, child: Text(item['title'].toString(), maxLines: 3, overflow: TextOverflow.ellipsis, textScaler: MediaQuery.textScalerOf(context).clamp(maxScaleFactor: 1.4), style: K.film)),
            const SizedBox(height: 12),
            if (busy) ...[
              Text(resumeText(item), style: K.label),
              const SizedBox(height: 8),
              KProgress(pos / dur),
            ] else
              Wrap(spacing: 20, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: facts(item, left: r != null, genres: 2)),
            const SizedBox(height: 16),
            Row(children: [
              Expanded(child: KButton(r != null ? 'Verder kijken' : 'Afspelen', icon: Icons.play_arrow_rounded, primary: true, expand: true, onTap: onPlay)),
              const SizedBox(width: 8),
              DecoratedBox(decoration: BoxDecoration(color: K.surface2, borderRadius: BorderRadius.circular(K.rControl)), child: RoundIcon(Icons.info_outline_rounded, tooltip: 'Meer over deze titel', onTap: onOpen)),
            ]),
          ]),
        ),
      ),
    ]);
  }
}

class _HomeSkeleton extends StatelessWidget {
  const _HomeSkeleton();
  @override
  Widget build(BuildContext context) => ListView(physics: const NeverScrollableScrollPhysics(), padding: EdgeInsets.fromLTRB(16, MediaQuery.sizeOf(context).height * .38, 16, 0), children: [
        Align(alignment: Alignment.centerLeft, child: KSkeleton.block(width: 260, height: 42)),
        const SizedBox(height: 16),
        KSkeleton.block(height: 48, radius: K.rControl),
        const SizedBox(height: 40),
        SizedBox(
          height: wideWidth(context) * 9 / 16,
          child: ListView(scrollDirection: Axis.horizontal, physics: const NeverScrollableScrollPhysics(), children: [for (var i = 0; i < 3; i++) Padding(padding: const EdgeInsets.only(right: 10), child: KSkeleton.block(width: wideWidth(context)))]),
        ),
      ]);
}

class _WatchNightLine extends StatelessWidget {
  const _WatchNightLine();
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 32),
        child: Semantics(
          button: true,
          child: Tappable(
            radius: K.rControl,
            onTap: () => openWatchNight(context),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              decoration: BoxDecoration(color: K.surface, borderRadius: BorderRadius.circular(K.rControl)),
              child: Row(children: [
                const Icon(Icons.casino_outlined, size: 28, color: K.orchid),
                const SizedBox(width: 16),
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [const Text('Watch Night', style: K.label), Text('Dobbel voor drie films die bij het seizoen passen.', style: K.small(false))])),
                const Icon(Icons.chevron_right_rounded, color: K.muted),
              ]),
            ),
          ),
        ),
      );
}

/// Home on a tv. The upper half tells about the card that has the focus; the row with that card always stands
/// at the same height.
class TvHome extends StatefulWidget {
  const TvHome({super.key});
  @override
  State<TvHome> createState() => _TvHomeState();
}

class _TvHomeState extends State<TvHome> with _HomeData {
  final _scroll = ScrollController();
  final _about = ValueNotifier<Json?>(null), _picture = ValueNotifier<Json?>(null);
  Timer? _tell, _paint;
  final _states = <int, GlobalKey<TvRowState>>{};
  final _cards = <int, int>{}; // where the viewer was in each row
  int _row = 0;
  List<double> _heights = const [];

  GlobalKey<TvRowState> _state(int i) => _states[i] ??= GlobalKey();

  @override
  void dispose() {
    _tell?.cancel();
    _paint?.cancel();
    _scroll.dispose();
    _about.dispose();
    _picture.dispose();
    super.dispose();
  }

  /// Only after standing still for a moment: walking past loads nothing.
  void _focused(int row, Json item) {
    if (row != _row) {
      setState(() => _row = row);
      _toRow(row);
    }
    final level = Motion.of(context), simple = level != MotionLevel.full;
    _tell?.cancel();
    _paint?.cancel();
    if (_about.value == null) {
      _about.value = _picture.value = item;
      return;
    }
    _tell = Timer(Duration(milliseconds: simple ? 300 : 200), () => _about.value = item);
    _paint = Timer(Duration(milliseconds: simple ? 500 : 200), () => _picture.value = item);
  }

  void _toRow(int row) {
    if (!_scroll.hasClients) return;
    final to = _heights.take(row).fold(0.0, (a, b) => a + b);
    Motion.of(context) == MotionLevel.full ? _scroll.animateTo(to, duration: const Duration(milliseconds: 300), curve: KMotion.soft) : _scroll.jumpTo(to);
  }

  bool _leave(int row, int by, int count) {
    final to = row + by;
    if (to >= 0 && to < count) _state(to).currentState?.focus();
    return true; // at the ends the focus stays where it is
  }

  @override
  Widget build(BuildContext context) => Loader<Json>(
        future: _future,
        onRetry: _reload,
        skeleton: const _TvHomeSkeleton(),
        builder: (context, data) {
          final rows = _HomeData._rows(data);
          if (rows.isEmpty) return _nothing(data);
          final size = MediaQuery.sizeOf(context), half = size.height * .49;
          final head = MediaQuery.textScalerOf(context).scale(18) * 1.3 + 14;
          bool wide(Json r) => r['style'] == 'wide' || r['style'] == 'collection';
          double card(Json r) => wide(r) ? wideWidth(context) * 9 / 16 : posterWidth(context) * 1.5;
          _heights = [for (final r in rows) head + card(r) + 28];
          return Stack(children: [
            ValueListenableBuilder(valueListenable: _picture, builder: (_, item, __) => TvBackdrop(item)),
            Positioned(
              left: tvLeft,
              top: tvTop,
              width: size.width * .6,
              height: half - tvTop - 20,
              child: ValueListenableBuilder(
                valueListenable: _about,
                builder: (_, item, __) => AnimatedSwitcher(
                  duration: Motion.simple(context) ? Duration.zero : KMotion.base,
                  transitionBuilder: (child, a) => FadeTransition(opacity: a, child: SlideTransition(position: a.drive(Tween(begin: const Offset(0, .026), end: Offset.zero)), child: child)),
                  // The old text is gone at once; two on top of each other cannot be read.
                  layoutBuilder: (now, _) => now ?? const SizedBox.shrink(),
                  child: item == null ? const SizedBox.shrink() : SizedBox.expand(key: ValueKey('${item['kind']}-${item['id']}'), child: Align(alignment: Alignment.bottomLeft, child: TvAbout(item['kind'] == 'collection' ? {'title': item['title'], 'overview': '${item['count']} films'} : item, left: numOf((item['resume'] as Json?)?['position']) > 0))),
                ),
              ),
            ),
            Positioned(
              left: 0,
              right: 0,
              top: half,
              bottom: 0,
              child: ListView.builder(
                controller: _scroll,
                physics: const NeverScrollableScrollPhysics(), // the focus decides
                scrollCacheExtent: const ScrollCacheExtent.pixels(600),
                padding: EdgeInsets.only(bottom: size.height), // so the last row can come up too
                itemCount: rows.length,
                itemExtentBuilder: (i, _) => i < _heights.length ? _heights[i] : null,
                itemBuilder: (context, r) => AnimatedOpacity(
                  opacity: r < _row ? 0 : 1,
                  duration: Motion.simple(context) ? Duration.zero : const Duration(milliseconds: 90),
                  child: _tvRow(rows, r, head, card(rows[r]), wide(rows[r]) ? wideWidth(context) : posterWidth(context)),
                ),
              ),
            ),
          ]);
        },
      );

  Widget _tvRow(List<Json> rows, int r, double head, double height, double width) {
    final row = rows[r], items = listOf(row['items']);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      SizedBox(height: head, child: Padding(padding: const EdgeInsets.only(left: tvLeft), child: Semantics(header: true, child: Text(row['title'].toString(), maxLines: 1, overflow: TextOverflow.ellipsis, style: K.heading)))),
      SizedBox(
        height: height,
        child: TvRow(
          key: _state(r),
          count: items.length,
          itemWidth: width,
          pad: tvLeft,
          autofocus: r == 0,
          start: _cards[r] ?? 0,
          onFocus: (i) {
            _cards[r] = i;
            _focused(r, items[i]);
          },
          onLeave: (by) => _leave(r, by, rows.length),
          builder: (_, i, node, onFocus) {
            final c = items[i];
            return Semantics(
              label: (c['title'] ?? '').toString(),
              child: c['kind'] == 'collection'
                  ? CollectionCard(c, caption: false, reveal: false, focusNode: node, onFocus: onFocus, onTap: () => _openItem(c))
                  : row['style'] == 'wide'
                      ? WideCard(c, caption: false, reveal: false, focusNode: node, onFocus: onFocus, onTap: () => _openItem(c), onLongPress: () => _openPage(c))
                      : PosterCard(c, caption: false, reveal: false, focusNode: node, onFocus: onFocus, onTap: () => _openItem(c)),
            );
          },
        ),
      ),
    ]);
  }
}

class _TvHomeSkeleton extends StatelessWidget {
  const _TvHomeSkeleton();
  @override
  Widget build(BuildContext context) {
    final size = MediaQuery.sizeOf(context), half = size.height * .49;
    return Stack(children: [
      Positioned(left: tvLeft, top: half - 120, child: KSkeleton.block(width: 360, height: 42)),
      Positioned(left: tvLeft, top: half - 60, child: KSkeleton.block(width: 240, height: 16)),
      for (var i = 0; i < 4; i++) Positioned(left: tvLeft + i * (wideWidth(context) + 14), top: half + 37, child: KSkeleton.block(width: wideWidth(context), height: wideWidth(context) * 9 / 16)),
    ]);
  }
}
