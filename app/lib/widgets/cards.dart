import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/theme.dart';
import 'common.dart';
import 'tv.dart';

double posterWidth(BuildContext context) {
  final w = MediaQuery.sizeOf(context).width;
  return Device.isTv ? 96 * tvScale(context) : (w < 600 ? w / 3.3 : 148).clamp(96, 148).toDouble();
}

double wideWidth(BuildContext context) {
  final w = MediaQuery.sizeOf(context).width;
  return Device.isTv ? 196 * tvScale(context) : (w < 600 ? w * .56 : 280).clamp(180, 280).toDouble();
}

/// The room for a title and a second line under a card.
double captionHeight(BuildContext context) {
  final s = MediaQuery.textScalerOf(context);
  return 8 + (s.scale(14) * 1.35 + s.scale(13) * 1.35).ceilToDouble() + 2;
}

/// "S1 A3, nog 26 min": what of a title in "Verder kijken" comes next.
String resumeText(Json item) {
  final r = item['resume'] as Json?;
  if (r == null) return (item['year'] ?? '').toString();
  final dur = numOf(r['duration']), pos = numOf(r['position']);
  final left = dur > 0 && pos > 0 ? fmtLeft(pos, dur) : '';
  final text = [if (r['episodeId'] != null) 'S${r['season']} A${r['episode']}', if (left.isNotEmpty) left].join(', ');
  return text.isEmpty ? (item['year'] ?? '').toString() : text[0].toUpperCase() + text.substring(1);
}

/// On a card whose files are away for now; the page behind it says why.
class _Away extends StatelessWidget {
  const _Away();
  @override
  Widget build(BuildContext context) => const ColoredBox(
        color: Color(0x99000000),
        child: Align(alignment: Alignment.topLeft, child: Padding(padding: EdgeInsets.all(8), child: Badge2('Niet beschikbaar', color: K.warn))),
      );
}

class _Caption extends StatelessWidget {
  final String title, sub;
  const _Caption(this.title, this.sub);
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 8),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.label.copyWith(fontSize: 14, height: 1.35)),
          Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.small(false).copyWith(height: 1.35)),
        ]),
      );
}

/// A film or series: its poster, with the name and year below. [caption] off: the tv tells that elsewhere.
class PosterCard extends StatelessWidget {
  final Json item;
  final VoidCallback onTap;
  final VoidCallback? onLongPress;
  final bool autofocus, caption, reveal;
  final double? width;
  final ValueChanged<bool>? onFocus;
  final FocusNode? focusNode;

  /// Under this name the poster grows into the page that opens.
  final String? hero;
  const PosterCard(this.item, {super.key, required this.onTap, this.onLongPress, this.autofocus = false, this.caption = true, this.reveal = true, this.width, this.onFocus, this.focusNode, this.hero});

  @override
  Widget build(BuildContext context) {
    final path = item['poster'] ?? item['backdrop'], title = (item['title'] ?? '').toString();
    Widget picture = ClipRRect(borderRadius: BorderRadius.circular(K.rImage), child: NetImage(path, fallbackText: caption ? null : title));
    if (hero != null && !Device.isTv) picture = Hero(tag: hero!, createRectTween: (a, b) => RectTween(begin: a, end: b), child: picture);
    final poster = AspectRatio(aspectRatio: 2 / 3, child: Stack(fit: StackFit.expand, children: [picture, if (item['available'] == false) const _Away()]));
    // On a tv the line goes around the poster, not around the name below it.
    final tap = Semantics(
      button: true,
      child: Tappable(onTap: onTap, onLongPress: onLongPress, autofocus: autofocus, reveal: reveal, onFocus: onFocus, focusNode: focusNode, child: caption && !Device.isTv ? _with(poster, title) : poster),
    );
    final below = caption && Device.isTv; // then the card has to say its name itself
    return SizedBox(width: width ?? posterWidth(context), child: below ? _with(Semantics(label: title, child: tap), title, said: true) : tap);
  }

  Widget _with(Widget poster, String title, {bool said = false}) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [poster, ExcludeSemantics(excluding: said, child: _Caption(title, (item['year'] ?? '').toString()))]);
}

/// 16:9 with how far the viewer got: "Verder kijken".
class WideCard extends StatelessWidget {
  final Json item;
  final VoidCallback onTap;
  final VoidCallback? onLongPress;
  final bool autofocus, caption, reveal;
  final ValueChanged<bool>? onFocus;
  final FocusNode? focusNode;
  const WideCard(this.item, {super.key, required this.onTap, this.onLongPress, this.autofocus = false, this.caption = true, this.reveal = true, this.onFocus, this.focusNode});

  @override
  Widget build(BuildContext context) {
    final r = item['resume'] as Json?, title = (item['title'] ?? '').toString();
    final dur = numOf(r?['duration']), pos = numOf(r?['position']);
    final away = item['available'] == false, tv = Device.isTv;
    final picture = AspectRatio(
      aspectRatio: 16 / 9,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(K.rImage),
        child: Stack(fit: StackFit.expand, children: [
          NetImage(item['backdrop'] ?? item['poster'], fallbackText: caption ? null : title),
          if (away) const _Away() else if (!tv) const Positioned(left: 8, bottom: 12, child: _PlayDisc()),
          if (dur > 0 && pos > 0) Positioned(left: tv ? 8 : 0, right: tv ? 8 : 0, bottom: tv ? 8 : 0, child: KProgress(pos / dur)),
        ]),
      ),
    );
    return SizedBox(
      width: wideWidth(context),
      child: Semantics(
        button: true,
        child: Tappable(
          onTap: onTap, onLongPress: onLongPress, autofocus: autofocus, reveal: reveal, onFocus: onFocus, focusNode: focusNode, //
          child: caption ? Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [picture, _Caption(title, resumeText(item))]) : picture,
        ),
      ),
    );
  }
}

class _PlayDisc extends StatelessWidget {
  const _PlayDisc();
  @override
  Widget build(BuildContext context) => const DecoratedBox(
        decoration: BoxDecoration(shape: BoxShape.circle, color: Color(0xB3000000)),
        child: SizedBox(width: 40, height: 40, child: Icon(Icons.play_arrow_rounded, size: 26, color: K.text)),
      );
}

/// A series of films, as the first posters next to each other.
class CollectionCard extends StatelessWidget {
  final Json item;
  final VoidCallback onTap;
  final bool caption, reveal;
  final ValueChanged<bool>? onFocus;
  final FocusNode? focusNode;
  const CollectionCard(this.item, {super.key, required this.onTap, this.caption = true, this.reveal = true, this.onFocus, this.focusNode});

  @override
  Widget build(BuildContext context) {
    final posters = strings(item['posters']).take(3).toList(), title = (item['title'] ?? '').toString();
    final picture = AspectRatio(
      aspectRatio: 16 / 9,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(K.rImage),
        child: posters.length < 2
            ? NetImage(item['backdrop'] ?? posters.firstOrNull, fallbackText: caption ? null : title)
            : ColoredBox(
                color: K.surface,
                child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  for (var i = 0; i < posters.length; i++) Expanded(child: Padding(padding: EdgeInsets.only(left: i == 0 ? 0 : 2), child: NetImage(posters[i]))),
                ]),
              ),
      ),
    );
    return SizedBox(
      width: wideWidth(context),
      child: Semantics(
        button: true,
        child: Tappable(
          onTap: onTap, reveal: reveal, onFocus: onFocus, focusNode: focusNode, //
          child: caption ? Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [picture, _Caption(title, '${item['count']} films')]) : picture,
        ),
      ),
    );
  }
}

/// A titled horizontal row. Cards are only built (and their pictures only
/// fetched) when they come near the screen.
class Shelf extends StatelessWidget {
  final String title;

  /// Of the cards, with what is written below them.
  final double height;
  final double width;
  final List<Json> items;

  /// A card; [node] and what goes with it are for the remote of a tv.
  final Widget Function(Json item, FocusNode? node, ValueChanged<bool>? onFocus) builder;
  final VoidCallback? onMore;

  /// Lets the cards come in one by one, the first time this row is seen.
  final String? id;
  final double? left;
  const Shelf({super.key, this.id, this.left, required this.title, required this.height, required this.width, required this.items, required this.builder, this.onMore});

  @override
  Widget build(BuildContext context) {
    final tv = Device.isTv, pad = left ?? K.pad(tv);
    return Padding(
      padding: EdgeInsets.only(bottom: tv ? 24 : 32),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Padding(
          padding: EdgeInsets.symmetric(horizontal: pad),
          child: ConstrainedBox(
            constraints: BoxConstraints(minHeight: tv ? 36 : K.touch),
            child: Row(children: [
              Expanded(child: Semantics(header: true, child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.heading))),
              if (onMore != null && !tv) KButton('Alles', quiet: true, onTap: onMore),
            ]),
          ),
        ),
        SizedBox(
          height: height,
          child: tv
              ? TvRow(count: items.length, itemWidth: width, pad: pad, builder: (_, i, node, onFocus) => builder(items[i], node, onFocus))
              : KEntrance(
                  id: id ?? title,
                  child: ListView.separated(
                    scrollDirection: Axis.horizontal,
                    clipBehavior: Clip.none,
                    padding: EdgeInsets.symmetric(horizontal: pad),
                    itemCount: items.length,
                    separatorBuilder: (_, __) => const SizedBox(width: 10),
                    itemBuilder: (_, i) => KEnter(i, child: builder(items[i], null, null)),
                  ),
                ),
        ),
      ]),
    );
  }
}

/// Year, length, age, genres and rating, with room between them instead of dots.
List<Widget> facts(Json d, {bool left = false, TextStyle? style, int genres = 3}) {
  final tv = Device.isTv, s = style ?? TextStyle(fontSize: tv ? 16 : 14, height: 1.4, fontWeight: FontWeight.w500, color: K.onImage);
  final seasons = listOf(d['seasons']).length, rating = d['rating'] as num?;
  Text t(String x) => Text(x, style: s);
  return [
    if (left && d['resume'] is Map) t(resumeText(d)) else if (d['year'] != null) t('${d['year']}'),
    if (!left && d['kind'] == 'movie' && fmtRuntime(d['runtime'] as num?).isNotEmpty) t(fmtRuntime(d['runtime'] as num?)),
    if (seasons > 0) t('$seasons ${seasons == 1 ? 'seizoen' : 'seizoenen'}'),
    if (d['age'] != null)
      Semantics(
        label: 'Minimumleeftijd ${d['age']}',
        excludeSemantics: true,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 5),
          decoration: BoxDecoration(border: Border.all(color: K.onImage, width: 1.2), borderRadius: BorderRadius.circular(3)),
          child: Text('${d['age']}', style: s.copyWith(fontSize: tv ? 14 : 13, fontWeight: FontWeight.w600)),
        ),
      ),
    if (strings(d['genres']).isNotEmpty) t(strings(d['genres']).take(genres).join(', ')),
    if (rating != null && rating > 0) t('Cijfer ${rating.toStringAsFixed(1).replaceAll('.', ',')}'),
  ];
}
