import 'package:flutter/material.dart';

import 'api.dart';
import 'theme.dart';
import 'widgets.dart';

/// Where texts, pictures and subtitles come from. Shown when the server does not say it itself
/// (older ones don't); TMDB asks for its sentence literally.
const _sources = <Json>[
  {'name': 'TMDB', 'url': 'https://www.themoviedb.org', 'text': 'This product uses the TMDB API but is not endorsed or certified by TMDB.'},
  {'name': 'Cinemeta', 'url': 'https://www.strem.io', 'text': 'Titels, beschrijvingen en posters.'},
  {'name': 'Wikidata', 'url': 'https://www.wikidata.org', 'text': 'Filmreeksen en leeftijden (CC0).'},
  {'name': 'OpenSubtitles', 'url': 'https://www.opensubtitles.org', 'text': 'Ondertitels zoeken.'},
];

/// The version of the server and the sources it uses, from /api/about.
class AboutKinoko extends StatefulWidget {
  const AboutKinoko({super.key});
  @override
  State<AboutKinoko> createState() => _AboutKinokoState();
}

class _AboutKinokoState extends State<AboutKinoko> {
  Json? _about;

  @override
  void initState() {
    super.initState();
    api.get('/api/about').catchError((Object _) => <String, dynamic>{}).then((r) {
      if (mounted) setState(() => _about = r);
    });
  }

  @override
  Widget build(BuildContext context) {
    final about = _about;
    if (about == null) return const KSkeleton(child: KSkeletonList(rows: 3));
    final told = listOf(about['sources']), sources = [for (final s in told.isEmpty ? _sources : told) if (s['used'] != false) s];
    final small = K.small(Device.isTv);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text([api.serverName, if (about['version'] != null) 'versie ${about['version']}'].join(' · '), style: small),
      for (final s in sources)
        Padding(
          padding: const EdgeInsets.only(top: 12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text((s['name'] ?? '').toString(), style: const TextStyle(fontWeight: FontWeight.w700)),
            Text((s['text'] ?? '').toString(), style: small),
            if ((s['url'] ?? '') != '') Text(s['url'].toString(), style: small),
          ]),
        ),
      Padding(
        padding: const EdgeInsets.only(top: 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [const Text('Archivo', style: TextStyle(fontWeight: FontWeight.w700)), Text('Lettertype van Omnibus-Type, onder de SIL Open Font License 1.1.', style: small)]),
      ),
    ]);
  }
}
