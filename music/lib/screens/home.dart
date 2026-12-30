import 'package:flutter/material.dart';
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';

import '../data/downloads.dart';
import '../data/library.dart';
import '../data/models.dart';
import '../data/source.dart';
import '../player/handler.dart';
import '../widgets/common.dart';
import 'collection.dart';
import 'downloads.dart';
import 'settings.dart';
import 'shell.dart';

/// The answer for Home, sorted out once.
class _Home {
  final bool empty;
  final int liked;
  final List<Track> recent;
  final List<Thing> mixes, albums, playlists, artists, added;

  /// Rows this app does not know yet, from a newer server.
  final List<(String id, String title, List<Thing>)> other;

  _Home._(this.empty, this.liked, this.recent, this.mixes, this.albums, this.playlists, this.artists, this.added, this.other);

  factory _Home(Json d) {
    var recent = <Track>[];
    final mixes = <Thing>[], albums = <Thing>[], playlists = <Thing>[], artists = <Thing>[], added = <Thing>[], often = <int, (Track, int)>{};
    final other = <(String, String, List<Thing>)>[];
    for (final r in listOf(d['rows'])) {
      final id = '${r['id']}', title = '${r['title']}', items = listOf(r['items']);
      switch (r['kind']) {
        case 'tracks':
          final tracks = tracksOf(items);
          for (final t in tracks) {
            if (t.artistId > 0) often[t.artistId] = (t, (often[t.artistId]?.$2 ?? 0) + 1);
          }
          if (id == 'recent-played') {
            recent = tracks;
          } else {
            mixes.add(_mix(title, tracks));
          }
        case 'playlists':
          playlists.addAll(items.map(Thing.playlist));
        case 'albums':
          id == 'new' ? added.addAll(items.map(Thing.album)) : other.add((id, title, items.map(Thing.album).toList()));
        case 'artists':
          other.add((id, title, items.map(Thing.artist).toList()));
      }
    }
    // What was played lately, one card per album.
    final seen = <int>{};
    for (final t in recent) {
      if (t.albumId > 0 && seen.add(t.albumId)) albums.add(Thing.album({'id': t.albumId, 'title': t.album, 'artist': t.artist, 'cover': t.cover}));
    }
    final most = often.values.toList()..sort((a, b) => b.$2.compareTo(a.$2));
    for (final (t, _) in most.take(12)) {
      artists.add(Thing.artist({'id': t.artistId, 'name': t.artist, 'image': '/api/music/cover/artist/${t.artistId}'}));
    }
    mixes.sort((a, b) => (b.title.startsWith('Dagmix') ? 1 : 0) - (a.title.startsWith('Dagmix') ? 1 : 0));
    return _Home._(d['empty'] == true, numOf(d['liked']).toInt(), recent, mixes, albums, playlists, artists, added, other);
  }

  static Thing _mix(String title, List<Track> tracks) => Thing('mix', title, {for (final t in tracks) t.artist}.take(3).join(', '), {for (final t in tracks) if (t.cover != null) t.cover!}.take(4).toList(), (_) => MixScreen(title, tracks));

  /// The six at the top: what you most likely came for.
  List<Thing> get tiles => [if (liked > 0) Thing.likes(liked), ...playlists.take(2), ...albums.take(2), ...mixes.take(1), ...added].take(6).toList();
}

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});
  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  _Home? _home;
  Object? _error;
  int _turn = 0;
  String _filter = 'Alles';
  static const filters = ['Alles', 'Playlists', 'Albums', 'Artiesten'];

  @override
  void initState() {
    super.initState();
    _load();
    Net.changed.addListener(_onNetwork);
  }

  @override
  void dispose() {
    Net.changed.removeListener(_onNetwork);
    super.dispose();
  }

  /// Opened without a connection: loads by itself once there is one.
  void _onNetwork() {
    if (_error != null && mounted) _load();
  }

  Future<void> _load() async {
    final turn = ++_turn;
    try {
      final home = _Home(await musicGet('/api/music/home'));
      if (mounted && turn == _turn) {
        setState(() {
          _home = home;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted && turn == _turn) setState(() => _error = e);
    }
  }

  void _again() {
    setState(() => _error = null);
    _load();
  }

  Widget _top() {
    final name = '${api.user?['name'] ?? ''}';
    return SizedBox(
      height: 56 * MediaQuery.textScalerOf(context).scale(14) / 14,
      child: Row(children: [
        const SizedBox(width: 12),
        Semantics(
          button: true,
          label: 'Instellingen',
          excludeSemantics: true,
          child: Tooltip(
            message: 'Instellingen',
            excludeFromSemantics: true,
            child: Tappable(
              radius: 24,
              onTap: () => openPage(context, const SettingsScreen()),
              child: SizedBox(
                width: K.touch,
                height: K.touch,
                child: Center(child: CircleAvatar(radius: 18, backgroundColor: K.violetTint, child: Text(name.isEmpty ? '?' : name.characters.first.toUpperCase(), textScaler: TextScaler.noScaling, style: K.label.copyWith(color: K.orchid)))),
              ),
            ),
          ),
        ),
        Expanded(
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 4),
            itemCount: filters.length,
            separatorBuilder: (_, __) => const SizedBox(width: 8),
            itemBuilder: (_, i) => Revealed(when: _filter == filters[i], child: Pill(filters[i], selected: _filter == filters[i], onTap: () => setState(() => _filter = filters[i]))),
          ),
        ),
      ]),
    );
  }

  @override
  Widget build(BuildContext context) => SafeArea(
        bottom: false,
        child: RefreshIndicator(
          color: K.orchid,
          backgroundColor: K.surface2,
          onRefresh: _load,
          child: ListView(padding: EdgeInsets.only(top: 8, bottom: roomBelow(context)), children: [
            _top(),
            if (_error != null && _home == null) ..._failed() else if (_home == null) KSkeleton(child: _skeleton()) else ..._rows(_home!),
          ]),
        ),
      );

  Widget _skeleton() => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Padding(padding: const EdgeInsets.fromLTRB(16, 12, 16, 0), child: Wrap(spacing: 8, runSpacing: 8, children: [for (var i = 0; i < 6; i++) FractionallySizedBox(widthFactor: .485, child: KSkeleton.block(height: 56, radius: rTile))])),
        shelfSkeleton(),
        shelfSkeleton(),
      ]);

  /// No server: say so, and show what does play.
  List<Widget> _failed() => [
        KEmpty('Dit lukt nu niet', '$_error', actions: [KButton('Opnieuw proberen', icon: Icons.refresh_rounded, onTap: _again)]),
        ListenableBuilder(
          listenable: MusicDownloads.instance,
          builder: (context, _) => MusicDownloads.instance.count == 0
              ? const SizedBox.shrink()
              : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  const SectionTitle('Je downloads werken wel'),
                  for (final c in MusicDownloads.instance.collections) DownloadRow(c),
                ]),
        ),
      ];

  List<Widget> _rows(_Home h) {
    final all = _filter == 'Alles';
    Widget row(String id, String title, List<Thing> things, {int lines = 1, Widget? trailing}) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [SectionTitle(title, trailing: trailing), Shelf(id, [for (final t in things) MusicCard(t, lines: lines)], lines: lines)]);
    final rows = [
      if (all && h.tiles.isNotEmpty) _Tiles(h.tiles),
      if (all && h.mixes.isNotEmpty) row('mix', h.mixes.any((m) => m.title.startsWith('Dagmix')) ? 'Dagmixen' : 'Voor jou', h.mixes, lines: 2),
      if ((all || _filter == 'Albums') && h.albums.isNotEmpty) row('recent', 'Recent gespeeld', h.albums, trailing: KButton('Nummers', quiet: true, onTap: () => openPage(context, MixScreen('Recent gespeeld', h.recent)))),
      if ((all || _filter == 'Playlists') && h.playlists.isNotEmpty) row('playlists', 'Jouw playlists', h.playlists),
      if ((all || _filter == 'Albums') && h.added.isNotEmpty) row('new', 'Recent toegevoegd', h.added),
      if ((all || _filter == 'Artiesten') && h.artists.isNotEmpty) row('artists', 'Artiesten die je vaak draait', h.artists),
      for (final (id, title, things) in h.other)
        if (all || things.any((t) => t.kind == (_filter == 'Albums' ? 'album' : 'artist'))) row(id, title, things),
    ];
    if (h.empty) return const [KEmpty('Nog geen muziek', 'Er staat nog geen muziek op deze server. Voeg in het beheer een muziekbibliotheek toe.')];
    if (rows.isEmpty) {
      return [KEmpty('Hier is nog niets', _filter == 'Playlists' ? 'Je hebt nog geen playlists. Maak er een in je bibliotheek.' : 'Dit vult zich vanzelf als je muziek luistert.', actions: [KButton('Naar je bibliotheek', onTap: () => goToTab(2))])];
    }
    return rows;
  }
}

const rTile = 6.0;

/// Six quick ways in, two next to each other; more on a wide screen.
class _Tiles extends StatelessWidget {
  final List<Thing> things;
  const _Tiles(this.things);
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
        child: LayoutBuilder(builder: (context, box) {
          // Large letters get the whole width, or words are cut in half.
          final columns = box.maxWidth >= 560 ? 3 : MediaQuery.textScalerOf(context).scale(14) > 21 ? 1 : 2, w = (box.maxWidth - 8 * (columns - 1)) / columns;
          return Wrap(spacing: 8, runSpacing: 8, children: [for (final t in things) SizedBox(width: w.floorToDouble(), child: _Tile(t))]);
        }),
      );
}

class _Tile extends StatelessWidget {
  final Thing thing;
  const _Tile(this.thing);
  @override
  Widget build(BuildContext context) => MergeSemantics(
        child: Semantics(
          button: true,
          child: Tappable(
            radius: rTile,
            pressScale: .95,
            onTap: () => openPage(context, thing.page(null)),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(rTile),
              child: ColoredBox(
                color: K.surface2,
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 56),
                  child: Row(children: [
                    thing.picture(56, radius: 0),
                    const SizedBox(width: 8),
                    Expanded(child: Text(thing.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: K.label.copyWith(fontSize: 14, height: 1.2, fontVariations: const [FontVariation('wdth', 90)]))),
                    ListenableBuilder(
                      listenable: NowFrom.instance,
                      builder: (_, __) => StreamBuilder(
                        stream: audio.mediaItem,
                        builder: (_, __) => NowFrom.instance.source?.name == thing.title && NowFrom.instance.source?.kind == thing.kind ? const Padding(padding: EdgeInsets.only(left: 4), child: PlayingBars(size: 16)) : const SizedBox.shrink(),
                      ),
                    ),
                    const SizedBox(width: 8),
                  ]),
                ),
              ),
            ),
          ),
        ),
      );
}
