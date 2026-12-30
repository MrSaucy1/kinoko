import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/theme.dart';
import '../widgets/common.dart';
import '../widgets/page_head.dart';
import '../widgets/tv.dart';
import 'browse.dart';
import 'social.dart';

/// Everything there is: films, series and the lists somebody made.
class LibraryScreen extends StatefulWidget {
  const LibraryScreen({super.key});
  @override
  State<LibraryScreen> createState() => _LibraryScreenState();
}

class _LibraryScreenState extends State<LibraryScreen> {
  int _index = 0;
  final _seen = <int>{0};

  @override
  Widget build(BuildContext context) {
    final tv = Device.isTv, left = tv ? tvLeft : 16.0;
    return SafeArea(
      bottom: false,
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const PageHead('Bladeren'),
        KTabs(const ['Films', 'Series', 'Lijsten'], index: _index, padding: EdgeInsets.symmetric(horizontal: left), onChanged: (i) => setState(() => _seen.add(_index = i))),
        Expanded(
          child: IndexedStack(index: _index, sizing: StackFit.expand, children: [
            for (var i = 0; i < 3; i++)
              ExcludeFocus(
                excluding: i != _index,
                child: !_seen.contains(i)
                    ? const SizedBox.shrink()
                    : i == 2
                        ? ListsView(left: left)
                        : _Titles(i == 0 ? 'movie' : 'show', left: left),
              ),
          ]),
        ),
      ]),
    );
  }
}

/// All films or all series, with what to sort and choose by.
class _Titles extends StatefulWidget {
  final String kind;
  final double left;
  const _Titles(this.kind, {required this.left});
  @override
  State<_Titles> createState() => _TitlesState();
}

class _TitlesState extends State<_Titles> {
  static const _sorts = {'title': 'Titel', 'recent': 'Laatst toegevoegd', 'rating': 'Hoogste cijfer', 'year': 'Nieuwste jaar'};
  static const _qualities = {'4k': '4K', '1080p': '1080p', '720p': '720p', 'sd': 'SD'};

  Json _filters = const {};
  String _sort = 'title';
  String? _genre, _quality;
  int? _decade;
  bool _unseen = false;
  late Future<Json> _future = _load();

  bool get _any => _genre != null || _quality != null || _decade != null || _unseen;
  String get _path => '/api/browse?kind=${widget.kind}&sort=$_sort&limit=${PagedTitles.size}'
      '${_genre == null ? '' : '&genre=${Uri.encodeQueryComponent(_genre!)}'}${_decade == null ? '' : '&yearFrom=$_decade&yearTo=${_decade! + 9}'}'
      '${_quality == null ? '' : '&resolution=$_quality'}${_unseen ? '&unwatched=1' : ''}';
  Future<Json> _load() => api.get(_path);

  @override
  void initState() {
    super.initState();
    api.get('/api/browse/filters?kind=${widget.kind}').then((f) {
      if (mounted) setState(() => _filters = f);
    }, onError: (_) {}); // an older server: only sorting then
  }

  void _set(VoidCallback change) => setState(() {
        change();
        _future = _load();
      });

  /// Asks for one of [options]; null is "everything".
  Future<void> _pick(String title, Map<String?, String> options, String? now, ValueChanged<String?> done) => showKSheet<void>(context, title: title, children: (ctx) => [
        for (final o in options.entries)
          KRow(o.value, autofocus: Device.isTv && o.key == now, trailing: o.key == now ? const Icon(Icons.check_rounded, color: K.orchid) : null, onTap: () {
            Navigator.pop(ctx);
            if (o.key != now) done(o.key);
          }),
      ]);

  @override
  Widget build(BuildContext context) {
    final genres = [for (final g in listOf(_filters['genres'])) g['name'].toString()];
    final decades = {for (final y in _filters['years'] is List ? _filters['years'] as List : const []) if (y is num) y ~/ 10 * 10}.toList()..sort((a, b) => b - a);
    final qualities = strings(_filters['resolutions']).where(_qualities.containsKey).toList();
    final chips = [
      Pill(_sorts[_sort]!, icon: Icons.swap_vert_rounded, onTap: () => _pick('Sorteren', _sorts, _sort, (v) => _set(() => _sort = v!))),
      if (genres.length > 1) Pill(_genre ?? 'Genre', selected: _genre != null, onTap: () => _pick('Genre', {null: 'Alle genres', for (final g in genres) g: g}, _genre, (v) => _set(() => _genre = v))),
      if (decades.length > 1) Pill(_decade == null ? 'Jaar' : 'Jaren ${_decade! % 100 == 0 ? _decade : '${_decade! % 100}'}', selected: _decade != null, onTap: () => _pick('Jaar', {null: 'Alle jaren', for (final d in decades) '$d': '$d tot en met ${d + 9}'}, _decade?.toString(), (v) => _set(() => _decade = v == null ? null : int.parse(v)))),
      if (_filters.isNotEmpty) Pill('Ongezien', selected: _unseen, onTap: () => _set(() => _unseen = !_unseen)),
      if (qualities.length > 1) Pill(_quality == null ? 'Kwaliteit' : _qualities[_quality]!, selected: _quality != null, onTap: () => _pick('Kwaliteit', {null: 'Alle kwaliteiten', for (final q in qualities) q: _qualities[q]!}, _quality, (v) => _set(() => _quality = v))),
      if (_any) Pill('Wissen', icon: Icons.close_rounded, onTap: () => _set(() {
            _genre = _quality = _decade = null;
            _unseen = false;
          })),
    ];
    final films = widget.kind == 'movie';
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: EdgeInsets.fromLTRB(widget.left, 8, 16, 0),
        child: Row(children: [for (final c in chips) Padding(padding: const EdgeInsets.only(right: 8), child: c)]),
      ),
      Expanded(
        child: Loader<Json>(
          future: _future,
          onRetry: () => _set(() {}),
          skeleton: GridSkeleton(left: widget.left),
          builder: (context, d) {
            final total = (d['total'] as num?)?.toInt() ?? listOf(d['items']).length;
            return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              if (total > 0) Padding(padding: EdgeInsets.fromLTRB(widget.left, 4, 16, 4), child: Text('$total ${films ? (total == 1 ? 'film' : 'films') : (total == 1 ? 'serie' : 'series')}', style: K.small(Device.isTv))),
              Expanded(
                child: PagedTitles(
                  _path,
                  d,
                  autofocus: false,
                  left: widget.left,
                  none: KEmpty(
                    _any ? 'Niets met deze keuzes' : 'Er staan nog geen ${films ? 'films' : 'series'} op ${api.serverName}',
                    _any ? 'Kies minder filters.' : 'De beheerder voegt ze toe in het beheer van de server.',
                    padding: EdgeInsets.fromLTRB(widget.left, 24, 16, 24),
                  ),
                ),
              ),
            ]);
          },
        ),
      ),
    ]);
  }
}
