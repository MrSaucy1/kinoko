import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/theme.dart';
import '../widgets/common.dart';
import '../widgets/page_head.dart';
import 'browse.dart';

Future<String?> _askName(BuildContext context, String title, {String initial = '', required String ok}) => askDialog(context, title: title, label: 'Naam', value: initial, ok: ok);

/// Lets the user tick the lists a title should be on.
Future<void> addToListSheet(BuildContext context, Json title) => showKSheet<void>(context, title: 'Aan een lijst toevoegen', children: (_) => [_AddToList(title)]);

class _AddToList extends StatefulWidget {
  final Json title;
  const _AddToList(this.title);
  @override
  State<_AddToList> createState() => _AddToListState();
}

class _AddToListState extends State<_AddToList> {
  late Future<Json> _future = _load();
  Future<Json> _load() => api.get('/api/lists?title=${widget.title['id']}');

  Future<void> _toggle(Json l, bool on) async {
    setState(() => l['has'] = on); // shown at once; put back if the server refuses
    try {
      final path = '/api/lists/${l['id']}/items/${widget.title['id']}';
      if (on) {
        await api.put(path);
      } else {
        await api.delete(path);
      }
    } catch (e) {
      if (mounted) {
        setState(() => l['has'] = !on);
        showMessage(context, e);
      }
    }
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<Json>(
        future: _future,
        builder: (context, snap) {
          if (snap.hasError) return Text('${snap.error}', style: const TextStyle(color: K.muted));
          if (!snap.hasData) return const KSkeleton(child: KSkeletonList(rows: 3));
          final lists = listOf(snap.data!['lists']).where((l) => l['canEdit'] == true).toList();
          return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (lists.isEmpty) const Padding(padding: EdgeInsets.symmetric(vertical: 8), child: Text('Je hebt nog geen lijsten.', style: TextStyle(color: K.muted))),
            for (final (i, l) in lists.indexed)
              Semantics(
                checked: l['has'] == true,
                child: KRow(
                  l['name'].toString(),
                  sub: l['mine'] == true ? _titles(l['count']) : 'van ${l['owner']}',
                  autofocus: Device.isTv && i == 0,
                  trailing: Icon(l['has'] == true ? Icons.check_box_rounded : Icons.check_box_outline_blank_rounded, color: l['has'] == true ? K.orchid : K.line),
                  onTap: () => _toggle(l, l['has'] != true),
                ),
              ),
            const SizedBox(height: 16),
            KButton('Nieuwe lijst', icon: Icons.add_rounded, expand: true, autofocus: Device.isTv && lists.isEmpty, onTap: () async {
              final name = await _askName(context, 'Nieuwe lijst', ok: 'Lijst maken');
              if (name == null || name.trim().isEmpty) return;
              try {
                final r = await api.post('/api/lists', {'name': name});
                await api.put('/api/lists/${r['id']}/items/${widget.title['id']}');
                if (mounted) {
                  setState(() {
                    _future = _load();
                  });
                }
              } catch (e) {
                if (context.mounted) showMessage(context, e);
              }
            }),
          ]);
        },
      );
}

String _titles(Object? n) => '$n ${n == 1 ? 'titel' : 'titels'}';

/// All lists of the user: their own and the ones shared with them.
class ListsView extends StatefulWidget {
  final double left;
  const ListsView({super.key, required this.left});
  @override
  State<ListsView> createState() => _ListsViewState();
}

class _ListsViewState extends State<ListsView> {
  late Future<Json> _future = api.get('/api/lists');
  void _reload() {
    if (!mounted) return;
    setState(() {
      _future = api.get('/api/lists');
    });
  }

  @override
  Widget build(BuildContext context) {
    const chevron = Icon(Icons.chevron_right_rounded, color: K.muted);
    return Loader<Json>(
      future: _future,
      onRetry: _reload,
      builder: (context, d) {
        final lists = listOf(d['lists']);
        return ListView(padding: EdgeInsets.fromLTRB(widget.left, 8, K.pad(Device.isTv), 40), children: [
          KRow('Mijn lijst', sub: 'Alles wat je hebt bewaard', icon: Icons.bookmark_outline_rounded, trailing: chevron, onTap: () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => const MyListScreen()))),
          for (final l in lists)
            KRow(
              l['name'].toString(),
              sub: '${_titles(l['count'])}, ${l['mine'] == true ? ((l['shared'] as num) > 0 ? 'gedeeld met ${l['shared']}' : 'alleen jij') : 'van ${l['owner']}'}',
              icon: Icons.format_list_bulleted_rounded,
              trailing: chevron,
              onTap: () async {
                await Navigator.push(context, MaterialPageRoute<void>(builder: (_) => ListScreen((l['id'] as num).toInt())));
                _reload();
              },
            ),
          const SizedBox(height: 16),
          Text(lists.isEmpty ? 'Nog geen eigen lijsten. Maak er een en deel hem met anderen op deze server, of kies bij een film Meer en dan Aan een lijst toevoegen.' : 'Lijsten kun je delen met anderen op deze server.', style: const TextStyle(color: K.muted)),
          const SizedBox(height: 16),
          Align(
            alignment: Alignment.centerLeft,
            child: KButton('Nieuwe lijst', icon: Icons.add_rounded, onTap: () async {
              final name = await _askName(context, 'Nieuwe lijst', ok: 'Lijst maken');
              if (name == null || name.trim().isEmpty) return;
              try {
                await api.post('/api/lists', {'name': name});
                _reload();
              } catch (e) {
                if (context.mounted) showMessage(context, e);
              }
            }),
          ),
        ]);
      },
    );
  }
}

/// What the viewer put aside to watch.
class MyListScreen extends StatefulWidget {
  const MyListScreen({super.key});
  @override
  State<MyListScreen> createState() => _MyListScreenState();
}

class _MyListScreenState extends State<MyListScreen> {
  late Future<List<Json>> _future = _fetch();

  /// Older servers have no list of its own; there it is a row on Home.
  static Future<List<Json>> _fetch() async {
    try {
      final r = await api.get('/api/mylist');
      if (r['items'] is List) return listOf(r['items']);
    } on ApiException catch (e) {
      if (e.status != 404 && e.status != 405) rethrow;
    }
    final home = await api.get('/api/home');
    return listOf(listOf(home['rows']).where((r) => r['id'] == 'mylist').firstOrNull?['items']);
  }

  void _reload() {
    if (!mounted) return;
    setState(() {
      _future = _fetch();
    });
  }

  @override
  Widget build(BuildContext context) => KPage(
        'Mijn lijst',
        child: Loader<List<Json>>(
          future: _future,
          onRetry: _reload,
          skeleton: const GridSkeleton(),
          builder: (context, items) => TitleGrid(items, onChanged: _reload, none: const KEmpty('Nog niets bewaard', 'Kies bij een film of serie Mijn lijst. Dan vind je hem hier en op Home terug.')),
        ),
      );
}

class ListScreen extends StatefulWidget {
  final int id;
  const ListScreen(this.id, {super.key});
  @override
  State<ListScreen> createState() => _ListScreenState();
}

class _ListScreenState extends State<ListScreen> {
  late Future<Json> _future = api.get('/api/lists/${widget.id}');
  void _reload() {
    setState(() {
      _future = api.get('/api/lists/${widget.id}');
    });
  }

  Future<void> _share(Json d) async {
    try {
      final dir = listOf((await api.get('/api/users/directory'))['users']);
      final picked = {for (final s in listOf(d['shares'])) (s['id'] as num).toInt(): s['edit'] == true};
      if (!mounted) return;
      final ok = await showKDialog<bool>(
        context,
        title: '"${d['name']}" delen',
        text: dir.isEmpty ? 'Er zijn nog geen andere gebruikers op deze server.' : '',
        child: dir.isEmpty
            ? null
            : StatefulBuilder(
                builder: (ctx, set) => Column(children: [
                  for (final u in dir) ...[
                    Semantics(
                      checked: picked.containsKey(u['id']),
                      child: KRow(
                        u['name'].toString(),
                        divider: false,
                        trailing: Icon(picked.containsKey(u['id']) ? Icons.check_box_rounded : Icons.check_box_outline_blank_rounded, color: picked.containsKey(u['id']) ? K.orchid : K.line),
                        onTap: () => set(() => picked.containsKey(u['id']) ? picked.remove(u['id']) : picked[(u['id'] as num).toInt()] = false),
                      ),
                    ),
                    if (picked.containsKey(u['id'])) Padding(padding: const EdgeInsets.only(left: 16), child: KSwitchRow('Mag bewerken', value: picked[u['id']] == true, onChanged: (v) => set(() => picked[(u['id'] as num).toInt()] = v))),
                  ],
                ]),
              ),
        actions: (ctx) => dir.isEmpty
            ? [KButton('Sluiten', autofocus: Device.isTv, onTap: () => Navigator.pop(ctx))]
            : [KButton('Annuleren', onTap: () => Navigator.pop(ctx)), KButton('Lijst delen', primary: true, onTap: () => Navigator.pop(ctx, true))],
      );
      if (ok != true) return;
      await api.put('/api/lists/${widget.id}/shares', {
        'users': [for (final e in picked.entries) {'id': e.key, 'edit': e.value}]
      });
      _reload();
    } catch (e) {
      if (mounted) showMessage(context, e);
    }
  }

  Future<void> _rename(Json d) async {
    final name = await _askName(context, 'Lijst hernoemen', initial: d['name'].toString(), ok: 'Hernoemen');
    if (name == null || name.trim().isEmpty) return;
    try {
      await api.put('/api/lists/${widget.id}', {'name': name});
      _reload();
    } catch (e) {
      if (mounted) showMessage(context, e);
    }
  }

  Future<void> _leave(Json d, bool mine) async {
    final ok = await confirmDialog(context, title: mine ? 'Lijst verwijderen?' : 'Lijst verlaten?', text: mine ? '"${d['name']}" verdwijnt voor iedereen.' : 'De lijst verdwijnt uit jouw overzicht.', ok: mine ? 'Verwijderen' : 'Verlaten');
    if (!ok) return;
    try {
      await api.delete('/api/lists/${widget.id}');
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (mounted) showMessage(context, e);
    }
  }

  void _more(Json d, bool mine) => showKSheet<void>(context, title: d['name'].toString(), children: (ctx) {
        Widget item(IconData icon, String text, VoidCallback onTap, {bool danger = false, bool first = false}) => KRow(text, icon: icon, danger: danger, autofocus: Device.isTv && first, onTap: () {
              Navigator.pop(ctx);
              onTap();
            });
        return [
          if (mine) ...[item(Icons.group_add_outlined, 'Delen', () => _share(d), first: true), item(Icons.edit_outlined, 'Hernoemen', () => _rename(d))],
          item(mine ? Icons.delete_outline_rounded : Icons.logout_rounded, mine ? 'Verwijderen' : 'Verlaten', () => _leave(d, mine), danger: true, first: !mine),
        ];
      });

  @override
  Widget build(BuildContext context) => FutureBuilder<Json>(
        future: _future,
        builder: (context, snap) {
          // Loading and errors get a page too, with a way back.
          if (!snap.hasData || snap.hasError) return KPage('', child: Loader<Json>(future: _future, onRetry: _reload, skeleton: const GridSkeleton(), builder: (_, __) => const SizedBox.shrink()));
          final d = snap.data!, mine = d['mine'] == true, canEdit = d['canEdit'] == true, tv = Device.isTv;
          return KPage(
            d['name'].toString(),
            actions: [RoundIcon(Icons.more_horiz_rounded, tooltip: 'Meer', onTap: () => _more(d, mine))],
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Padding(
                padding: EdgeInsets.fromLTRB(K.pad(tv), 0, 16, 8),
                child: Text('${_titles(d['count'])}, ${mine ? 'jouw lijst' : 'van ${d['owner']}${canEdit ? ', je mag bewerken' : ', alleen bekijken'}'}.${canEdit ? ' Houd ${tv ? 'OK ingedrukt op een titel' : 'een titel ingedrukt'} om hem weg te halen.' : ''}', style: K.small(tv)),
              ),
              Expanded(
                child: TitleGrid(
                  listOf(d['items']),
                  none: const KEmpty('Deze lijst is nog leeg', 'Kies bij een film of serie Meer en dan Aan een lijst toevoegen.'),
                  onLongPress: !canEdit
                      ? null
                      : (t) async {
                          try {
                            await api.delete('/api/lists/${widget.id}/items/${t['id']}');
                            if (!context.mounted) return;
                            _reload();
                            showMessage(context, '${t['title']} is van de lijst gehaald', onUndo: () => api.put('/api/lists/${widget.id}/items/${t['id']}').then((_) {
                                  if (mounted) _reload();
                                }, onError: (Object e) {
                                  if (context.mounted) showMessage(context, e);
                                }));
                          } catch (e) {
                            if (context.mounted) showMessage(context, e);
                          }
                        },
                ),
              ),
            ]),
          );
        },
      );
}

/// Ask for a film or series that is not in the library yet.
class RequestsScreen extends StatefulWidget {
  /// What was looked for in the library, and not found.
  final String query;
  const RequestsScreen({super.key, this.query = ''});
  @override
  State<RequestsScreen> createState() => _RequestsScreenState();
}

class _RequestsScreenState extends State<RequestsScreen> {
  static const _status = {'pending': 'In behandeling', 'approved': 'Goedgekeurd, komt eraan', 'declined': 'Afgewezen', 'available': 'Staat in de bibliotheek'};
  late final _q = TextEditingController(text: widget.query);
  String _kind = 'movie';
  List<Json> _results = [];
  List<Json> _mine = [];
  String? _error;
  bool _searching = false;
  int _seq = 0;

  @override
  void initState() {
    super.initState();
    _loadMine();
    if (widget.query.isNotEmpty) _search();
  }

  Future<void> _loadMine() async {
    try {
      final d = await api.get('/api/requests');
      if (mounted) setState(() => _mine = listOf(d['requests']));
    } catch (_) {
      // The list is a convenience; searching still works.
    }
  }

  Future<void> _search() async {
    final term = _q.text.trim();
    if (term.length < 2) return setState(() => _results = []);
    final seq = ++_seq;
    setState(() {
      _searching = true;
      _error = null;
    });
    try {
      final d = await api.get('/api/requests/search?kind=$_kind&q=${Uri.encodeQueryComponent(term)}');
      if (mounted && seq == _seq) setState(() => _results = listOf(d['results']));
    } catch (e) {
      if (mounted && seq == _seq) setState(() => _error = e.toString());
    }
    if (mounted && seq == _seq) setState(() => _searching = false);
  }

  Future<void> _ask(Json r) async {
    setState(() => r['requested'] = true); // shown at once; undone if the server refuses
    try {
      await api.post('/api/requests', {'kind': r['kind'], 'title': r['title'], 'year': r['year'], 'imdbId': r['imdbId'], 'tmdbId': r['tmdbId'], 'poster': r['poster'], 'overview': r['overview']});
      if (mounted) showMessage(context, 'Aangevraagd');
      _loadMine();
    } catch (e) {
      if (mounted) {
        setState(() => r['requested'] = false);
        showMessage(context, e);
      }
    }
  }

  @override
  void dispose() {
    _q.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tv = Device.isTv, narrow = MediaQuery.sizeOf(context).width / MediaQuery.textScalerOf(context).scale(1) < 360;
    void kind(String k) {
      setState(() => _kind = k);
      _search();
    }

    return KPage(
      'Iets aanvragen',
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 720),
          child: ListView(padding: EdgeInsets.fromLTRB(K.pad(tv), 4, K.pad(tv), 40), children: [
            const Text('Mis je een film of serie? Vraag hem aan; de beheerder beslist.', style: TextStyle(color: K.muted)),
            const SizedBox(height: 16),
            KField('Titel', controller: _q, action: TextInputAction.search, onSubmitted: (_) => _search(), suffix: IconButton(tooltip: 'Zoeken', icon: const Icon(Icons.search_rounded), onPressed: _search)),
            const SizedBox(height: 4),
            Wrap(spacing: 8, children: [Pill('Films', selected: _kind == 'movie', autofocus: tv, onTap: () => kind('movie')), Pill('Series', selected: _kind == 'show', onTap: () => kind('show'))]),
            const SizedBox(height: 8),
            if (_searching) const KSkeleton(child: KSkeletonList(rows: 3)),
            if (_error != null) Text(_error!, style: const TextStyle(color: K.bad)),
            if (!_searching)
              for (final r in _results) _result(r, narrow),
            const KGroup('Jouw verzoeken'),
            if (_mine.isEmpty) const Text('Je hebt nog niets aangevraagd.', style: TextStyle(color: K.muted)),
            for (final r in _mine)
              KRow(
                '${r['title']}${r['year'] != null ? ' (${r['year']})' : ''}',
                sub: '${_status[r['status']] ?? r['status']}${(r['note'] ?? '').toString().isEmpty ? '' : ': "${r['note']}"'}',
                trailing: r['status'] != 'pending'
                    ? null
                    : KButton('Intrekken', quiet: true, onTap: () async {
                        try {
                          await api.delete('/api/requests/${r['id']}');
                          _loadMine();
                        } catch (e) {
                          if (context.mounted) showMessage(context, e);
                        }
                      }),
              ),
          ]),
        ),
      ),
    );
  }

  Widget _result(Json r, bool narrow) {
    final Widget what = r['available'] == true ? const Badge2('In de bibliotheek') : r['requested'] == true ? const Badge2('Aangevraagd', best: true) : KButton('Aanvragen', onTap: () => _ask(r));
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 8),
      decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: K.surface3))),
      child: Row(children: [
        SizedBox(width: 48, height: 72, child: ClipRRect(borderRadius: BorderRadius.circular(K.rImage), child: NetImage(r['poster']))),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(r['title'].toString(), maxLines: 2, overflow: TextOverflow.ellipsis, style: K.label),
            if (r['year'] != null) Text('${r['year']}', style: K.small(Device.isTv)),
            if (narrow) Padding(padding: const EdgeInsets.only(top: 8), child: what),
          ]),
        ),
        if (!narrow) ...[const SizedBox(width: 12), what],
      ]),
    );
  }
}

/// Kinoko Wrapped: the user's year in numbers.
class WrappedScreen extends StatefulWidget {
  const WrappedScreen({super.key});
  @override
  State<WrappedScreen> createState() => _WrappedScreenState();
}

class _WrappedScreenState extends State<WrappedScreen> {
  int? _year;
  late Future<Json> _future = _load();
  Future<Json> _load() => api.get('/api/wrapped${_year == null ? '' : '?year=$_year'}');
  void _reload() {
    setState(() {
      _future = _load();
    });
  }

  static String _time(num sec) => sec >= 3600 ? '${(sec / 3600).toStringAsFixed(1).replaceAll('.', ',')} uur' : '${(sec / 60).round()} min';

  /// One part of the year: a line above it, no box around it.
  Widget _part(String label, List<Widget> children) => Padding(
        padding: const EdgeInsets.only(bottom: 32),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Semantics(header: true, child: Text(label, style: K.heading)), const SizedBox(height: 8), ...children]),
      );

  Widget _num(String text, {double size = 46}) => FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerLeft, child: Text(text, maxLines: 1, style: K.film.copyWith(fontSize: size)));

  static const _months = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];

  @override
  Widget build(BuildContext context) {
    final pad = K.pad(Device.isTv);
    return KPage(
      'Jouw jaar',
      child: Loader<Json>(
        future: _future,
        onRetry: _reload,
        builder: (context, w) {
          final years = {(w['year'] as num).toInt(), for (final y in listOf2(w['years'])) (y as num).toInt()}.toList()..sort((a, b) => b - a);
          final months = [for (final m in listOf2(w['months'])) (m as num).toDouble()];
          final maxMonth = months.fold<double>(1, (a, b) => b > a ? b : a);
          final music = w['music'] is Map && (w['music'] as Json)['empty'] != true ? w['music'] as Json : null;
          final share = w['sharePath'] == null ? null : '${api.serverUrl}${w['sharePath']}';
          return Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 680),
              child: ListView(padding: EdgeInsets.fromLTRB(pad, 4, pad, 40), children: [
                const Text('Alleen jij ziet dit, tot je het zelf deelt.', style: TextStyle(color: K.muted)),
                if (years.length > 1)
                  Wrap(spacing: 8, children: [
                    for (final y in years)
                      Pill('$y', selected: y == w['year'], autofocus: Device.isTv && y == w['year'], onTap: () {
                        _year = y;
                        _reload();
                      }),
                  ]),
                const SizedBox(height: 16),
                if (w['empty'] == true)
                  KEmpty('Nog niets gekeken in ${w['year']}', 'Zodra je kijkt, bouwt je jaaroverzicht zich vanzelf op.', padding: const EdgeInsets.only(top: 16))
                else ...[
                  _part('${w['name']} in ${w['year']}', [
                    _num(_time(numOf(w['seconds']))),
                    Text('gekeken op ${w['days']} ${w['days'] == 1 ? 'dag' : 'dagen'}: ${w['movies']} ${w['movies'] == 1 ? 'film' : 'films'} en ${w['shows']} ${w['shows'] == 1 ? 'serie' : 'series'}', style: const TextStyle(color: K.muted)),
                    const SizedBox(height: 12),
                    const SizedBox(height: 8),
                    // The best month is purple; each month says how long, also to a screen reader.
                    Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
                      for (final (i, m) in months.indexed)
                        Expanded(
                          child: Semantics(
                            label: '${_months[i % 12]}: ${_time(m)}',
                            excludeSemantics: true,
                            child: Column(children: [
                              Container(margin: const EdgeInsets.symmetric(horizontal: 2), height: 4 + m / maxMonth * 56, decoration: BoxDecoration(color: m == maxMonth ? K.orchid : K.surface3, borderRadius: BorderRadius.circular(2))),
                              const SizedBox(height: 4),
                              FittedBox(fit: BoxFit.scaleDown, child: Text(_months[i % 12], style: const TextStyle(fontSize: 12, color: K.muted))),
                            ]),
                          ),
                        ),
                    ]),
                  ]),
                  if (listOf(w['topTitles']).isNotEmpty)
                    _part('Meest gekeken', [
                      for (final (i, t) in listOf(w['topTitles']).indexed)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 5),
                          child: Row(children: [
                            SizedBox(width: 22, child: Text('${i + 1}', style: const TextStyle(color: K.muted, fontWeight: FontWeight.w700))),
                            SizedBox(width: 36, height: 54, child: ClipRRect(borderRadius: BorderRadius.circular(6), child: NetImage(t['poster'], fallbackText: t['title'].toString().characters.first))),
                            const SizedBox(width: 12),
                            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(t['title'].toString(), maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)), Text(_time(numOf(t['seconds'])), style: const TextStyle(color: K.muted, fontSize: 13))])),
                          ]),
                        ),
                    ]),
                  if (listOf(w['topGenres']).isNotEmpty)
                    _part('Jouw genres', [
                      for (final g in listOf(w['topGenres']))
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 5),
                          child: Row(children: [
                            SizedBox(width: 110, child: Text(g['name'].toString(), maxLines: 1, overflow: TextOverflow.ellipsis)),
                            Expanded(child: ClipRRect(borderRadius: BorderRadius.circular(6), child: KProgress(numOf(g['share']) / 100, height: 8))),
                            SizedBox(width: 44, child: Text('${g['share']}%', textAlign: TextAlign.right, style: const TextStyle(color: K.muted, fontSize: 13))),
                          ]),
                        ),
                    ]),
                  if (w['longestSession'] != null) _part('Langste kijksessie', [_num(_time(numOf((w['longestSession'] as Json)['seconds']))), Text('${(w['longestSession'] as Json)['title']}, ${(w['longestSession'] as Json)['day']}', style: const TextStyle(color: K.muted))]),
                  if (w['favoriteDay'] != null) _part('Favoriete kijkdag', [_num((w['favoriteDay'] as Json)['name'].toString(), size: 36), Text('${_time(numOf((w['favoriteDay'] as Json)['seconds']))} in totaal', style: const TextStyle(color: K.muted))]),
                  if (music != null) ...[
                    _part('Muziek', [_num('${(numOf(music['seconds']) / 60).round()} min'), Text('geluisterd naar ${music['tracks']} nummers van ${music['artists']} artiesten', style: const TextStyle(color: K.muted))]),
                    if (listOf(music['topArtists']).isNotEmpty) _part('Meest geluisterde artiesten', [for (final (i, a) in listOf(music['topArtists']).indexed) Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text('${i + 1}.  ${a['name']}, ${(numOf(a['seconds']) / 60).round()} min'))]),
                    if (listOf(music['topTracks']).isNotEmpty) _part('Meest gedraaide nummers', [for (final (i, t) in listOf(music['topTracks']).indexed) Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text('${i + 1}.  ${t['title']} van ${t['artist']}, ${t['plays']} keer'))]),
                  ],
                  if (share == null)
                    KButton('Deellink maken', icon: Icons.link_rounded, primary: true, expand: true, onTap: () async {
                      try {
                        await api.post('/api/wrapped/share', {'year': w['year']});
                        _reload();
                      } catch (e) {
                        if (context.mounted) showMessage(context, e);
                      }
                    })
                  else ...[
                    const Text('Iedereen met deze link kan je overzicht zien, ook zonder account.', style: TextStyle(color: K.muted)),
                    const SizedBox(height: 8),
                    SelectableText(share, style: const TextStyle(color: K.orchid)),
                    const SizedBox(height: 10),
                    Wrap(spacing: 8, runSpacing: 8, children: [
                      KButton('Kopiëren', icon: Icons.copy_rounded, onTap: () {
                        Clipboard.setData(ClipboardData(text: share));
                        showMessage(context, 'Link gekopieerd');
                      }),
                      KButton('Stoppen met delen', onTap: () async {
                        try {
                          await api.delete('/api/wrapped/share?year=${w['year']}');
                          _reload();
                        } catch (e) {
                          if (context.mounted) showMessage(context, e);
                        }
                      }),
                    ]),
                  ],
                ],
              ]),
            ),
          );
        },
      ),
    );
  }
}

List<Object?> listOf2(Object? v) => v is List ? v : const [];
