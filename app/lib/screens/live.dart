import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/theme.dart';
import '../widgets/common.dart';
import '../widgets/page_head.dart';
import '../widgets/tv.dart';
import 'player.dart';

class LiveScreen extends StatefulWidget {
  const LiveScreen({super.key});
  @override
  State<LiveScreen> createState() => _LiveScreenState();
}

class _LiveScreenState extends State<LiveScreen> {
  Json? _base;
  List<Json> _channels = [];
  String _key = '';
  // Country → category → channels; null shows the list of countries.
  Json? _country;
  String? _error;
  String? _failed; // this category did not load
  String _query = '';
  bool _loading = true;
  Timer? _debounce;

  @override
  void initState() {
    super.initState();
    _init();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    super.dispose();
  }

  Future<void> _init() async {
    try {
      final d = await api.get('/api/iptv');
      if (!mounted) return;
      setState(() {
        _base = d;
        _loading = false;
        _error = null;
      });
      final groups = _groups;
      if ((d['favorites'] as num? ?? 0) > 0) {
        if (groups.length == 1) _country = groups.first;
        _open('fav', 'fav=1');
      } else if (groups.isNotEmpty) {
        _pickCountry(groups.first);
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _error = e.toString();
          _loading = false;
        });
      }
    }
  }

  /// Channel groups per country. Older servers only send flat categories.
  List<Json> get _groups {
    final g = listOf(_base?['groups']);
    if (g.isNotEmpty) return g;
    final cats = listOf(_base?['categories']);
    if (cats.isEmpty) return const [];
    return [
      {
        'code': '',
        'name': 'Categorieën',
        'categories': [
          for (final c in cats) {...c, 'label': c['name']},
        ],
      }
    ];
  }

  void _openCategory(Json c) => _open('c:${c['name']}', 'category=${Uri.encodeQueryComponent(c['name'].toString())}');

  void _pickCountry(Json g) {
    setState(() => _country = g);
    final cats = listOf(g['categories']);
    if (cats.isNotEmpty) _openCategory(cats.first);
  }

  Future<void> _open(String key, String query) async {
    setState(() {
      _key = key;
      _query = query;
      _loading = true;
      _failed = null;
    });
    try {
      final d = await api.get('/api/iptv?$query');
      if (mounted && _key == key) {
        setState(() {
          _channels = listOf(d['channels']);
          _loading = false;
        });
      }
    } catch (e) {
      if (mounted && _key == key) {
        setState(() {
          _failed = e.toString();
          _loading = false;
        });
      }
    }
  }

  Future<void> _toggleFav(Json c) async {
    try {
      final r = c['favorite'] == true ? await api.delete('/api/iptv/fav/${c['id']}') : await api.put('/api/iptv/fav/${c['id']}');
      if (mounted) setState(() => c['favorite'] = r['favorite']);
    } catch (e) {
      if (mounted) showMessage(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final tv = Device.isTv, left = tv ? tvLeft : 16.0, pad = EdgeInsets.fromLTRB(left, 24, 16, 24);
    Widget page(Widget child) => SafeArea(bottom: false, child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [const PageHead('Live tv'), Expanded(child: child)]));
    if (_error != null) return page(KEmpty('Live tv laadt niet', _error!, padding: pad, actions: [KButton('Opnieuw', icon: Icons.refresh_rounded, autofocus: tv, onTap: _init)]));
    if (_base == null) return page(const KSkeleton(child: KSkeletonList()));
    if (_base!['enabled'] != true) return page(KEmpty('Live tv staat nog uit', 'De beheerder kan een IPTV-abonnement of M3U-playlist toevoegen in het beheer van ${api.serverName}.', padding: pad));
    final groups = _groups, country = _country;
    final picks = <(String, IconData?, bool, VoidCallback)>[
      ('Favorieten', Icons.star_outline_rounded, _key == 'fav', () => _open('fav', 'fav=1')),
      if (country == null)
        for (final g in groups) ('${g['name']}', Icons.chevron_right_rounded, false, () => _pickCountry(g))
      else ...[
        if (groups.length > 1) ('${country['name']}', Icons.arrow_back_rounded, false, () => setState(() => _country = null)),
        for (final c in listOf(country['categories'])) ('${c['label'] ?? c['name']}', null, _key == 'c:${c['name']}', () => _openCategory(c)),
      ],
    ];
    final favourites = _key == 'fav';
    final list = _loading
        ? const KSkeleton(child: KSkeletonList())
        : _failed != null
            ? KEmpty('Deze zenders laden niet', _failed!, padding: tv ? const EdgeInsets.all(8) : pad, actions: [KButton('Opnieuw', icon: Icons.refresh_rounded, onTap: () => _open(_key, _query))])
            : _channels.isEmpty
                ? KEmpty(favourites ? 'Nog geen favorieten' : 'Geen zenders gevonden', !favourites ? 'Probeer een andere naam of categorie.' : tv ? 'Houd OK ingedrukt op een zender om hem hier te zetten.' : 'Houd een zender ingedrukt, of tik op de ster, om hem hier te zetten.', padding: tv ? const EdgeInsets.all(8) : pad)
                : GridView.builder(
                    padding: tv ? const EdgeInsets.fromLTRB(8, 8, tvEdge, 40) : const EdgeInsets.fromLTRB(16, 0, 8, 24),
                    gridDelegate: SliverGridDelegateWithMaxCrossAxisExtent(maxCrossAxisExtent: tv ? 320 : 420, mainAxisExtent: math.max(64, MediaQuery.textScalerOf(context).scale(15) * 1.4 * 2 + 16), crossAxisSpacing: 16),
                    itemCount: _channels.length,
                    itemBuilder: (context, i) => _channel(_channels[i]),
                  );
    final search = TextField(
      decoration: const InputDecoration(hintText: 'Zender zoeken', prefixIcon: Icon(Icons.search_rounded)),
      onChanged: (v) {
        _debounce?.cancel();
        _debounce = Timer(const Duration(milliseconds: 400), () {
          if (v.trim().length >= 2) _open('q:$v', 'q=${Uri.encodeQueryComponent(v.trim())}');
        });
      },
    );
    if (tv) {
      return page(Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        SizedBox(
          width: 312,
          child: ListView(padding: const EdgeInsets.fromLTRB(tvLeft, 4, 16, 40), children: [
            Padding(padding: const EdgeInsets.only(bottom: 8), child: search),
            for (final (label, icon, chosen, onTap) in picks) KRow(label, icon: icon, selected: chosen, divider: false, onTap: onTap),
          ]),
        ),
        Expanded(child: list),
      ]));
    }
    return page(Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 4), child: search),
      SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
        child: Row(children: [for (final (label, icon, chosen, onTap) in picks) Padding(padding: const EdgeInsets.only(right: 8), child: Pill(label, icon: icon, selected: chosen, onTap: onTap))]),
      ),
      Expanded(child: list),
    ]));
  }

  Widget _channel(Json c) {
    final name = c['name'].toString(), favourite = c['favorite'] == true;
    final letter = Center(child: Text(name.isEmpty ? '?' : name.characters.first, textScaler: TextScaler.noScaling, style: const TextStyle(fontSize: 18, color: K.orchid, fontWeight: FontWeight.w700)));
    return Row(children: [
      Expanded(
        child: Semantics(
          button: true,
          child: Tappable(
            radius: K.rControl,
            onTap: () => openPlayer(context, PlayRequest(channel: c)),
            onLongPress: () => _toggleFav(c),
            child: Row(children: [
              Container(
                width: 48,
                height: 48,
                padding: const EdgeInsets.all(4),
                decoration: BoxDecoration(color: K.surface2, borderRadius: BorderRadius.circular(K.rControl)),
                child: ExcludeSemantics(child: c['logo'] == null ? letter : Image.network(c['logo'].toString(), fit: BoxFit.contain, cacheWidth: 132, errorBuilder: (_, __, ___) => letter)),
              ),
              const SizedBox(width: 12),
              Expanded(child: Text(name, maxLines: 2, overflow: TextOverflow.ellipsis, style: K.label)),
              if (Device.isTv && favourite) const Padding(padding: EdgeInsets.only(right: 8), child: Icon(Icons.star_rounded, color: K.orchid, size: 20, semanticLabel: 'Favoriet')),
            ]),
          ),
        ),
      ),
      if (!Device.isTv) RoundIcon(favourite ? Icons.star_rounded : Icons.star_outline_rounded, iconSize: 22, active: favourite, tooltip: favourite ? 'Uit favorieten halen' : 'Bij favorieten zetten', onTap: () => _toggleFav(c)),
    ]);
  }
}
