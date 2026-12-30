import 'dart:async';

import 'package:flutter/material.dart';
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';

import '../data/downloads.dart';
import '../data/library.dart';
import '../data/models.dart';
import '../data/source.dart';
import '../widgets/common.dart';
import '../widgets/menu.dart';
import 'collection.dart';
import 'shell.dart';

String megabytes(int bytes) => bytes >= 1 << 30 ? '${(bytes / (1 << 30)).toStringAsFixed(1).replaceAll('.', ',')} GB' : '${(bytes / (1 << 20)).round()} MB';

/// Keeps a list on the device, shows how far that is, and lets go of it again.
/// [fetch] gets the songs when the page does not have them all.
class DownloadButton extends StatelessWidget {
  final String kind, name;
  final int id;
  final List<Track> tracks;
  final Future<List<Track>> Function()? fetch;
  const DownloadButton(this.kind, this.id, this.name, this.tracks, {super.key, this.fetch});

  Future<void> _tap(BuildContext context, bool on) async {
    final dl = MusicDownloads.instance;
    if (on) return removeDownload(context, kind, id, name);
    final wait = MusicPrefs.downloadWifiOnly && !Net.onWifi;
    final ok = await attempt(context, () async {
      final list = fetch == null ? tracks : await fetch!();
      await dl.add(kind, id, name, list.firstOrNull?.cover, list);
    }, done: wait ? 'Wordt gedownload zodra je op wifi zit' : 'Download gestart', undo: () => dl.remove(kind, id));
    if (ok) unawaited(dl.sync()); // picks up what changed on the server meanwhile
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: MusicDownloads.instance,
        builder: (context, _) {
          final dl = MusicDownloads.instance, c = dl.collections.where((c) => c['kind'] == kind && c['id'] == id).firstOrNull;
          final on = c != null, all = on ? listLength(c['trackIds']) : 0, here = on ? dl.tracksOfCollection(c).length : 0, complete = on && here >= all;
          final Widget icon;
          if (complete) {
            icon = const Icon(Icons.download_done_rounded, color: K.orchid, key: ValueKey(2));
          } else if (on) {
            icon = SizedBox(
              key: const ValueKey(1),
              width: 24,
              height: 24,
              child: Stack(alignment: Alignment.center, children: [
                CircularProgressIndicator(value: here / all, strokeWidth: 2.5, backgroundColor: K.track),
                Icon(dl.status.startsWith('Wacht') ? Icons.wifi_off_rounded : Icons.arrow_downward_rounded, size: 14, color: K.onImage),
              ]),
            );
          } else {
            icon = const Icon(Icons.download_rounded, color: K.onImage, key: ValueKey(0));
          }
          return IconButton(
            tooltip: complete ? 'Gedownload, tik om te verwijderen' : on ? 'Wordt gedownload: $here van $all' : 'Downloaden',
            disabledColor: K.line,
            icon: AnimatedSwitcher(
              duration: K.dur(context, const Duration(milliseconds: 250)),
              transitionBuilder: (child, a) => ScaleTransition(scale: a.drive(CurveTween(curve: child.key == const ValueKey(2) ? KMotion.loose : KMotion.ease)).drive(Tween(begin: .7, end: 1)), child: FadeTransition(opacity: a, child: child)),
              child: icon,
            ),
            onPressed: !on && tracks.isEmpty && fetch == null ? null : () => _tap(context, on),
          );
        },
      );
}

int listLength(Object? v) => listOf2(v).length;

Future<void> removeDownload(BuildContext context, String kind, int id, String name) async {
  if (!await confirm(context, 'Download verwijderen?', '"$name" blijft op de server staan. Zonder verbinding kun je het dan niet meer afspelen.', 'Verwijderen')) return;
  await MusicDownloads.instance.remove(kind, id);
  if (context.mounted) showMessage(context, 'Download verwijderd');
}

/// Something that is (partly) on the device. Opens from there, without the server.
class DownloadRow extends StatelessWidget {
  final Json collection;
  const DownloadRow(this.collection, {super.key});
  @override
  Widget build(BuildContext context) {
    final c = collection, kind = '${c['kind']}', id = numOf(c['id']).toInt(), name = '${c['name'] ?? ''}', here = MusicDownloads.instance.tracksOfCollection(c).length, all = listLength(c['trackIds']);
    final thing = Thing(kind, name, '${switch (kind) { 'album' => 'Album', _ => 'Playlist' }} · ${here < all ? '$here van ${songs(all)}' : songs(all)}', [if (c['cover'] != null) '${c['cover']}'], (_) => OfflineScreen(kind, id));
    return ThingRow(thing, full: false, trailing: IconButton(tooltip: 'Download verwijderen', icon: const Icon(Icons.delete_outline_rounded, color: K.muted), onPressed: () => removeDownload(context, kind, id, name)));
  }
}

/// What of [collection] is on the device.
class OfflineScreen extends StatelessWidget {
  final String kind;
  final int id;
  const OfflineScreen(this.kind, this.id, {super.key});
  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: MusicDownloads.instance,
        builder: (context, _) {
          final dl = MusicDownloads.instance, c = dl.collections.where((c) => c['kind'] == kind && c['id'] == id).firstOrNull;
          final tracks = c == null ? const <Track>[] : dl.tracksOfCollection(c), name = '${c?['name'] ?? 'Download'}', from = PlaySource(kind, id, name);
          final thing = Thing(kind, name, songs(tracks.length), [if (c?['cover'] != null) '${c!['cover']}'], (_) => this);
          return CollectionPage(
            thing: thing,
            source: from,
            meta: 'Op dit apparaat · ${tracks.length < listLength(c?['trackIds']) ? '${tracks.length} van ${songs(listLength(c?['trackIds']))}' : songs(tracks.length)}',
            onPlay: tracks.isEmpty ? null : (shuffle) => NowFrom.instance.play(from, tracks, shuffle: shuffle),
            action: DownloadButton(kind, id, name, tracks),
            onMore: tracks.isEmpty ? null : () => collectionMenu(context, thing, tracks: () async => tracks),
            slivers: [
              if (tracks.isEmpty)
                SliverToBoxAdapter(child: KEmpty('Nog niets op dit apparaat', c == null ? 'Deze download is verwijderd.' : 'Het downloaden gaat verder zodra er verbinding is.'))
              else
                songSliver(tracks.length, (i) => TrackTile(tracks[i], tracks, i, from: from, numbered: kind == 'album')),
            ],
          );
        },
      );
}

/// Everything on the device. Works without the server.
class DownloadsSliver extends StatelessWidget {
  const DownloadsSliver({super.key});
  static const _from = PlaySource('downloads', 0, 'Downloads');

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: MusicDownloads.instance,
        builder: (context, _) {
          final dl = MusicDownloads.instance, limit = MusicPrefs.downloadLimitMb;
          Future<void> play(bool shuffle) => attempt(context, () => NowFrom.instance.play(_from, dl.allTracks, shuffle: shuffle));
          final problem = const ['Opslag vol', 'Opslaglimiet bereikt', 'Geen verbinding', 'Downloaden is mislukt', 'Niet alles kon worden gedownload'].contains(dl.status);
          return SliverList.list(children: [
            Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 0), child: Text('${songs(dl.count)} · ${megabytes(dl.bytes)}${limit > 0 ? ' van ${megabytes(limit << 20)}' : ''}', style: small)),
            if (dl.status.isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 8, 0),
                child: Row(children: [
                  Icon(problem ? Icons.error_outline_rounded : dl.status.startsWith('Wacht') ? Icons.wifi_off_rounded : Icons.downloading_rounded, size: 20, color: problem ? K.bad : K.orchid),
                  const SizedBox(width: 8),
                  Expanded(child: Semantics(liveRegion: true, child: Text('${dl.status}${dl.progress.isEmpty ? '' : ', ${dl.progress}'}', style: small.copyWith(color: K.text)))),
                  if (problem) KButton('Opnieuw', quiet: true, onTap: dl.retry),
                ]),
              ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: KSwitchRow(
                'Gelikete nummers downloaden',
                sub: 'Blijft vanzelf gelijk met wat je liket',
                value: dl.has('likes', 0),
                divider: false,
                onChanged: (v) async {
                  if (!v) return removeDownload(context, 'likes', 0, 'Gelikete nummers');
                  await attempt(context, () async {
                    final tracks = tracksOf(await musicGetAll('/api/music/likes'));
                    await dl.add('likes', 0, 'Gelikete nummers', tracks.firstOrNull?.cover, tracks);
                  });
                },
              ),
            ),
            if (dl.count > 0)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
                child: Wrap(spacing: 8, runSpacing: 8, children: [
                  KButton('Alles afspelen', icon: Icons.play_arrow_rounded, primary: true, onTap: () => play(false)),
                  KButton('Door elkaar', icon: Icons.shuffle_rounded, onTap: () => play(true)),
                ]),
              ),
            if (dl.collections.isEmpty) KEmpty('Nog niets gedownload', 'Open een album of playlist en tik op het pijltje omlaag. Daarna speelt het ook zonder verbinding.', actions: [KButton('Muziek zoeken', icon: Icons.search_rounded, onTap: () => goToTab(1))]),
            for (final c in dl.collections) DownloadRow(c),
          ]);
        },
      );
}

/// The same as a page of its own.
class DownloadsScreen extends StatelessWidget {
  const DownloadsScreen({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(appBar: AppBar(title: const Text('Downloads')), body: CustomScrollView(slivers: [const DownloadsSliver(), SliverToBoxAdapter(child: SizedBox(height: roomBelow(context)))]));
}
