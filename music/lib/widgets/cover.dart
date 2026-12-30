import 'dart:io';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';
import 'package:path_provider/path_provider.dart';

/// Album art, kept on disk after the first download so lists scroll without
/// loading the same pictures again (also on the next start, and offline).
class CoverCache {
  static Directory? _dir;
  static final _pending = <String, Future<File?>>{};

  // FNV-1a: a stable name for a URL (String.hashCode may differ between runs).
  static String _name(String url) {
    var h = 0xcbf29ce484222325;
    for (final c in url.codeUnits) {
      h = ((h ^ c) * 0x100000001b3) & 0x7fffffffffffffff;
    }
    return h.toRadixString(16);
  }

  /// What was found before, for a picture that has to be there in the first frame.
  static final _ready = <String, File>{};
  static File? ready(String url) => _ready[url];

  static Future<File?> get(String url) => _pending[url] ??= _load(url).then((f) {
        if (f != null) _ready[url] = f;
        return f;
      });

  static Future<File?> _load(String url) async {
    try {
      _dir ??= await Directory('${(await getApplicationCacheDirectory()).path}/covers').create(recursive: true);
      final file = File('${_dir!.path}/${_name(url)}');
      if (await file.exists() && await file.length() > 0) return file;
      final r = await http.get(Uri.parse(url)).timeout(const Duration(seconds: 20));
      if (r.statusCode != 200 || r.bodyBytes.isEmpty) {
        _pending.remove(url); // try again next time it is shown
        return null;
      }
      // Swapped in whole, so an app that is closed halfway leaves no broken picture.
      final part = File('${file.path}.part');
      await part.writeAsBytes(r.bodyBytes, flush: true);
      return await part.rename(file.path);
    } catch (_) {
      _pending.remove(url);
      return null;
    }
  }
}

/// The corner of a cover; a film poster has a smaller one.
const rCover = 6.0;

/// A cover, or an artist when [round]. It dissolves into place.
class Cover extends StatelessWidget {
  final String? url;
  final double size;
  final double radius;
  final bool round;
  final IconData fallback;

  /// The size it was shown at before, so it is there at once while the sharp one is read.
  final double? from;
  const Cover(this.url, {super.key, required this.size, this.radius = rCover, this.round = false, this.fallback = Icons.music_note_rounded, this.from});

  /// Real pixels, in steps, so covers of nearly the same size share one picture in memory.
  static int _pixels(BuildContext context, double size) => (size * MediaQuery.devicePixelRatioOf(context) / 64).ceil() * 64;

  @override
  Widget build(BuildContext context) {
    final abs = api.abs(url);
    final empty = ColoredBox(color: K.surface2, child: Center(child: Icon(fallback, color: K.faint, size: size * 0.4)));
    Widget picture(File f, double size, {bool fade = true}) => Image.file(
          f,
          fit: BoxFit.cover,
          width: double.infinity,
          height: double.infinity,
          gaplessPlayback: true,
          excludeFromSemantics: true,
          cacheWidth: _pixels(context, size),
          errorBuilder: (_, __, ___) => empty,
          frameBuilder: (_, child, frame, sync) => sync || !fade ? child : AnimatedOpacity(opacity: frame == null ? 0 : 1, duration: K.dur(context, const Duration(milliseconds: 280)), child: child),
        );
    return SizedBox(
      width: size,
      height: size,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(round ? size : radius),
        child: abs == null
            ? empty
            : FutureBuilder<File?>(
                key: ValueKey(abs), // never the picture of another song
                initialData: CoverCache.ready(abs),
                future: CoverCache.get(abs),
                builder: (_, snap) => Stack(fit: StackFit.expand, children: [
                  empty,
                  if (snap.data != null && from != null) picture(snap.data!, from!, fade: false),
                  if (snap.data != null) picture(snap.data!, size),
                ]),
              ),
      ),
    );
  }
}

/// The first four covers of a playlist or a mix; with fewer than four the first one.
class Covers extends StatelessWidget {
  final List<String> urls;
  final double size, radius;
  final IconData fallback;
  const Covers(this.urls, {super.key, required this.size, this.radius = rCover, this.fallback = Icons.queue_music_rounded});

  @override
  Widget build(BuildContext context) {
    if (urls.length < 4) return Cover(urls.firstOrNull, size: size, radius: radius, fallback: fallback);
    Widget part(int i) => Cover(urls[i], size: size / 2, radius: 0);
    return ClipRRect(
      borderRadius: BorderRadius.circular(radius),
      child: SizedBox(width: size, height: size, child: Column(children: [Row(children: [part(0), part(1)]), Row(children: [part(2), part(3)])])),
    );
  }
}

/// The liked songs: a purple heart.
class HeartCover extends StatelessWidget {
  final double size, radius;
  const HeartCover({super.key, required this.size, this.radius = rCover});
  @override
  Widget build(BuildContext context) => Container(
        width: size,
        height: size,
        decoration: BoxDecoration(color: K.violetTint, borderRadius: BorderRadius.circular(radius)),
        child: Icon(Icons.favorite_rounded, color: K.orchid, size: size * 0.42),
      );
}

/// The colour [c] of a cover at exactly [luminance] (see [KTint]): a dark cover gives as much colour as a
/// light one, and text on it is always as easy to read.
Color coverTint(Color c, double luminance) {
  final hsl = HSLColor.fromColor(c);
  final s = hsl.saturation < .08 ? hsl.saturation : math.min(1.0, hsl.saturation * 1.4);
  return KTint.dark(hsl.withSaturation(s).withLightness(math.max(.6, hsl.lightness)).toColor(), luminance);
}

/// Gives [builder] the colour a cover is about; [coverTint] makes it dark enough for text.
/// Taken from the copy on the device, so it is there without a connection too.
class CoverTint extends StatefulWidget {
  final String? cover;
  final Widget Function(BuildContext, Color) builder;
  const CoverTint(this.cover, {super.key, required this.builder});

  /// For music without a cover.
  static const none = Color(0xFF33186B);
  static final _known = <String, Color>{};

  static Color? ready(String? cover) => _known[api.abs(cover)];
  static Future<Color?> of(String? cover) async {
    final url = api.abs(cover);
    if (url == null) return null;
    if (_known[url] case final c?) return c;
    final file = await CoverCache.get(url);
    final c = file == null ? null : await KTint.from(FileImage(file));
    if (c != null) {
      if (_known.length > 500) _known.clear();
      _known[url] = c;
    }
    return c;
  }

  @override
  State<CoverTint> createState() => _CoverTintState();
}

class _CoverTintState extends State<CoverTint> {
  late Color _color;

  @override
  void initState() {
    super.initState();
    _find();
  }

  @override
  void didUpdateWidget(CoverTint old) {
    super.didUpdateWidget(old);
    if (old.cover != widget.cover) _find();
  }

  void _find() {
    final cover = widget.cover, ready = CoverTint.ready(cover);
    _color = ready ?? CoverTint.none;
    if (ready != null || cover == null) return;
    CoverTint.of(cover).then((c) {
      if (c != null && mounted && cover == widget.cover) setState(() => _color = c);
    });
  }

  @override
  Widget build(BuildContext context) => widget.builder(context, _color);
}

/// [color] behind the page; another one dissolves over it.
class TintLayer extends StatelessWidget {
  final Decoration decoration;
  const TintLayer(this.decoration, {super.key});
  @override
  Widget build(BuildContext context) => Dissolve(id: decoration, child: SizedBox.expand(child: DecoratedBox(decoration: decoration)));
}

/// Shows [child]; when [id] changes the new one appears on top of the old, without a dip in between.
class Dissolve extends StatelessWidget {
  final Object id;
  final Widget child;
  final bool instant;
  const Dissolve({super.key, required this.id, required this.child, this.instant = false});
  @override
  Widget build(BuildContext context) => AnimatedSwitcher(
        duration: instant || Motion.of(context) == MotionLevel.off ? Duration.zero : (Motion.simple(context) ? KMotion.base : KMotion.tint),
        switchOutCurve: const Threshold(0), // stays whole until the new one covers it
        child: KeyedSubtree(key: ValueKey(id), child: child),
      );
}
