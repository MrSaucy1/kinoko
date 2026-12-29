import 'dart:async';

import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/theme.dart';
import '../widgets/cards.dart';
import '../widgets/common.dart';
import 'detail.dart';

/// A grid of titles: a genre, a collection or My List.
class BrowseScreen extends StatefulWidget {
  final String title;
  final String path;
  const BrowseScreen({super.key, required this.title, required this.path});

  factory BrowseScreen.genre(String genre, {String? kind}) =>
      BrowseScreen(title: genre, path: '/api/browse?genre=${Uri.encodeQueryComponent(genre)}&sort=rating&limit=${PagedTitles.size}${kind != null ? '&kind=$kind' : ''}');
  factory BrowseScreen.collection(int id, String name) => BrowseScreen(title: name, path: '/api/collections/$id');

  @override
  State<BrowseScreen> createState() => _BrowseScreenState();
}

class _BrowseScreenState extends State<BrowseScreen> {
  late Future<Json> _future = _load();
  Future<Json> _load() => api.get(widget.path);

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(widget.title, style: const TextStyle(fontWeight: FontWeight.w800)), leading: Device.isTv ? const SizedBox.shrink() : null),
      body: Loader<Json>(
        future: _future,
        onRetry: () => setState(() {
          _future = _load();
        }),
        builder: (context, d) => PagedTitles(widget.path, d),
      ),
    );
  }
}

/// A grid that fetches the next part when the end comes near. Servers that
/// don't know about parts send the first one again: then this says how many
/// titles are not shown, instead of pretending that is all.
class PagedTitles extends StatefulWidget {
  final String path;
  final Json first;
  final bool search;
  const PagedTitles(this.path, this.first, {super.key, this.search = false});

  /// How many at a time. Older servers ignore it and send up to 500.
  static const size = 100;

  @override
  State<PagedTitles> createState() => _PagedTitlesState();
}

class _PagedTitlesState extends State<PagedTitles> {
  late List<Json> _items = listOf(widget.first['items']);
  late int _total = (widget.first['total'] as num?)?.toInt() ?? _items.length;
  bool _busy = false, _done = false;

  @override
  void didUpdateWidget(PagedTitles old) {
    super.didUpdateWidget(old);
    if (old.first == widget.first) return;
    _items = listOf(widget.first['items']);
    _total = (widget.first['total'] as num?)?.toInt() ?? _items.length;
    _done = false;
  }

  Future<void> _more() async {
    if (_busy || _done || _items.length >= _total) return;
    _busy = true;
    final before = _items;
    try {
      final next = listOf((await api.get('${widget.path}${widget.path.contains('?') ? '&' : '?'}offset=${before.length}'))['items']);
      if (!mounted || _items != before) return;
      final known = {for (final t in before) t['id']};
      final fresh = [for (final t in next) if (!known.contains(t['id'])) t];
      setState(() {
        _items = [...before, ...fresh];
        _done = fresh.isEmpty;
      });
    } catch (_) {
      // Scrolling on tries again.
    } finally {
      _busy = false;
    }
  }

  @override
  Widget build(BuildContext context) => Column(children: [
        if (_done && _items.length < _total)
          Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 4), child: Text('${_items.length} van de $_total titels. ${widget.search ? 'Typ meer om de rest te vinden.' : 'Zoek op naam om de rest te vinden.'}', style: const TextStyle(color: K.muted, fontSize: 13))),
        Expanded(
          child: NotificationListener<ScrollNotification>(
            onNotification: (n) {
              if (n.metrics.extentAfter < 1200) _more();
              return false;
            },
            child: TitleGrid(_items, autofocus: !widget.search, onChanged: () {}),
          ),
        ),
      ]);
}

class TitleGrid extends StatelessWidget {
  final List<Json> items;
  final VoidCallback onChanged;
  final bool autofocus;
  const TitleGrid(this.items, {super.key, required this.onChanged, this.autofocus = true});

  @override
  Widget build(BuildContext context) {
    if (items.isEmpty) return const Center(child: Text('Niets gevonden', style: TextStyle(color: K.muted)));
    final pad = Device.isTv ? 48.0 : 16.0;
    return GridView.builder(
      padding: EdgeInsets.fromLTRB(pad, 12, pad, 40),
      gridDelegate: SliverGridDelegateWithMaxCrossAxisExtent(maxCrossAxisExtent: Device.isTv ? 190 : 140, childAspectRatio: 2 / 3, crossAxisSpacing: 12, mainAxisSpacing: 14),
      itemCount: items.length,
      itemBuilder: (context, i) => PosterCard(items[i], width: double.infinity, autofocus: Device.isTv && i == 0 && autofocus, onTap: () => openDetail(context, (items[i]['id'] as num).toInt()).then((_) => onChanged())),
    );
  }
}

class SearchScreen extends StatefulWidget {
  const SearchScreen({super.key});
  @override
  State<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends State<SearchScreen> {
  final _q = TextEditingController();
  Timer? _debounce;
  Future<Json>? _future;
  String _path = '';

  @override
  void dispose() {
    _debounce?.cancel();
    _q.dispose();
    super.dispose();
  }

  void _changed(String v) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), _search);
  }

  void _search() {
    final q = _q.text.trim();
    setState(() {
      _path = '/api/browse?q=${Uri.encodeQueryComponent(q)}&limit=${PagedTitles.size}';
      _future = q.isEmpty ? null : api.get(_path);
    });
  }

  @override
  Widget build(BuildContext context) {
    final pad = Device.isTv ? 48.0 : 16.0;
    return SafeArea(
      child: Column(children: [
        Padding(
          padding: EdgeInsets.fromLTRB(pad, 16, pad, 8),
          child: TextField(
            controller: _q,
            onChanged: _changed,
            textInputAction: TextInputAction.search,
            decoration: const InputDecoration(hintText: 'Titels, acteurs, genres', prefixIcon: Icon(Icons.search_rounded, color: K.muted)),
          ),
        ),
        Expanded(
          child: _future == null
              ? const Center(child: Text('Zoek in je hele bibliotheek', style: TextStyle(color: K.faint)))
              : Loader<Json>(future: _future!, onRetry: _search, builder: (context, d) => PagedTitles(_path, d, search: true)),
        ),
      ]),
    );
  }
}
