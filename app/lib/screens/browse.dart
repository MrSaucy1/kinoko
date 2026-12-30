import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/theme.dart';
import '../widgets/cards.dart';
import '../widgets/common.dart';
import '../widgets/page_head.dart';
import '../widgets/tv.dart';
import 'detail.dart';
import 'social.dart';

/// A grid of titles: a genre, a collection or My List.
class BrowseScreen extends StatefulWidget {
  final String title;
  final String path;
  const BrowseScreen({super.key, required this.title, required this.path});

  factory BrowseScreen.genre(String genre, {String? kind}) =>
      BrowseScreen(title: genre, path: '/api/browse?genre=${Uri.encodeQueryComponent(genre)}&sort=rating&limit=${PagedTitles.size}${kind != null ? '&kind=$kind' : ''}');
  /// Everything somebody made or plays in.
  factory BrowseScreen.person(String name) => BrowseScreen(title: name, path: '/api/browse?q=${Uri.encodeQueryComponent(name)}&limit=${PagedTitles.size}');
  factory BrowseScreen.collection(int id, String name) => BrowseScreen(title: name, path: '/api/collections/$id');

  @override
  State<BrowseScreen> createState() => _BrowseScreenState();
}

class _BrowseScreenState extends State<BrowseScreen> {
  late Future<Json> _future = _load();
  Future<Json> _load() => api.get(widget.path);

  @override
  Widget build(BuildContext context) => KPage(
        widget.title,
        child: Loader<Json>(
          future: _future,
          onRetry: () => setState(() {
            _future = _load();
          }),
          skeleton: const GridSkeleton(),
          builder: (context, d) => PagedTitles(widget.path, d),
        ),
      );
}

/// A grid that fetches the next part when the end comes near. Servers that
/// don't know about parts send the first one again: then this says how many
/// titles are not shown, instead of pretending that is all.
class PagedTitles extends StatefulWidget {
  final String path;
  final Json first;
  final bool search, autofocus;

  /// Shown when there is nothing at all.
  final Widget? none;

  /// Beside the menu or the letters of a tv there is less room at the left.
  final double? left;
  const PagedTitles(this.path, this.first, {super.key, this.search = false, this.autofocus = true, this.none, this.left});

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
  Widget build(BuildContext context) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (_done && _items.length < _total)
          Padding(padding: EdgeInsets.fromLTRB(widget.left ?? K.pad(Device.isTv), 4, 16, 4), child: Text('${_items.length} van de $_total titels. ${widget.search ? 'Typ meer om de rest te vinden.' : 'Zoek op naam om de rest te vinden.'}', style: K.small(Device.isTv))),
        Expanded(
          child: NotificationListener<ScrollNotification>(
            onNotification: (n) {
              if (n.metrics.extentAfter < 1200) _more();
              return false;
            },
            child: TitleGrid(_items, autofocus: widget.autofocus && !widget.search, none: widget.none, left: widget.left),
          ),
        ),
      ]);
}

/// The columns of a grid of posters, and how high a card is with its caption.
SliverGridDelegate _columns(BuildContext context, double width, {bool caption = true}) {
  final tv = Device.isTv, gap = tv ? 14.0 : 10.0;
  final most = tv ? 104 * tvScale(context) : (MediaQuery.sizeOf(context).width < 600 ? 128.0 : 148.0);
  // Large letters need room for a name under the poster.
  final letters = MediaQuery.textScalerOf(context).scale(1).clamp(1.0, 1.5);
  final count = math.max(1, ((width + gap) / (most * letters + gap)).ceil());
  final card = (width - (count - 1) * gap) / count;
  return SliverGridDelegateWithFixedCrossAxisCount(crossAxisCount: count, crossAxisSpacing: gap, mainAxisSpacing: tv ? 20 : 16, mainAxisExtent: card * 1.5 + (caption ? captionHeight(context) : 0));
}

EdgeInsets _gridPad(double? left) => Device.isTv ? EdgeInsets.fromLTRB(left ?? tvEdge, 8, tvEdge, 40) : EdgeInsets.fromLTRB(left ?? 16, 8, 16, 32);

class TitleGrid extends StatelessWidget {
  final List<Json> items;
  final VoidCallback? onChanged;
  final bool autofocus;
  final Widget? none;
  final double? left;
  final ValueChanged<Json>? onLongPress;
  const TitleGrid(this.items, {super.key, this.onChanged, this.autofocus = true, this.none, this.left, this.onLongPress});

  @override
  Widget build(BuildContext context) {
    // Two grids can have the same film; a poster flies from the one that was tapped.
    final here = identityHashCode(context);
    if (items.isEmpty) return none ?? KEmpty('Niets gevonden', '', padding: _gridPad(left));
    final pad = _gridPad(left);
    return LayoutBuilder(
      builder: (context, box) => GridView.builder(
        padding: pad,
        gridDelegate: _columns(context, box.maxWidth - pad.horizontal),
        itemCount: items.length,
        itemBuilder: (context, i) {
          final t = items[i], id = (t['id'] as num).toInt(), hero = 'poster-$here-$id';
          return PosterCard(t, width: double.infinity, hero: hero, autofocus: Device.isTv && i == 0 && autofocus, onLongPress: onLongPress == null ? null : () => onLongPress!(t), onTap: () => openDetail(context, id, card: t, hero: hero).then((_) => onChanged?.call()));
        },
      ),
    );
  }
}

class GridSkeleton extends StatelessWidget {
  final double? left;
  const GridSkeleton({super.key, this.left});
  @override
  Widget build(BuildContext context) {
    final pad = _gridPad(left);
    return LayoutBuilder(
      builder: (context, box) => GridView.builder(
        physics: const NeverScrollableScrollPhysics(),
        padding: pad,
        gridDelegate: _columns(context, box.maxWidth - pad.horizontal),
        itemCount: 24,
        itemBuilder: (context, _) => Align(alignment: Alignment.topCenter, child: AspectRatio(aspectRatio: 2 / 3, child: KSkeleton.block())),
      ),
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

  void _changed() {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), _search);
    setState(() {}); // the cross in the field
  }

  void _search() {
    if (!mounted) return;
    final q = _q.text.trim();
    setState(() {
      _path = '/api/browse?q=${Uri.encodeQueryComponent(q)}&limit=${PagedTitles.size}';
      _future = q.isEmpty ? null : api.get(_path);
    });
  }

  void _type(String text) {
    _q.value = TextEditingValue(text: text, selection: TextSelection.collapsed(offset: text.length));
    _changed();
  }

  Widget _field() => TextField(
        controller: _q,
        onChanged: (_) => _changed(),
        textInputAction: TextInputAction.search,
        decoration: InputDecoration(
          hintText: 'Titel, acteur of genre',
          prefixIcon: const Icon(Icons.search_rounded),
          suffixIcon: _q.text.isEmpty || Device.isTv ? null : IconButton(tooltip: 'Wissen', icon: const Icon(Icons.close_rounded), onPressed: () => _type('')),
        ),
      );

  Widget _results({double? left}) {
    if (_future == null) return KEmpty('Zoek in je hele bibliotheek', 'Op titel, acteur, regisseur of genre. Een typfout is geen probleem.', padding: _gridPad(left).copyWith(top: 24));
    final q = _q.text.trim();
    return Loader<Json>(
      future: _future!,
      onRetry: _search,
      skeleton: GridSkeleton(left: left),
      builder: (context, d) => PagedTitles(
        _path,
        d,
        search: true,
        left: left,
        none: KEmpty('Niets gevonden voor "$q"', 'Probeer een ander woord, of vraag de titel aan bij de beheerder.', padding: _gridPad(left).copyWith(top: 24), actions: [
          if (api.user?['kids'] != true) KButton('Deze titel aanvragen', onTap: () => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => RequestsScreen(query: q)))),
        ]),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (Device.isTv) {
      return Padding(
        padding: const EdgeInsets.only(top: tvTop, left: tvLeft),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SizedBox(
            width: 248,
            child: SingleChildScrollView(
              padding: const EdgeInsets.only(bottom: tvTop),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                _field(),
                const SizedBox(height: 12),
                LetterPad(onLetter: (l) => _type(_q.text + l), onBack: () => _q.text.isEmpty ? null : _type(_q.text.characters.skipLast(1).toString()), onClear: () => _type('')),
                const SizedBox(height: 12),
                Text('Inspreken kan via het toetsenbord van je tv: kies het veld hierboven.', style: K.small(true)),
              ]),
            ),
          ),
          Expanded(child: _results(left: 32)),
        ]),
      );
    }
    return SafeArea(
      bottom: false,
      child: Column(children: [
        const PageHead('Zoeken'),
        Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 8), child: _field()),
        Expanded(child: _results()),
      ]),
    );
  }
}
