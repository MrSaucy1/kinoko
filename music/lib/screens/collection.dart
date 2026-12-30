import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';

import '../data/downloads.dart';
import '../data/library.dart';
import '../data/models.dart';
import '../data/source.dart';
import '../player/handler.dart';
import '../widgets/common.dart';
import '../widgets/cover.dart';
import '../widgets/menu.dart';
import 'downloads.dart';
import 'shell.dart';

/// The page of an album, playlist, artist or mix: the cover on its own colour, that makes way while you
/// scroll. The play button stays, on the edge of the bar.
class CollectionPage extends StatefulWidget {
  final Thing thing;
  final String meta;
  final Object? hero;
  final PlaySource source;

  /// Null while there is nothing to play.
  final Future<void> Function(bool shuffle)? onPlay;
  final Widget? action;
  final VoidCallback? onMore;
  final List<Widget> slivers;
  const CollectionPage({super.key, required this.thing, required this.meta, required this.source, required this.onPlay, required this.slivers, this.hero, this.action, this.onMore});
  @override
  State<CollectionPage> createState() => _CollectionPageState();
}

class _CollectionPageState extends State<CollectionPage> {
  final _scroll = ScrollController();
  double? _header;
  static const _bar = 56.0, _row = 64.0;

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  double get _offset => _scroll.hasClients ? _scroll.offset : 0;

  Widget _moving(Widget Function(double offset, Widget? child) build, [Widget? child]) => AnimatedBuilder(animation: _scroll, child: child, builder: (_, c) => build(_offset, c));

  Widget _head(BuildContext context, double top) {
    final t = widget.thing, screen = MediaQuery.sizeOf(context), wide = screen.width >= 600, short = wide && screen.height < 480;
    final size = math.min(236.0, math.min(screen.width - 128, screen.height * (short ? .32 : wide ? .5 : MediaQuery.textScalerOf(context).scale(14) > 21 ? .22 : .32))).floorToDouble();
    Widget cover = t.picture(size);
    if (t.covers.isNotEmpty && t.flies) {
      cover = Cover(t.covers.first, size: size, round: t.round, from: 148, fallback: t.round ? Icons.person_rounded : Icons.album_rounded);
      if (widget.hero != null) cover = Hero(tag: widget.hero!, child: cover);
    }
    if (Motion.of(context) == MotionLevel.full) {
      cover = _moving((offset, child) {
        final k = (offset / (size + 40)).clamp(0.0, 1.0);
        return Transform.translate(offset: Offset(0, math.max(0, offset) * .45), child: Transform.scale(scale: 1 - .45 * k, child: Opacity(opacity: 1 - k, child: child)));
      }, cover);
    }
    final words = Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
      Semantics(header: true, child: Text(t.title, maxLines: 3, overflow: TextOverflow.ellipsis, style: K.page.copyWith(fontVariations: const [FontVariation('wdth', 85), FontVariation('wght', 750)]))),
      const SizedBox(height: 6),
      Text(widget.meta, maxLines: 3, overflow: TextOverflow.ellipsis, style: const TextStyle(color: K.onImage, height: 1.35)),
    ]);
    return Padding(
      // On a phone on its side the back button stands next to the cover, or the play button is off the screen.
      padding: EdgeInsets.fromLTRB(short ? 60 : 16, top + (short ? 12 : wide ? _bar : 32), 16, 4),
      child: wide
          ? Row(crossAxisAlignment: CrossAxisAlignment.end, children: [cover, const SizedBox(width: 24), Expanded(child: words)])
          : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Center(child: cover), const SizedBox(height: 20), words]),
    );
  }

  @override
  Widget build(BuildContext context) {
    final top = MediaQuery.paddingOf(context).top, bar = top + _bar;
    final play = widget.onPlay;
    double shown(double offset) => _header == null ? 0 : ((offset - (_header! - bar - 60)) / 60).clamp(0.0, 1.0);
    return Scaffold(
      body: CoverTint(widget.thing.covers.firstOrNull, builder: (context, color) {
        final tint = coverTint(color, KTint.album);
        return Stack(children: [
          Positioned(
            left: 0,
            right: 0,
            top: 0,
            height: math.max<double>(460, _header ?? 0),
            child: _moving((offset, child) => Transform.translate(offset: Offset(0, -math.max<double>(0, offset)), child: child), TintLayer(BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [tint, K.bg])))),
          ),
          Material(
            type: MaterialType.transparency,
            child: CustomScrollView(controller: _scroll, slivers: [
              SliverToBoxAdapter(child: MeasuredHeight(onChange: (h) => setState(() => _header = h), child: _head(context, top))),
              SliverToBoxAdapter(
                child: SizedBox(
                  height: _row,
                  child: Padding(
                    padding: const EdgeInsets.only(left: 4, right: 88),
                    child: Row(children: [
                      if (widget.action != null) widget.action!,
                      if (widget.onMore != null) IconButton(tooltip: 'Meer', icon: const Icon(Icons.more_horiz_rounded, color: K.onImage), onPressed: widget.onMore),
                      const Spacer(),
                      IconButton(tooltip: 'Door elkaar afspelen', icon: const Icon(Icons.shuffle_rounded), color: K.onImage, disabledColor: K.line, onPressed: play == null ? null : () => attempt(context, () => play(true))),
                    ]),
                  ),
                ),
              ),
              ...widget.slivers,
              SliverToBoxAdapter(child: SizedBox(height: roomBelow(context))),
            ]),
          ),
          Positioned(
            left: 0,
            right: 0,
            top: 0,
            height: bar,
            child: Stack(children: [
              Positioned.fill(child: IgnorePointer(child: _moving((offset, child) => Opacity(opacity: shown(offset), child: child), ColoredBox(color: tint)))),
              Padding(
                padding: EdgeInsets.fromLTRB(4, top, 80, 0),
                child: Row(children: [
                  if (Navigator.canPop(context)) IconButton(tooltip: 'Terug', color: K.text, icon: const Icon(Icons.arrow_back_rounded), onPressed: () => Navigator.maybePop(context)),
                  const SizedBox(width: 4),
                  Expanded(
                    // The page itself already has this as its heading.
                    child: ExcludeSemantics(child: _moving((offset, child) => Opacity(opacity: shown(offset), child: Transform.translate(offset: Offset(0, 10 * (1 - shown(offset))), child: child)), Text(widget.thing.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.heading.copyWith(fontSize: 17)))),
                  ),
                ]),
              ),
            ]),
          ),
          if (_header != null)
            Positioned(
              right: 16,
              top: 0,
              child: _moving((offset, child) => Transform.translate(offset: Offset(0, math.max(_header! + (_row - 56) / 2 - offset, bar - 28)), child: child), PlayButton(widget.source, onPlay: play == null ? null : () => play(false))),
            ),
        ]);
      }),
    );
  }
}

/// The songs of a page, that come up one after the other.
Widget songSliver(int count, Widget Function(int) row) => KEntrance.page(child: SliverList.builder(itemCount: count, itemBuilder: (_, i) => i < 9 ? KEnter(i, child: row(i)) : row(i)));

Widget _box(Widget child) => SliverToBoxAdapter(child: child);

/// What the server said, or what is on the device when it does not answer.
class _Loaded {
  final Json data;
  final List<Track> tracks;
  final bool offline;
  const _Loaded(this.data, this.tracks, [this.offline = false]);
}

Future<_Loaded> _load(String kind, int id, Json known, String path, String tracks) async {
  try {
    final d = await musicGet(path);
    return _Loaded(d, tracksOf(d[tracks]));
  } on ApiException catch (e) {
    final dl = MusicDownloads.instance, c = dl.collections.where((c) => c['kind'] == kind && c['id'] == id).firstOrNull;
    if (c == null || e.status > 0 && e.status < 500) rethrow;
    final here = dl.tracksOfCollection(c);
    if (here.isEmpty) rethrow;
    return _Loaded({'name': c['name'], 'title': c['name'], 'cover': c['cover'], 'artist': kind == 'album' ? here.first.artist : null, ...known, 'canEdit': false}, here, true);
  }
}

/// Above the songs when only the copy on the device is shown.
Widget _offlineNote(BuildContext context, int count) => _box(Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
      child: Row(children: [const Icon(Icons.cloud_off_rounded, size: 20, color: K.warn), const SizedBox(width: 8), Expanded(child: Text('Geen verbinding. ${count == 1 ? 'Dit nummer staat' : 'Deze $count nummers staan'} op dit apparaat.', style: small))]),
    ));

String _join(Iterable<Object?> parts) => parts.where((x) => x != null && '$x'.isNotEmpty).join(' · ');

class AlbumScreen extends StatefulWidget {
  final int id;
  final Json known;
  final Object? hero;
  const AlbumScreen(this.id, {super.key, this.known = const {}, this.hero});
  @override
  State<AlbumScreen> createState() => _AlbumScreenState();
}

class _AlbumScreenState extends State<AlbumScreen> {
  late Future<_Loaded> _future = _fetch();
  Future<_Loaded> _fetch() => _load('album', widget.id, widget.known, '/api/music/albums/${widget.id}', 'items');

  @override
  Widget build(BuildContext context) => FutureBuilder<_Loaded>(
        future: _future,
        builder: (context, snap) {
          final a = snap.data?.data ?? widget.known, tracks = snap.data?.tracks ?? const <Track>[], loaded = snap.hasData, title = '${a['title'] ?? ''}';
          final failed = snap.hasError && snap.connectionState == ConnectionState.done;
          final thing = Thing.album({'id': widget.id, ...a, 'title': title}), from = PlaySource('album', widget.id, title), artist = tracks.firstOrNull?.artistId ?? 0;
          final discs = {for (final t in tracks) t.discNo}.length;
          return CollectionPage(
            thing: thing,
            hero: widget.hero,
            source: from,
            meta: _join(['Album${a['artist'] == null ? '' : ' van ${a['artist']}'}${a['year'] == null ? '' : ', ${a['year']}'}', if (loaded) songs(tracks.length), if (loaded) fmtLong(tracks.fold<double>(0, (s, t) => s + t.duration))]),
            onPlay: tracks.isEmpty ? null : (shuffle) => NowFrom.instance.play(from, tracks, shuffle: shuffle),
            action: DownloadButton('album', widget.id, title, tracks),
            onMore: tracks.isEmpty
                ? null
                : () => collectionMenu(context, thing, tracks: () async => tracks, radio: () => audio.startRadio(albumId: widget.id), more: [if (artist > 0) (icon: Icons.person_outline_rounded, label: 'Naar artiest', onTap: () => openPage(context, ArtistScreen(artist)), danger: false)]),
            slivers: [
              if (failed)
                _box(KFailed(snap.error!, onRetry: () => setState(() {
        _future = _fetch();
      })))
              else if (!loaded)
                _box(KSkeleton(child: rowsSkeleton()))
              else ...[
                if (snap.data!.offline) _offlineNote(context, tracks.length),
                songSliver(tracks.length, (i) {
                  final tile = TrackTile(tracks[i], tracks, i, numbered: true, from: from), disc = tracks[i].discNo;
                  // More discs: every one counts from 1 again, so say which it is.
                  if (discs < 2 || i > 0 && tracks[i - 1].discNo == disc) return tile;
                  return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [_Disc(disc), tile]);
                }),
                if (artist > 0 && !snap.data!.offline) _box(_MoreOf(artist, '${tracks.first.artist == '${a['artist']}' ? a['artist'] : tracks.first.artist}', widget.id)),
              ],
            ],
          );
        },
      );
}

class _Disc extends StatelessWidget {
  final int number;
  const _Disc(this.number);
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
        child: Semantics(header: true, child: Row(children: [const Icon(Icons.album_outlined, size: 20, color: K.muted), const SizedBox(width: 12), Text('Schijf $number', style: K.label.copyWith(color: K.muted))])),
      );
}

/// Other albums of the same artist, below an album.
class _MoreOf extends StatefulWidget {
  final int artist, except;
  final String name;
  const _MoreOf(this.artist, this.name, this.except);
  @override
  State<_MoreOf> createState() => _MoreOfState();
}

class _MoreOfState extends State<_MoreOf> {
  List<Thing> _albums = const [];

  @override
  void initState() {
    super.initState();
    musicGet('/api/music/artists/${widget.artist}').then((a) {
      if (mounted) setState(() => _albums = [for (final x in listOf(a['albums'])) if (x['id'] != widget.except) Thing.album(x)]);
    }, onError: (_) {});
  }

  @override
  Widget build(BuildContext context) => _albums.isEmpty ? const SizedBox.shrink() : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [SectionTitle('Meer van ${widget.name}'), Shelf('artist-${widget.artist}', [for (final a in _albums) MusicCard(a)])]);
}

class ArtistScreen extends StatefulWidget {
  final int id;
  final Json known;
  final Object? hero;
  const ArtistScreen(this.id, {super.key, this.known = const {}, this.hero});
  @override
  State<ArtistScreen> createState() => _ArtistScreenState();
}

class _ArtistScreenState extends State<ArtistScreen> {
  late Future<_Loaded> _future = _fetch();
  Future<_Loaded> _fetch() => _load('artist', widget.id, widget.known, '/api/music/artists/${widget.id}', 'topTracks');
  bool _all = false, _wholeBio = false;

  @override
  Widget build(BuildContext context) => FutureBuilder<_Loaded>(
        future: _future,
        builder: (context, snap) {
          final a = {...widget.known, ...?snap.data?.data}, top = snap.data?.tracks ?? const <Track>[], name = '${a['name'] ?? ''}', albums = listOf(a['albums']), bio = '${a['bio'] ?? ''}';
          final failed = snap.hasError && snap.connectionState == ConnectionState.done;
          final thing = Thing.artist({'id': widget.id, 'image': a['image'], 'name': name}), from = PlaySource('artist', widget.id, name);
          final shown = _all ? top.length : math.min(5, top.length);
          return CollectionPage(
            thing: thing,
            hero: widget.hero,
            source: from,
            meta: _join(['Artiest', if (snap.hasData) albums.length == 1 ? '1 album' : '${albums.length} albums']),
            onPlay: top.isEmpty ? null : (shuffle) => NowFrom.instance.play(from, top, shuffle: shuffle),
            action: snap.hasData ? IconButton(tooltip: 'Start radio', icon: const Icon(Icons.radio_rounded, color: K.onImage), onPressed: () => attempt(context, () => audio.startRadio(artistId: widget.id), done: 'Radio gestart')) : null,
            onMore: top.isEmpty ? null : () => collectionMenu(context, thing, tracks: () async => top, radio: () => audio.startRadio(artistId: widget.id)),
            slivers: [
              if (failed)
                _box(KFailed(snap.error!, onRetry: () => setState(() {
        _future = _fetch();
      })))
              else if (!snap.hasData)
                _box(KSkeleton(child: rowsSkeleton()))
              else ...[
                if (top.isNotEmpty) ...[
                  _box(const SectionTitle('Populair')),
                  songSliver(shown, (i) => TrackTile(top[i], top, i, from: from)),
                  if (top.length > 5) _box(Align(alignment: Alignment.centerLeft, child: Padding(padding: const EdgeInsets.only(left: 8), child: KButton(_all ? 'Minder tonen' : 'Meer tonen', quiet: true, onTap: () => setState(() => _all = !_all))))),
                ],
                if (albums.isNotEmpty) ...[_box(const SectionTitle('Albums')), _box(Shelf('artist-${widget.id}', [for (final x in albums) MusicCard(Thing.album(x))]))],
                if (bio.isNotEmpty) ...[
                  _box(SectionTitle('Over $name')),
                  _box(Semantics(
                    button: true,
                    child: InkWell(onTap: () => setState(() => _wholeBio = !_wholeBio), child: Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 12), child: Text(bio, maxLines: _wholeBio ? null : 5, overflow: _wholeBio ? null : TextOverflow.ellipsis, style: K.story.copyWith(color: K.onImage)))),
                  )),
                ],
              ],
            ],
          );
        },
      );
}

/// Everything the user likes.
class LikesScreen extends StatefulWidget {
  const LikesScreen({super.key});
  @override
  State<LikesScreen> createState() => _LikesScreenState();
}

class _LikesScreenState extends State<LikesScreen> {
  static const _path = '/api/music/likes', _from = PlaySource('likes', 0, 'Gelikete nummers');
  int? _count;

  /// All of them, not only the ones that were scrolled to; what is on the device when there is no server.
  Future<List<Track>> _all() async {
    try {
      return tracksOf(await musicGetAll(_path));
    } on ApiException catch (e) {
      final here = _here;
      if (e.status > 0 && e.status < 500 || here.isEmpty) rethrow;
      return here;
    }
  }

  List<Track> get _here {
    final dl = MusicDownloads.instance, c = dl.collections.where((c) => c['kind'] == 'likes').firstOrNull;
    return c == null ? const [] : dl.tracksOfCollection(c);
  }

  @override
  Widget build(BuildContext context) {
    final here = _here;
    return CollectionPage(
      thing: Thing.likes(_count ?? here.length),
      source: _from,
      meta: _count == null ? 'Playlist' : 'Playlist · ${songs(_count!)}',
      onPlay: _count == 0 || _count == null && here.isEmpty ? null : (shuffle) async => NowFrom.instance.play(_from, await _all(), shuffle: shuffle),
      action: DownloadButton('likes', 0, 'Gelikete nummers', const [], fetch: _all),
      onMore: (_count ?? 0) == 0 ? null : () => collectionMenu(context, Thing.likes(_count!), tracks: _all),
      slivers: [
        PagedSliver<Track>(
          path: _path,
          pageSize: 100,
          parse: Track.fromJson,
          skeleton: rowsSkeleton(),
          onTotal: (n) => setState(() => _count = n),
          help: [if (here.isNotEmpty) KButton('Wat op dit apparaat staat', onTap: () => openPage(context, MixScreen('Gelikete nummers', here)))],
          empty: (_) => const KEmpty('Nog geen gelikete nummers', 'Tik op het hart bij een nummer. Je vindt het dan altijd hier terug.'),
          sliver: (_, all, near) => songSliver(all.length, (i) {
            near(i);
            return TrackTile(all[i], all, i, from: _from);
          }),
        ),
      ],
    );
  }
}

/// A list the server puts together: a mix of the day, or what was played lately.
class MixScreen extends StatelessWidget {
  final String title;
  final List<Track> tracks;
  const MixScreen(this.title, this.tracks, {super.key});
  @override
  Widget build(BuildContext context) {
    final covers = {for (final t in tracks) if (t.cover != null) t.cover!}.take(4).toList(), from = PlaySource('mix', 0, title);
    final thing = Thing('mix', title, songs(tracks.length), covers, (_) => this);
    return CollectionPage(
      thing: thing,
      source: from,
      meta: _join([songs(tracks.length), fmtLong(tracks.fold<double>(0, (s, t) => s + t.duration))]),
      onPlay: tracks.isEmpty ? null : (shuffle) => NowFrom.instance.play(from, tracks, shuffle: shuffle),
      onMore: tracks.isEmpty ? null : () => collectionMenu(context, thing, tracks: () async => tracks),
      slivers: [songSliver(tracks.length, (i) => TrackTile(tracks[i], tracks, i, from: from))],
    );
  }
}

class GenreScreen extends StatefulWidget {
  final int id;
  final String name;
  const GenreScreen(this.id, this.name, {super.key});
  @override
  State<GenreScreen> createState() => _GenreScreenState();
}

class _GenreScreenState extends State<GenreScreen> {
  List<Thing> _albums = const [];
  bool _any = false;
  String get _path => '/api/music/genres/${widget.id}';

  @override
  void initState() {
    super.initState();
    musicGet('/api/music/albums?genre=${widget.id}&sort=recent&limit=20').then((d) {
      if (mounted) setState(() => _albums = listOf(d['items']).map(Thing.album).toList());
    }, onError: (_) {});
  }

  Future<List<Track>> _all() async => tracksOf(await musicGetAll(_path, max: 2000));

  @override
  Widget build(BuildContext context) {
    final from = PlaySource('genre', widget.id, widget.name);
    final thing = Thing('mix', widget.name, 'Genre', [for (final a in _albums) ...a.covers.take(1)].take(4).toList(), (_) => widget);
    return CollectionPage(
      thing: thing,
      source: from,
      meta: 'Genre',
      onPlay: _any ? (shuffle) async => NowFrom.instance.play(from, await _all(), shuffle: shuffle) : null,
      onMore: _any ? () => collectionMenu(context, thing, tracks: _all) : null,
      slivers: [
        if (_albums.isNotEmpty) ...[_box(const SectionTitle('Albums')), _box(Shelf('genre-${widget.id}', [for (final a in _albums) MusicCard(a)])), _box(const SectionTitle('Nummers'))],
        PagedSliver<Track>(
          path: _path,
          pageSize: 100,
          parse: Track.fromJson,
          skeleton: rowsSkeleton(),
          onTotal: (_) => setState(() => _any = true),
          sliver: (_, all, near) => songSliver(all.length, (i) {
            near(i);
            return TrackTile(all[i], all, i, from: from);
          }),
        ),
      ],
    );
  }
}

class PlaylistScreen extends StatefulWidget {
  final int id;
  final Json known;
  const PlaylistScreen(this.id, {super.key, this.known = const {}});
  @override
  State<PlaylistScreen> createState() => _PlaylistScreenState();
}

class _PlaylistScreenState extends State<PlaylistScreen> {
  late Json _p = widget.known;
  List<Track> _tracks = [];
  Object? _error;
  bool _loaded = false, _offline = false, _editing = false;

  @override
  void initState() {
    super.initState();
    _get();
  }

  Future<void> _get() async {
    if (_error != null) setState(() => _error = null);
    try {
      final l = await _load('playlist', widget.id, widget.known, '/api/music/playlists/${widget.id}', 'items');
      if (mounted) {
        setState(() {
          _p = l.data;
          _tracks = l.tracks;
          _offline = l.offline;
          _loaded = true;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  /// Shown at once; the server follows, and a refusal reloads the real list.
  Future<void> _remove(Track t) async {
    final at = _tracks.indexWhere((x) => x.itemId == t.itemId);
    setState(() => _tracks = [for (final x in _tracks) if (x.itemId != t.itemId) x]);
    final ok = await attempt(context, () => api.delete('/api/music/playlists/${widget.id}/items/${t.itemId}').then((_) => playlistsChanged.value++), done: '${t.title} is uit de playlist', undo: () async {
      await putBack(widget.id, t, at);
      playlistsChanged.value++;
      if (mounted) await _get();
    });
    if (!ok && mounted) _get();
  }

  Future<void> _move(int from, int to) async {
    setState(() => _tracks.insert(to, _tracks.removeAt(from)));
    if (!await attempt(context, () => api.put('/api/music/playlists/${widget.id}/order', {'itemIds': [for (final t in _tracks) t.itemId]})) && mounted) _get();
  }

  Future<void> _rename() async {
    final name = await askName(context, 'Playlist hernoemen', initial: '${_p['name']}');
    if (name == null || name.trim().isEmpty || !mounted) return;
    if (await attempt(context, () => api.put('/api/music/playlists/${widget.id}', {'name': name}))) playlistsChanged.value++;
    if (mounted) _get();
  }

  Future<void> _delete(bool mine) async {
    final sure = await confirm(context, mine ? 'Playlist verwijderen?' : 'Playlist verlaten?', mine ? '"${_p['name']}" is dan weg, ook voor wie hem met je deelt.' : 'Je ziet "${_p['name']}" dan niet meer.', mine ? 'Verwijderen' : 'Verlaten');
    if (!sure || !mounted) return;
    if (!await attempt(context, () => api.delete('/api/music/playlists/${widget.id}'))) return;
    playlistsChanged.value++;
    if (mounted) Navigator.pop(context);
  }

  Future<void> _share() async {
    try {
      final people = listOf((await api.get('/api/users/directory'))['users']);
      final picked = {for (final s in listOf(_p['shares'])) (s['id'] as num).toInt(): s['edit'] == true};
      if (!mounted) return;
      final ok = await showKDialog<bool>(
        context,
        title: 'Playlist delen',
        text: people.isEmpty ? 'Er zijn nog geen andere gebruikers op deze server.' : 'Wie je kiest, ziet deze playlist in de eigen bibliotheek.',
        child: people.isEmpty ? null : StatefulBuilder(builder: (_, set) => Material(type: MaterialType.transparency, child: Column(children: [for (final u in people) _Person('${u['name']}', picked[(u['id'] as num).toInt()], (v) => set(() => v == null ? picked.remove((u['id'] as num).toInt()) : picked[(u['id'] as num).toInt()] = v))]))),
        actions: (ctx) => people.isEmpty ? [KButton('Sluiten', onTap: () => Navigator.pop(ctx))] : [KButton('Annuleren', onTap: () => Navigator.pop(ctx)), KButton('Opslaan', primary: true, onTap: () => Navigator.pop(ctx, true))],
      );
      if (ok != true) return;
      await api.put('/api/music/playlists/${widget.id}/shares', {
        'users': [for (final e in picked.entries) {'id': e.key, 'edit': e.value}]
      });
      if (mounted) {
        showMessage(context, picked.isEmpty ? 'Deze playlist is alleen van jou' : 'Gedeeld met ${picked.length == 1 ? '1 persoon' : '${picked.length} personen'}');
        _get();
      }
    } catch (e) {
      if (mounted) showMessage(context, e is ApiException ? e : 'Er ging iets mis. Probeer het opnieuw.');
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_editing) return _edit(context);
    final name = '${_p['name'] ?? ''}', mine = _p['mine'] == true, canEdit = _p['canEdit'] == true && !_offline;
    final thing = Thing.playlist({'id': widget.id, 'count': _tracks.length, ..._p, 'name': name}), from = PlaySource('playlist', widget.id, name);
    final shared = numOf(_p['shared']).toInt();
    MenuLine line(IconData icon, String label, VoidCallback onTap, {bool danger = false}) => (icon: icon, label: label, onTap: onTap, danger: danger);
    return CollectionPage(
      thing: thing,
      source: from,
      meta: _join([mine || _p['owner'] == null ? 'Playlist' : 'Playlist van ${_p['owner']}', if (_loaded) songs(_tracks.length), if (_tracks.isNotEmpty) fmtLong(_tracks.fold<double>(0, (s, t) => s + t.duration)), if (mine && shared > 0) 'gedeeld']),
      onPlay: _tracks.isEmpty ? null : (shuffle) => NowFrom.instance.play(from, _tracks, shuffle: shuffle),
      action: DownloadButton('playlist', widget.id, name, _tracks),
      onMore: !_loaded || _offline
          ? null
          : () => collectionMenu(context, thing, tracks: () async => _tracks, more: [
                if (canEdit && _tracks.length > 1) line(Icons.swap_vert_rounded, 'Volgorde aanpassen', () => setState(() => _editing = true)),
                if (mine) line(Icons.group_add_outlined, 'Delen', _share),
                if (mine) line(Icons.edit_outlined, 'Hernoemen', _rename),
                line(mine ? Icons.delete_outline_rounded : Icons.logout_rounded, mine ? 'Verwijderen' : 'Verlaten', () => _delete(mine), danger: true),
              ]),
      slivers: [
        if (_error != null)
          _box(KFailed(_error!, onRetry: _get))
        else if (!_loaded)
          _box(KSkeleton(child: rowsSkeleton()))
        else if (_tracks.isEmpty)
          _box(KEmpty('Deze playlist is nog leeg', 'Kies bij een nummer of album Meer en dan Aan playlist toevoegen.', actions: [KButton('Muziek zoeken', icon: Icons.search_rounded, onTap: () => goToTab(1))]))
        else ...[
          if (_offline) _offlineNote(context, _tracks.length),
          songSliver(_tracks.length, (i) {
            final t = _tracks[i];
            return TrackTile(t, _tracks, i, from: from, onRemove: canEdit ? () => _remove(t) : null);
          }),
        ],
      ],
    );
  }

  /// Dragging and swiping songs, on a page of its own so scrolling and dragging do not get in each other's way.
  Widget _edit(BuildContext context) => PopScope(
        canPop: false,
        onPopInvokedWithResult: (did, _) {
          if (!did) setState(() => _editing = false);
        },
        child: Scaffold(
          appBar: AppBar(
            automaticallyImplyLeading: false,
            title: const Text('Volgorde'),
            actions: [Padding(padding: const EdgeInsets.only(right: 8), child: KButton('Klaar', quiet: true, onTap: () => setState(() => _editing = false)))],
          ),
          body: ReorderableListView.builder(
            padding: EdgeInsets.only(bottom: roomBelow(context)),
            buildDefaultDragHandles: false,
            header: const Padding(padding: EdgeInsets.fromLTRB(16, 0, 16, 8), child: Text('Sleep aan de greep om de volgorde te veranderen. Veeg naar links om een nummer weg te halen.', style: small)),
            itemCount: _tracks.length,
            onReorderItem: _move,
            itemBuilder: (context, i) {
              final t = _tracks[i];
              return SwipeAway(key: ValueKey('pl-${t.itemId}'), onGone: () => _remove(t), child: DragRow(t, i));
            },
          ),
        ),
      );
}

/// Somebody to share with: null is no, false listens, true may change it too.
class _Person extends StatelessWidget {
  final String name;
  final bool? value;
  final ValueChanged<bool?> onChanged;
  const _Person(this.name, this.value, this.onChanged);
  @override
  Widget build(BuildContext context) => Column(children: [
        CheckboxListTile(contentPadding: EdgeInsets.zero, controlAffinity: ListTileControlAffinity.leading, value: value != null, title: Text(name, style: K.label), onChanged: (v) => onChanged(v == true ? false : null)),
        if (value != null) Padding(padding: const EdgeInsets.only(left: 48), child: KSwitchRow('Mag ook wijzigen', value: value!, divider: false, onChanged: onChanged)),
      ]);
}

/// A song with a handle to drag it by; for the order of a playlist and of the queue.
class DragRow extends StatelessWidget {
  final Track track;
  final int index;
  final bool current;
  final VoidCallback? onTap;

  /// For the arrows of a keyboard on the handle.
  final ValueChanged<int>? onMove;
  const DragRow(this.track, this.index, {super.key, this.current = false, this.onTap, this.onMove});
  @override
  Widget build(BuildContext context) => InkWell(
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 60),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 6, 4, 6),
            child: Row(children: [
              Cover(track.cover, size: 44, radius: 4),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                  Text(track.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.label.copyWith(fontWeight: current ? FontWeight.w700 : FontWeight.w500, color: current ? K.orchid : K.text)),
                  Text(track.artist, maxLines: 1, overflow: TextOverflow.ellipsis, style: small),
                ]),
              ),
              if (current) const Padding(padding: EdgeInsets.only(left: 8), child: PlayingBars()),
              CallbackShortcuts(
                bindings: {
                  if (onMove != null) const SingleActivator(LogicalKeyboardKey.arrowUp): () => onMove!(-1),
                  if (onMove != null) const SingleActivator(LogicalKeyboardKey.arrowDown): () => onMove!(1),
                },
                child: Focus(
                  canRequestFocus: onMove != null,
                  child: Builder(
                    builder: (context) => DecoratedBox(
                      decoration: BoxDecoration(borderRadius: BorderRadius.circular(K.rControl), border: Border.all(width: 2, color: onMove != null && Focus.of(context).hasFocus ? Colors.white : Colors.transparent)),
                      child: ReorderableDragStartListener(index: index, child: const SizedBox(width: K.touch, height: K.touch, child: Icon(Icons.drag_handle_rounded, color: K.muted, semanticLabel: 'Verslepen'))),
                    ),
                  ),
                ),
              ),
            ]),
          ),
        ),
      );
}

/// Swipe to the left to take a row away.
class SwipeAway extends StatelessWidget {
  final VoidCallback onGone;
  final bool enabled;
  final Widget child;
  const SwipeAway({required super.key, required this.onGone, required this.child, this.enabled = true});
  @override
  Widget build(BuildContext context) => Dismissible(
        key: ValueKey(key),
        direction: enabled ? DismissDirection.endToStart : DismissDirection.none,
        background: Container(color: const Color(0xFF4A2328), alignment: Alignment.centerRight, padding: const EdgeInsets.only(right: 20), child: const Icon(Icons.delete_outline_rounded)),
        onDismissed: (_) => onGone(),
        child: child,
      );
}
