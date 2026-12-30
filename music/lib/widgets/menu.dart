import 'package:flutter/material.dart';
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';

import '../data/library.dart';
import '../data/models.dart';
import '../player/handler.dart';
import '../screens/collection.dart';
import 'common.dart';
import 'cover.dart';

/// One line of a menu.
class MenuRow extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback? onTap;
  final bool danger;
  final String sub;
  final Widget? trailing;

  /// Chosen or not, for a line that is one of several choices.
  final bool? selected;
  const MenuRow(this.icon, this.label, this.onTap, {super.key, this.danger = false, this.sub = '', this.trailing, this.selected});
  @override
  Widget build(BuildContext context) {
    final on = selected ?? false;
    return Semantics(
      button: true,
      selected: selected,
      child: InkWell(
        borderRadius: BorderRadius.circular(K.rControl),
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: K.touch),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Row(children: [
              Icon(icon, size: 24, color: danger ? K.bad : on ? K.orchid : K.muted),
              const SizedBox(width: 16),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                  Text(label, style: K.label.copyWith(fontWeight: FontWeight.w500, color: danger ? K.bad : on ? K.orchid : K.text)),
                  if (sub.isNotEmpty) Text(sub, maxLines: 2, overflow: TextOverflow.ellipsis, style: small),
                ]),
              ),
              if (trailing != null) trailing!,
            ]),
          ),
        ),
      ),
    );
  }
}

typedef MenuLine = ({IconData icon, String label, VoidCallback onTap, bool danger});

/// Everything you can do with a song.
void trackMenu(BuildContext context, Track t, {VoidCallback? onRemove}) => _menu(
      context,
      picture: Cover(t.cover, size: 48, radius: 4),
      title: t.title,
      sub: '${t.artist} · ${t.album}',
      tracks: () async => [t],
      next: () => audio.playNext(t),
      radio: () => audio.startRadio(track: t),
      more: (host) => [
        if (t.albumId > 0) (icon: Icons.album_outlined, label: 'Naar album', onTap: () => openPage(host, AlbumScreen(t.albumId)), danger: false),
        if (t.artistId > 0) (icon: Icons.person_outline_rounded, label: 'Naar artiest', onTap: () => openPage(host, ArtistScreen(t.artistId)), danger: false),
        if (onRemove != null) (icon: Icons.remove_circle_outline_rounded, label: 'Uit deze playlist halen', onTap: onRemove, danger: false),
      ],
    );

/// Everything you can do with an album, a playlist or a mix. [tracks] fetches what is not on the page yet.
void collectionMenu(BuildContext context, Thing thing, {required Future<List<Track>> Function() tracks, Future<void> Function()? radio, List<MenuLine> more = const []}) =>
    _menu(context, picture: thing.picture(48, radius: 4), title: thing.title, sub: thing.sub, tracks: tracks, next: () async => audio.playAllNext(await tracks()), radio: radio, more: (_) => more);

void _menu(BuildContext context, {required Widget picture, required String title, required String sub, required Future<List<Track>> Function() tracks, required Future<void> Function() next, Future<void> Function()? radio, required List<MenuLine> Function(BuildContext host) more}) {
  // The row that was pressed can be rebuilt or scrolled away while the menu is
  // open, so what the menu does hangs on something that stays.
  final host = Navigator.of(context, rootNavigator: true).context;
  showKSheet<void>(context, children: (_) => [_Menu(host: host, picture: picture, title: title, sub: sub, tracks: tracks, next: next, radio: radio, more: more(host))]);
}

class _Menu extends StatefulWidget {
  final BuildContext host;
  final Widget picture;
  final String title, sub;
  final Future<List<Track>> Function() tracks;
  final Future<void> Function() next;
  final Future<void> Function()? radio;
  final List<MenuLine> more;
  const _Menu({required this.host, required this.picture, required this.title, required this.sub, required this.tracks, required this.next, required this.radio, required this.more});
  @override
  State<_Menu> createState() => _MenuState();
}

class _MenuState extends State<_Menu> {
  /// The menu made way for the list of playlists.
  bool _playlists = false;

  Widget _row(IconData icon, String label, VoidCallback onTap, {bool danger = false}) => MenuRow(icon, label, () {
        Navigator.pop(context); // the menu itself, not the page below it
        onTap();
      }, danger: danger);

  @override
  Widget build(BuildContext context) {
    final w = widget, host = w.host;
    return AnimatedSwitcher(
      duration: K.dur(context, KMotion.base),
      layoutBuilder: (now, _) => now ?? const SizedBox.shrink(),
      child: _playlists
          ? _PickPlaylist(host, w.tracks)
          : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const SizedBox(height: 12),
              Row(children: [
                w.picture,
                const SizedBox(width: 12),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(w.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: K.label.copyWith(fontSize: 16)),
                    if (w.sub.isNotEmpty) Text(w.sub, maxLines: 2, overflow: TextOverflow.ellipsis, style: small),
                  ]),
                ),
              ]),
              const Padding(padding: EdgeInsets.symmetric(vertical: 8), child: Divider()),
              _row(Icons.playlist_play_rounded, 'Speel hierna', () => _queued(host, w.next, 'Speelt hierna')),
              _row(Icons.queue_music_rounded, 'Aan wachtrij toevoegen', () => _queued(host, () async => audio.addToQueue(await w.tracks()), 'Toegevoegd aan de wachtrij')),
              MenuRow(Icons.playlist_add_rounded, 'Aan playlist toevoegen', () => setState(() => _playlists = true)),
              if (w.radio != null) _row(Icons.radio_rounded, 'Start radio', () => attempt(host, w.radio!, done: 'Radio gestart')),
              for (final m in w.more) _row(m.icon, m.label, m.onTap, danger: m.danger),
            ]),
    );
  }
}

/// Puts something in the queue; what was put in can be taken out again.
Future<void> _queued(BuildContext host, Future<void> Function() add, String done) async {
  final before = {for (final e in audio.entries) e.uid};
  var added = <int>{};
  await attempt(host, () async {
    await add();
    added = {for (final e in audio.entries) if (!before.contains(e.uid)) e.uid};
  }, done: before.isEmpty ? 'Speelt nu' : done, undo: before.isEmpty ? null : () async {
    for (final id in added) {
      final all = audio.entries, i = all.indexWhere((e) => e.uid == id);
      if (i >= 0 && i != audio.currentIndex) await audio.removeQueueItemAt(i);
    }
  });
}

/// The user's playlists, in the place of the menu.
class _PickPlaylist extends StatefulWidget {
  final BuildContext host;
  final Future<List<Track>> Function() tracks;
  const _PickPlaylist(this.host, this.tracks);
  @override
  State<_PickPlaylist> createState() => _PickPlaylistState();
}

class _PickPlaylistState extends State<_PickPlaylist> {
  late final Future<List<Track>> _tracks = widget.tracks();
  late Future<List<Json>> _lists = _load();
  int? _adding;

  Future<List<Json>> _load() async {
    final tracks = await _tracks;
    final d = await musicGet('/api/music/playlists${tracks.length == 1 ? '?track=${tracks.first.id}' : ''}');
    return listOf(d['items']).where((p) => p['canEdit'] == true).toList();
  }

  Future<void> _add(int id, String name) async {
    if (_adding != null) return;
    setState(() => _adding = id);
    final host = widget.host, ids = [for (final t in await _tracks) t.id];
    if (!host.mounted) return;
    await attempt(host, () => api.post('/api/music/playlists/$id/items', {'trackIds': ids}).then((_) => playlistsChanged.value++), done: 'Toegevoegd aan $name', undo: () => _takeOut(id, ids));
    if (mounted) Navigator.pop(context);
  }

  /// The server puts new songs at the end: take the last ones that are ours out again.
  static Future<void> _takeOut(int playlist, List<int> ids) async {
    final items = tracksOf((await musicGet('/api/music/playlists/$playlist'))['items']), left = List.of(ids);
    for (final t in items.reversed) {
      if (left.isEmpty) break;
      if (left.remove(t.id)) await api.delete('/api/music/playlists/$playlist/items/${t.itemId}');
    }
    playlistsChanged.value++;
  }

  Future<void> _new() async {
    final host = widget.host, tracks = _tracks;
    Navigator.pop(context);
    final name = await askName(host, 'Nieuwe playlist', ok: 'Maken');
    if (name == null || name.trim().isEmpty || !host.mounted) return;
    int? made;
    await attempt(host, () async {
      final r = await api.post('/api/music/playlists', {'name': name});
      made = (r['id'] as num).toInt();
      await api.post('/api/music/playlists/$made/items', {'trackIds': [for (final t in await tracks) t.id]});
      playlistsChanged.value++;
    }, done: 'Playlist gemaakt', undo: () => api.delete('/api/music/playlists/$made').then((_) => playlistsChanged.value++));
  }

  @override
  Widget build(BuildContext context) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Padding(padding: const EdgeInsets.only(top: 12, bottom: 8), child: Semantics(header: true, child: Text('Aan playlist toevoegen', style: K.heading.copyWith(fontSize: 20)))),
        MenuRow(Icons.add_rounded, 'Nieuwe playlist', _new),
        FutureBuilder<List<Json>>(
          future: _lists,
          builder: (context, snap) {
            if (snap.hasError && snap.connectionState == ConnectionState.done) {
              return KFailed(snap.error!, padding: const EdgeInsets.symmetric(vertical: 16), onRetry: () => setState(() {
                    _lists = _load();
                  }));
            }
            if (!snap.hasData) return KSkeleton(child: rowsSkeleton(3));
            return Column(children: [
              for (final p in snap.data!)
                () {
                  final id = (p['id'] as num).toInt(), thing = Thing.playlist(p), done = p['has'] == true || _adding == id;
                  return InkWell(
                    onTap: () => _add(id, thing.title),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 6),
                      child: Row(children: [
                        thing.picture(48, radius: 4),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Text(thing.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.label),
                            Text(p['has'] == true ? 'Staat er al in' : thing.sub, maxLines: 1, overflow: TextOverflow.ellipsis, style: small),
                          ]),
                        ),
                        AnimatedSwitcher(
                          duration: K.dur(context, KMotion.base),
                          transitionBuilder: (child, a) => ScaleTransition(scale: a, child: child),
                          child: Icon(done ? Icons.check_rounded : Icons.add_rounded, key: ValueKey(done), color: done ? K.orchid : K.muted),
                        ),
                      ]),
                    ),
                  );
                }(),
            ]);
          },
        ),
      ]);
}

/// Puts [t] back at [at] in a playlist it was taken out of.
Future<void> putBack(int playlist, Track t, int at) async {
  await api.post('/api/music/playlists/$playlist/items', {'trackIds': [t.id]});
  final now = [for (final x in tracksOf((await musicGet('/api/music/playlists/$playlist'))['items'])) x.itemId];
  now.insert(at.clamp(0, now.length - 1), now.removeLast());
  await api.put('/api/music/playlists/$playlist/order', {'itemIds': now});
}
