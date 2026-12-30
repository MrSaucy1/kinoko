import 'package:flutter/material.dart';
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';

import '../data/downloads.dart';
import '../data/library.dart';
import '../data/models.dart';
import '../widgets/common.dart';
import 'collection.dart';
import 'downloads.dart';
import 'home.dart' show rTile;

/// Everything of the user: playlists, albums, artists and what is on the device. The choices are remembered.
class LibraryScreen extends StatefulWidget {
  const LibraryScreen({super.key});
  @override
  State<LibraryScreen> createState() => _LibraryScreenState();
}

class _LibraryScreenState extends State<LibraryScreen> {
  static const filters = ['Alles', 'Playlists', 'Albums', 'Artiesten', 'Gedownload'];
  static const _names = {'recent': 'Recent', 'title': 'Naam', 'artist': 'Artiest', 'year': 'Jaar'};
  late String _filter = _saved('music_lib_filter', filters);
  late String _sort = _saved('music_lib_sort', _names.keys.toList());
  late bool _grid = api.prefs.getBool('music_lib_grid') ?? false;
  Future<List<Thing>>? _future;
  int _round = 0; // goes up to read the pages again

  static String _saved(String key, List<String> all) {
    final v = api.prefs.getString(key);
    return all.contains(v) ? v! : all.first;
  }

  @override
  void initState() {
    super.initState();
    _future = _fetch();
    playlistsChanged.addListener(_reload);
    Likes.instance.saved.addListener(_reload);
    Net.changed.addListener(_onNetwork);
  }

  @override
  void dispose() {
    playlistsChanged.removeListener(_reload);
    Likes.instance.saved.removeListener(_reload);
    Net.changed.removeListener(_onNetwork);
    super.dispose();
  }

  bool _failed = false;
  void _onNetwork() {
    if (_failed) _reload();
  }

  bool get _mixed => _filter == 'Alles' || _filter == 'Playlists';

  /// What this filter can be sorted by.
  List<String> get _sorts => switch (_filter) { 'Albums' => _names.keys.toList(), 'Artiesten' || 'Gedownload' => const [], _ => const ['recent', 'title'] };
  String get _by => _sorts.contains(_sort) ? _sort : 'recent';

  void _reload() {
    if (!mounted) return;
    final f = _fetch();
    // What is there stays until the new list is.
    f.then((_) {}, onError: (_) {}).whenComplete(() {
      if (!mounted) return;
      setState(() {
        _future = f;
      });
    });
  }

  Future<void> _refresh() async {
    final f = _mixed ? _fetch() : null;
    await f?.then((_) {}, onError: (_) {});
    if (mounted) {
      setState(() {
        _round++;
        if (f != null) _future = f;
      });
    }
  }

  /// Likes and playlists, and with "Alles" the newest albums as well.
  Future<List<Thing>> _fetch() async {
    try {
      final all = _filter == 'Alles';
      final got = await Future.wait([musicGet('/api/music/playlists'), musicGet('/api/music/likes?limit=1'), if (all) musicGet('/api/music/albums?sort=recent&limit=50')]);
      _failed = false;
      final liked = numOf(got[1]['total']).toInt();
      return [if (liked > 0) Thing.likes(liked), ...listOf(got[0]['items']).map(Thing.playlist), if (all) ...listOf(got[2]['items']).map(Thing.album)];
    } catch (_) {
      _failed = true;
      rethrow;
    }
  }

  void _choose(String f) {
    setState(() {
      _filter = f;
      if (_mixed) _future = _fetch();
    });
    api.prefs.setString('music_lib_filter', f);
  }

  Future<void> _pickSort() async {
    final s = await showKSheet<String>(context,
        title: 'Sorteren op', children: (ctx) => [for (final k in _sorts) Semantics(inMutuallyExclusiveGroup: true, checked: k == _by, child: KRow(_names[k]!, divider: false, trailing: k == _by ? const Icon(Icons.check_rounded, color: K.orchid) : null, onTap: () => Navigator.pop(ctx, k)))]);
    if (s == null || !mounted) return;
    setState(() => _sort = s);
    api.prefs.setString('music_lib_sort', s);
  }

  Future<void> _new() async {
    final name = await askName(context, 'Nieuwe playlist', ok: 'Maken');
    if (name == null || name.trim().isEmpty || !mounted) return;
    int? made;
    if (!await attempt(context, () async => made = numOf((await api.post('/api/music/playlists', {'name': name}))['id']).toInt())) return;
    playlistsChanged.value++;
    if (mounted) openPage(context, PlaylistScreen(made!, known: {'name': name, 'mine': true}));
  }

  Widget _things(BuildContext context, List<Thing> all, [void Function(int)? near, bool full = false]) {
    if (!_grid) {
      return SliverList.builder(
        itemCount: all.length,
        itemBuilder: (_, i) {
          near?.call(i);
          return ThingRow(all[i], full: full);
        },
      );
    }
    return SliverLayoutBuilder(builder: (context, box) {
      final space = box.crossAxisExtent - 32, columns = ((space + 12) / (MediaQuery.textScalerOf(context).scale(14) / 14 * 100 + 12)).floor().clamp(2, 8), width = (space - 12 * (columns - 1)) / columns;
      return SliverPadding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
        sliver: SliverGrid.builder(
          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: columns, mainAxisExtent: cardHeight(context, width), crossAxisSpacing: 12, mainAxisSpacing: 16),
          itemCount: all.length,
          itemBuilder: (_, i) {
            near?.call(i);
            return MusicCard(all[i], width: width, full: full);
          },
        ),
      );
    });
  }

  Widget _skeleton() => _grid ? Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 0), child: Wrap(spacing: 12, runSpacing: 16, children: [for (var i = 0; i < 9; i++) KSkeleton.block(width: 100, height: 100, radius: rTile)])) : rowsSkeleton(8);
  List<Widget> get _help => [if (MusicDownloads.instance.count > 0) KButton('Naar downloads', icon: Icons.download_done_rounded, onTap: () => _choose('Gedownload'))];

  Widget _paged(String path, Thing Function(Json) parse, String empty) => PagedSliver<Thing>(
        key: ValueKey('$path $_round'),
        path: path,
        parse: parse,
        skeleton: _skeleton(),
        help: _help,
        empty: (_) => KEmpty('Hier is nog niets', empty),
        sliver: (context, all, near) => _things(context, all, near),
      );

  Widget _content(BuildContext context) {
    switch (_filter) {
      case 'Albums':
        return _paged('/api/music/albums?sort=$_by', Thing.album, 'Er staan nog geen albums op deze server.');
      case 'Artiesten':
        return _paged('/api/music/artists', Thing.artist, 'Er staan nog geen artiesten op deze server.');
      case 'Gedownload':
        return const DownloadsSliver();
    }
    return FutureBuilder<List<Thing>>(
      future: _future,
      builder: (context, snap) {
        if (snap.hasError && snap.connectionState == ConnectionState.done) {
          return SliverToBoxAdapter(
            child: KEmpty('Dit lukt nu niet', '${snap.error}', actions: [
              KButton('Opnieuw proberen', icon: Icons.refresh_rounded, onTap: () => setState(() {
        _future = _fetch();
      })),
              ..._help,
            ]),
          );
        }
        if (!snap.hasData) return SliverToBoxAdapter(child: KSkeleton(child: _skeleton()));
        // The new list for another filter is on its way: only show what belongs here.
        var all = [for (final t in snap.data!) if (_filter == 'Alles' || t.kind != 'album') t];
        if (_by == 'title') all = all.toList()..sort((a, b) => a.title.toLowerCase().compareTo(b.title.toLowerCase()));
        if (all.isEmpty) return SliverToBoxAdapter(child: KEmpty('Nog geen playlists', 'Maak er een, of kies bij een nummer Meer en dan Aan playlist toevoegen.', actions: [KButton('Nieuwe playlist', icon: Icons.add_rounded, onTap: _new)]));
        return _things(context, all, null, true);
      },
    );
  }

  @override
  Widget build(BuildContext context) => SafeArea(
        bottom: false,
        child: RefreshIndicator(
          color: K.orchid,
          backgroundColor: K.surface2,
          onRefresh: _refresh,
          child: CustomScrollView(physics: const AlwaysScrollableScrollPhysics(), slivers: [
            SliverToBoxAdapter(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 4, 0),
                  child: Row(children: [Expanded(child: Semantics(header: true, child: const Text('Bibliotheek', maxLines: 1, overflow: TextOverflow.ellipsis, style: K.page))), IconButton(tooltip: 'Nieuwe playlist', color: K.text, icon: const Icon(Icons.add_rounded, size: 28), onPressed: _new)]),
                ),
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
                  child: Row(children: [for (final f in filters) Padding(padding: const EdgeInsets.only(right: 8), child: Revealed(when: f == _filter, child: Pill(f, selected: f == _filter, onTap: () => _choose(f))))]),
                ),
                if (_filter != 'Gedownload')
                  Padding(
                    padding: const EdgeInsets.fromLTRB(8, 0, 4, 0),
                    child: Row(children: [
                      if (_sorts.isNotEmpty) KButton(_names[_by]!, icon: Icons.swap_vert_rounded, quiet: true, onTap: _pickSort),
                      const Spacer(),
                      IconButton(
                        tooltip: _grid ? 'Als lijst' : 'Als raster',
                        icon: Icon(_grid ? Icons.format_list_bulleted_rounded : Icons.grid_view_rounded, color: K.muted),
                        onPressed: () {
                          setState(() => _grid = !_grid);
                          api.prefs.setBool('music_lib_grid', _grid);
                        },
                      ),
                    ]),
                  ),
              ]),
            ),
            _content(context),
            SliverToBoxAdapter(child: SizedBox(height: roomBelow(context))),
          ]),
        ),
      );
}
