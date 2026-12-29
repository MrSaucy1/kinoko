import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

/// Decodes a picture no larger than needed to cover [box] (in real pixels).
/// Artwork of 1280 wide in a card of 300 otherwise takes megabytes of memory.
@immutable
class CoverImage extends ImageProvider<Object> {
  final ImageProvider<Object> image;
  final Size box;
  const CoverImage._(this.image, this.box);

  /// Rounded up in steps, so a small change of layout is not a new picture.
  factory CoverImage(ImageProvider<Object> image, Size box) {
    double step(double x) => (x / 64).ceil() * 64.0;
    return CoverImage._(image, Size(step(box.width), step(box.height)));
  }

  /// The size to decode a [width]×[height] picture at; never larger than it is.
  @visibleForTesting
  static (int, int) target(int width, int height, Size box) {
    final scale = math.min(1.0, math.max(box.width / width, box.height / height));
    return (math.max(1, (width * scale).ceil()), math.max(1, (height * scale).ceil()));
  }

  @override
  Future<Object> obtainKey(ImageConfiguration configuration) async => _Key(await image.obtainKey(configuration), box);

  @override
  ImageStreamCompleter loadImage(Object key, ImageDecoderCallback decode) {
    Future<ui.Codec> sized(ui.ImmutableBuffer buffer, {ui.TargetImageSizeCallback? getTargetSize}) => decode(buffer, getTargetSize: (w, h) {
          final (tw, th) = target(w, h, box);
          return ui.TargetImageSize(width: tw, height: th);
        });
    return image.loadImage((key as _Key).image, sized);
  }
}

@immutable
class _Key {
  final Object image;
  final Size box;
  const _Key(this.image, this.box);
  @override
  bool operator ==(Object other) => other is _Key && other.image == image && other.box == box;
  @override
  int get hashCode => Object.hash(image, box);
}
