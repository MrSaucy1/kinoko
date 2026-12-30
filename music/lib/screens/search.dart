import 'dart:async';

import 'package:flutter/material.dart';
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';

import '../data/library.dart';
import '../data/models.dart';
import '../widgets/common.dart';
import '../widgets/cover.dart';
import 'collection.dart';

class _Found {
  final List<Thing> top;
  final List<Track> tracks;
  final List<(String, List<Thing>)> more;
  _Found._(this.top, this.tracks, this.more);

  bool get nothing => top.isEmpty && tracks.isEmpty;

  /// First at most four artists, albums and playlists, the ones by exactly that name before the others.
  /// Then the songs, then what is left.
  factory _Found(Json r, String term) {
    final kinds = [('Artiesten', listOf(r['artists']).map(Thing.artist).toList()), ('Albums', listOf(r['albums']).map(Thing.album).toList()), ('Playlists', listOf(r['playlists']).map(Thing.playlist).toList())];
    final top = <Thing>[for (final (_, l) in kinds) ...l.where((t) => t.title.toLowerCase() == term.toLowerCase())].take(4).toList();
    for (var i = 0; i < 4 && top.length < 4; i++) {
      for (final (_, l) in kinds) {
        if (i < l.length && !top.contains(l[i]) && top.length < 4) top.add(l[i]);
      }
    }
    return _Found._(top, tracksOf(r['tracks']), [
      for (final (name, l) in kinds)
        if (l.any((t) => !top.contains(t))) (name, [for (final t in l) if (!top.contains(t)) t]),
    ]);
  }
}

class SearchScreen extends StatefulWidget {
  const SearchScreen({super.key});
  @override
  State<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends State<SearchScreen> {
  final _q = TextEditingController();
  Timer? _debounce;
  _Found? _result;
  Object? _error;
  bool _busy = false;
  int _seq = 0;

  @override
  void dispose() {
    _debounce?.cancel();
    _q.dispose();
    super.dispose();
  }

  void _changed(String v) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 200), _search);
    setState(() {}); // the cross to empty it
  }

  Future<void> _search() async {
    _debounce?.cancel();
    final term = _q.text.trim();
    // Also for a term that is too short: an answer still on its way is no longer wanted.
    final seq = ++_seq;
    if (term.length < 2) {
      return setState(() {
        _result = null;
        _error = null;
        _busy = false;
      });
    }
    setState(() => _busy = true);
    try {
      final r = await musicGet('/api/music/search?q=${Uri.encodeQueryComponent(term)}');
      if (mounted && seq == _seq) {
        setState(() {
          _result = _Found(r, term);
          _error = null;
        });
      }
    } catch (e) {
      if (mounted && seq == _seq) setState(() => _error = e);
    }
    if (mounted && seq == _seq) setState(() => _busy = false);
  }

  Widget _field() => TextSelectionTheme(
        data: const TextSelectionThemeData(cursorColor: K.violet, selectionColor: Color(0x556F35E8), selectionHandleColor: K.violet),
        child: TextField(
          controller: _q,
          onChanged: _changed,
          textInputAction: TextInputAction.search,
          onSubmitted: (_) => _search(),
          style: const TextStyle(color: Colors.black, fontSize: 16),
          decoration: InputDecoration(
            fillColor: K.text,
            hintText: 'Artiest, album of nummer',
            hintStyle: const TextStyle(color: Color(0xFF57525F)),
            prefixIcon: const Icon(Icons.search_rounded, color: Colors.black),
            enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(K.rControl), borderSide: BorderSide.none),
            suffixIcon: _busy
                ? const SizedBox(width: 48, child: Center(child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: K.violet))))
                : _q.text.isEmpty
                    ? null
                    : IconButton(
                        tooltip: 'Wissen',
                        icon: const Icon(Icons.close_rounded, color: Colors.black),
                        onPressed: () {
                          _q.clear();
                          _search();
                        }),
          ),
        ),
      );

  List<Widget> _found(_Found r) {
    if (r.nothing) return const [SliverToBoxAdapter(child: KEmpty('Niets gevonden', 'Een typfout is geen probleem, een ander woord helpt vaak.'))];
    return [
      SliverList.list(children: [for (final t in r.top) ThingRow(t, size: 48)]),
      if (r.tracks.isNotEmpty) ...[
        const SliverToBoxAdapter(child: SectionTitle('Nummers')),
        SliverList.builder(itemCount: r.tracks.length, itemBuilder: (_, i) => TrackTile(r.tracks[i], r.tracks, i)),
      ],
      for (final (name, things) in r.more) ...[
        SliverToBoxAdapter(child: SectionTitle(r.top.any((t) => things.first.kind == t.kind) ? 'Meer ${name.toLowerCase()}' : name)),
        SliverToBoxAdapter(child: Shelf('search', [for (final t in things) MusicCard(t)])),
      ],
    ];
  }

  @override
  Widget build(BuildContext context) => SafeArea(
        bottom: false,
        child: CustomScrollView(keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag, slivers: [
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 12),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Semantics(header: true, child: const Text('Zoeken', style: K.page)), const SizedBox(height: 12), _field()]),
            ),
          ),
          if (_error != null)
            SliverToBoxAdapter(child: KFailed(_error!, onRetry: _search))
          else if (_result != null)
            ..._found(_result!)
          else ...const [SliverToBoxAdapter(child: SectionTitle('Blader op genre')), _Genres()],
          SliverToBoxAdapter(child: SizedBox(height: roomBelow(context))),
        ]),
      );
}

/// Every genre as a coloured tile with a cover from it.
class _Genres extends StatelessWidget {
  const _Genres();
  @override
  Widget build(BuildContext context) => PagedSliver<Json>(
        path: '/api/music/genres',
        parse: (j) => j,
        skeleton: Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: Wrap(spacing: 12, runSpacing: 12, children: [for (var i = 0; i < 6; i++) FractionallySizedBox(widthFactor: .48, child: KSkeleton.block(height: 104, radius: K.rControl))])),
        empty: (_) => const KEmpty('', 'Zoek in je hele muziekbibliotheek. Een typfout is geen probleem.'),
        // The server gives them all at once and does not say how many there are.
        sliver: (context, all, _) => SliverPadding(
          padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
          sliver: SliverGrid.builder(
            gridDelegate: SliverGridDelegateWithMaxCrossAxisExtent(maxCrossAxisExtent: 240, mainAxisExtent: 104 * MediaQuery.textScalerOf(context).scale(14) / 14, crossAxisSpacing: 12, mainAxisSpacing: 12),
            itemCount: all.length,
            itemBuilder: (_, i) => GenreTile((all[i]['id'] as num).toInt(), '${all[i]['name']}', cover: all[i]['cover'] as String?),
          ),
        ),
      );
}

class GenreTile extends StatefulWidget {
  final int id;
  final String name;
  final String? cover;
  const GenreTile(this.id, this.name, {super.key, this.cover});
  @override
  State<GenreTile> createState() => _GenreTileState();
}

class _GenreTileState extends State<GenreTile> {
  late String? _cover = widget.cover;

  /// The covers found before, by server and genre.
  static final _known = <String, String?>{};

  @override
  void initState() {
    super.initState();
    final key = '${api.serverUrl}|${widget.id}';
    _cover ??= _known[key];
    if (_cover != null || _known.containsKey(key)) return;
    // The server does not name a cover for a genre: take its newest album. Only for tiles that are on screen.
    musicGet('/api/music/albums?genre=${widget.id}&sort=recent&limit=4').then((d) {
      final found = listOf(d['items']).map((a) => a['cover'] as String?).nonNulls.firstOrNull;
      _known[key] = found;
      if (mounted) setState(() => _cover = found);
    }, onError: (_) {});
  }

  @override
  Widget build(BuildContext context) => Semantics(
        button: true,
        label: widget.name,
        excludeSemantics: true,
        child: Tappable(
          radius: K.rControl,
          pressScale: .96,
          onTap: () => openPage(context, GenreScreen(widget.id, widget.name)),
          child: ClipRRect(
            borderRadius: BorderRadius.circular(K.rControl),
            child: CoverTint(
              _cover,
              builder: (context, c) => Stack(fit: StackFit.expand, children: [
                TintLayer(BoxDecoration(color: coverTint(c, KTint.player))),
                if (_cover != null) Positioned(right: 0, bottom: 0, child: ClipRRect(borderRadius: const BorderRadius.only(topLeft: Radius.circular(rCover)), child: Cover(_cover, size: 68, radius: 0))),
                Padding(padding: const EdgeInsets.all(12), child: Text(widget.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: K.heading.copyWith(fontSize: 17, height: 1.2, color: Colors.white))),
              ]),
            ),
          ),
        ),
      );
}
