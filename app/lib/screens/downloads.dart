import 'package:flutter/material.dart';

import '../core/theme.dart';
import '../services/downloads.dart';
import '../widgets/common.dart';
import '../widgets/page_head.dart';
import 'player.dart';

class DownloadsScreen extends StatelessWidget {
  const DownloadsScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final dl = Downloads.instance;
    return SafeArea(
      bottom: false,
      child: ListenableBuilder(
        listenable: dl,
        builder: (context, _) {
          final items = dl.items;
          final others = dl.othersBytes;
          if (items.isEmpty && others == 0) {
            return const Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              PageHead('Downloads'),
              Expanded(child: KEmpty('Nog niets gedownload', 'Kies bij een film Meer en dan Downloaden, of tik op het pijltje naast een aflevering. Daarna kijk je zonder internet.')),
            ]);
          }
          return ListView.builder(
            padding: const EdgeInsets.only(bottom: 24),
            itemCount: items.length + 2,
            itemBuilder: (context, i) => i == 0
                ? const PageHead('Downloads')
                : i <= items.length
                    ? Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: _row(context, dl, items[i - 1]))
                    // Said, so nobody wonders where the space went; whose they are stays private.
                    : others == 0
                        ? const SizedBox.shrink()
                        : Padding(padding: const EdgeInsets.all(16), child: Text('Downloads van andere accounts of servers op dit toestel gebruiken ${fmtSize(others)}. Log daar in om ze te verwijderen.', style: K.small(false))),
          );
        },
      ),
    );
  }

  Widget _row(BuildContext context, Downloads dl, DownloadItem d) {
    final done = d.status == 'done';
    final status = switch (d.status) {
      'done' => [d.meta['resolution'], fmtSize(d.total > 0 ? d.total : d.meta['size'] as num?)].where((x) => x != null && x != '').join(', '),
      'downloading' => '${(d.progress * 100).round()}%, ${fmtSize(d.received)} van ${fmtSize(d.total)}',
      'failed' => d.error ?? 'Mislukt',
      'waiting' => 'Wacht op verbinding, ${(d.progress * 100).round()}%',
      'queued' => 'In de wachtrij',
      _ => d.error ?? 'Gepauzeerd, ${(d.progress * 100).round()}%',
    };
    final poster = dl.posterOf(d);
    final info = Row(children: [
      ClipRRect(
        borderRadius: BorderRadius.circular(K.rImage),
        child: SizedBox(width: 56, height: 84, child: poster.existsSync() ? Image.file(poster, fit: BoxFit.cover, cacheWidth: 168, errorBuilder: (_, __, ___) => const ColoredBox(color: K.surface2)) : const ColoredBox(color: K.surface2, child: Icon(Icons.movie_outlined, color: K.muted))),
      ),
      const SizedBox(width: 12),
      Expanded(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(d.meta['title'].toString(), maxLines: 1, overflow: TextOverflow.ellipsis, style: K.label),
          if ((d.meta['subtitle'] ?? '') != '') Text(d.meta['subtitle'].toString(), maxLines: 1, overflow: TextOverflow.ellipsis, style: K.small(false)),
          if (!done) Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: KProgress(d.progress)),
          Text(status, maxLines: 3, overflow: TextOverflow.ellipsis, style: K.small(false).copyWith(color: d.status == 'failed' ? K.bad : K.muted, fontFeatures: K.digits)),
        ]),
      ),
    ]);
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 8),
      decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: K.surface3))),
      child: Row(children: [
        Expanded(child: done ? Semantics(button: true, child: Tappable(radius: K.rControl, onTap: () => openPlayer(context, PlayRequest(offline: d)), child: info)) : info),
        if (d.busy) RoundIcon(Icons.pause_rounded, tooltip: 'Pauzeren', onTap: () => dl.pause(d)),
        if (d.status == 'paused' || d.status == 'failed') RoundIcon(Icons.play_arrow_rounded, tooltip: 'Hervatten', onTap: () => dl.resume(d)),
        RoundIcon(Icons.delete_outline_rounded, iconSize: 24, tooltip: 'Verwijderen', onTap: () async {
          if (await confirmDialog(context, title: 'Download verwijderen?', text: '${d.meta['title']} wordt van dit toestel gehaald. Op de server blijft hij staan.', ok: 'Verwijderen')) dl.remove(d);
        }),
      ]),
    );
  }
}
