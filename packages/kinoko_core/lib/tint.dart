import 'dart:async';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/widgets.dart';

import 'api.dart';
import 'cover_image.dart';

/// A quiet dark colour out of a poster or a cover, to lie behind the page.
abstract final class KTint {
  /// How light the tint may be. Small text (K.muted) keeps at least 4.5:1 on [page] and [album].
  static const page = 0.026, album = 0.040, player = 0.085;

  static final _known = <String, Future<Color?>>{};

  /// The colour the picture at [path] is about, before darkening; null when there is no picture.
  static Future<Color?> of(String? path) {
    final url = api.abs(path);
    if (url == null) return Future.value();
    if (_known.length > 200) _known.clear();
    return _known[url] ??= from(NetworkImage(url)).then((c) {
      if (c == null) unawaited(_known.remove(url)); // perhaps it loads next time
      return c;
    });
  }

  static Future<Color?> from(ImageProvider<Object> image) {
    final done = Completer<Color?>();
    final stream = CoverImage(image, const Size(40, 60)).resolve(ImageConfiguration.empty);
    late final ImageStreamListener listener;
    listener = ImageStreamListener((info, _) async {
      stream.removeListener(listener);
      try {
        final bytes = await info.image.toByteData(format: ui.ImageByteFormat.rawRgba);
        if (!done.isCompleted) done.complete(bytes == null ? null : average(bytes));
      } catch (_) {
        if (!done.isCompleted) done.complete(null);
      } finally {
        info.dispose();
      }
    }, onError: (_, __) {
      stream.removeListener(listener);
      if (!done.isCompleted) done.complete(null);
    });
    stream.addListener(listener);
    return done.future;
  }

  /// The average of RGBA [pixels], in which colourful and not too light or dark ones count most.
  static Color average(ByteData pixels) {
    double r = 0, g = 0, b = 0, all = 0;
    for (var i = 0; i + 3 < pixels.lengthInBytes; i += 4) {
      final x = pixels.getUint8(i) / 255, y = pixels.getUint8(i + 1) / 255, z = pixels.getUint8(i + 2) / 255;
      final hi = math.max(x, math.max(y, z)), lo = math.min(x, math.min(y, z)), light = (hi + lo) / 2;
      final weight = 0.05 + (hi == 0 ? 0 : (hi - lo) / hi) * (1 - (2 * light - 1).abs());
      r += x * weight;
      g += y * weight;
      b += z * weight;
      all += weight;
    }
    return all == 0 ? const Color(0xFF000000) : Color.from(alpha: 1, red: r / all, green: g / all, blue: b / all);
  }

  /// [c] with at most half its saturation, made darker until it is no lighter than [luminance].
  static Color dark(Color c, double luminance) {
    var hsl = HSLColor.fromColor(c);
    hsl = hsl.withSaturation(math.min(hsl.saturation, .5));
    if (hsl.toColor().computeLuminance() <= luminance) return hsl.toColor();
    double lo = 0, hi = hsl.lightness;
    for (var i = 0; i < 20; i++) {
      final mid = (lo + hi) / 2;
      hsl.withLightness(mid).toColor().computeLuminance() > luminance ? hi = mid : lo = mid;
    }
    return hsl.withLightness(lo).toColor();
  }
}

/// Gives [builder] the tint of the picture at [path]; black until it is known and when there is none.
/// [told]: the server may already know the colour ("#rrggbb").
class TintOf extends StatefulWidget {
  final String? path;
  final Object? told;
  final double luminance;
  final Widget Function(BuildContext, Color) builder;
  const TintOf(this.path, {super.key, this.told, this.luminance = KTint.page, required this.builder});
  @override
  State<TintOf> createState() => _TintOfState();
}

class _TintOfState extends State<TintOf> {
  Color? _color;

  @override
  void initState() {
    super.initState();
    _find();
  }

  @override
  void didUpdateWidget(TintOf old) {
    super.didUpdateWidget(old);
    if (old.path != widget.path || old.told != widget.told) _find();
  }

  void _find() {
    final told = RegExp(r'^#([0-9a-fA-F]{6})$').firstMatch('${widget.told ?? ''}');
    if (told != null) {
      _color = Color(0xFF000000 | int.parse(told[1]!, radix: 16));
      return;
    }
    final path = widget.path;
    KTint.of(path).then((c) {
      if (mounted && path == widget.path) setState(() => _color = c);
    });
  }

  @override
  Widget build(BuildContext context) => widget.builder(context, _color == null ? const Color(0xFF000000) : KTint.dark(_color!, widget.luminance));
}
