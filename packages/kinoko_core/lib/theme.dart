import 'package:flutter/material.dart';

import 'motion.dart';

export 'motion.dart';

/// Kinoko's look: the room is dark, the screen gives the light. Everything that is not the film is black and
/// still. Purple means "you can do this" or "this is where you were"; white means "you are here" (focus).
class K {
  // --- colour ---
  static const bg = Color(0xFF000000);
  static const surface = Color(0xFF121114); // bottom bar, dialog, sheet
  static const surface2 = Color(0xFF1C1A20); // second button, skeleton, empty poster
  static const surface3 = Color(0xFF2A2730); // divider, switch that is off
  static const line = Color(0xFF77717F); // edge of a field or a choice (3:1)
  static const text = Color(0xFFF2F0F5);
  static const muted = Color(0xFFAAA5B3); // second line, explanation
  static const faint = Color(0xFF8A8494); // name of a group; not on surface3
  static const violet = Color(0xFF6F35E8); // the one main button, a switch that is on
  static const violetDown = Color(0xFF5C2BC4);
  static const violetTint = Color(0xFF221A36); // the chosen line in a menu
  static const orchid = Color(0xFFB89CFF); // link, progress, the chosen icon
  static const ok = Color(0xFF5FCF97);
  static const warn = Color(0xFFE8B04A);
  static const bad = Color(0xFFFF7D85);

  /// Text over a picture or a tint.
  static const onImage = Color(0xFFD6D1DD);
  static const track = Color(0x47FFFFFF); // what is left of a progress bar

  // Names from before this look, for Kinoko Music until it follows. Not for new code.
  static const bg2 = surface;
  static const lilac = text;
  static const gradient = LinearGradient(colors: [violetTint, violetTint]);

  // --- sizes: 4, 8, 12, 16, 24, 32, 40, 56 and nothing in between ---
  static const rImage = 4.0; // posters are paper
  static const rControl = 8.0;
  static const rPanel = 12.0;
  static const rSheet = 16.0;
  static const touch = 48.0; // the smallest thing to press

  /// The side margin of a page.
  static double pad(bool tv) => tv ? 48 : 16;

  // --- type ---
  /// Archivo: one variable file with weight and width. A [TextStyle.fontWeight] sets the weight by itself.
  static const font = 'packages/kinoko_core/Archivo';

  /// For letters Archivo does not have.
  static const fontFallback = ['Roboto'];

  static const _narrow = [FontVariation('wdth', 78)];

  /// The name of a film, in the narrow letters of a poster.
  static const film = TextStyle(fontFamily: font, fontSize: 46, height: 1.02, fontWeight: FontWeight.w700, fontVariations: [FontVariation('wdth', 78), FontVariation('wght', 750)], wordSpacing: 2.8, color: text);
  static const page = TextStyle(fontFamily: font, fontSize: 30, height: 1.1, fontWeight: FontWeight.w700, fontVariations: [FontVariation('wdth', 88)], color: text);
  static const heading = TextStyle(fontFamily: font, fontSize: 18, height: 1.3, fontWeight: FontWeight.w600, fontVariations: [FontVariation('wght', 650)], color: text);
  static const story = TextStyle(fontFamily: font, fontSize: 16, height: 1.55, color: text);
  static const label = TextStyle(fontFamily: font, fontSize: 15, height: 1.4, fontWeight: FontWeight.w600, color: text);

  /// Explanations and second lines; larger on a tv, which is read from the couch.
  static TextStyle small(bool tv) => TextStyle(fontFamily: font, fontSize: tv ? 14 : 13, height: 1.4, color: muted);

  /// Director and cast one after the other, like at the bottom of a film poster.
  static const credits = TextStyle(fontFamily: font, fontSize: 21, height: 1.32, fontWeight: FontWeight.w500, fontVariations: [FontVariation('wdth', 62), FontVariation('wght', 550)], color: text);

  /// Digits of one width, so a running time does not dance.
  static const digits = [FontFeature.tabularFigures()];

  // --- motion, see [KMotion] ---
  static const ease = KMotion.ease;
  static Duration dur(BuildContext context, Duration d) => Motion.of(context) == MotionLevel.off ? Duration.zero : d;

  static TextTheme _textTheme(ThemeData base, bool tv) {
    TextStyle s(double size, FontWeight w, [double height = 1.45]) => TextStyle(fontSize: size, fontWeight: w, height: height, letterSpacing: 0);
    const w4 = FontWeight.w400, w6 = FontWeight.w600;
    return base.textTheme
        .merge(TextTheme(
          displayLarge: film.copyWith(fontSize: 57), displayMedium: film, displaySmall: film.copyWith(fontSize: 36),
          headlineLarge: page, headlineMedium: page.copyWith(fontSize: 26), headlineSmall: page.copyWith(fontSize: 24, fontVariations: _narrow),
          titleLarge: s(20, w6, 1.3), titleMedium: s(tv ? 18 : 16, w6, 1.3), titleSmall: s(15, w6, 1.3),
          bodyLarge: s(tv ? 17 : 16, w4), bodyMedium: s(tv ? 16 : 15, w4), bodySmall: s(tv ? 14 : 13, w4),
          labelLarge: s(tv ? 16 : 15, w6, 1.3), labelMedium: s(tv ? 14 : 13, w6, 1.3), labelSmall: s(tv ? 14 : 12, w6, 1.3), //
        ))
        .apply(fontFamily: font, fontFamilyFallback: fontFallback, bodyColor: text, displayColor: text);
  }

  static ThemeData theme({required bool tv}) {
    final base = ThemeData(
      useMaterial3: true,
      brightness: Brightness.dark,
      fontFamily: font,
      fontFamilyFallback: fontFallback,
      scaffoldBackgroundColor: bg,
      colorScheme: const ColorScheme.dark(
        primary: orchid, onPrimary: Color(0xFF150B28), secondary: orchid, onSecondary: Color(0xFF150B28),
        primaryContainer: violet, onPrimaryContainer: Colors.white, secondaryContainer: violetTint, onSecondaryContainer: text,
        surface: bg, surfaceContainerLow: surface, surfaceContainer: surface, surfaceContainerHigh: surface, surfaceContainerHighest: surface2,
        onSurface: text, onSurfaceVariant: muted, outline: line, outlineVariant: surface3, error: bad, //
      ),
    );
    OutlineInputBorder edge(Color c, [double w = 1]) => OutlineInputBorder(borderRadius: BorderRadius.circular(rControl), borderSide: BorderSide(color: c, width: w));
    final texts = _textTheme(base, tv);
    return base.copyWith(
      textTheme: texts,
      splashFactory: NoSplash.splashFactory,
      highlightColor: const Color(0x14FFFFFF),
      focusColor: const Color(0x33FFFFFF),
      dividerTheme: const DividerThemeData(color: surface3, thickness: 1, space: 1),
      appBarTheme: AppBarTheme(backgroundColor: bg, elevation: 0, scrolledUnderElevation: 0, centerTitle: false, titleTextStyle: page.copyWith(fontSize: tv ? 30 : 24)),
      inputDecorationTheme: InputDecorationTheme(
        filled: true, fillColor: bg, hintStyle: const TextStyle(color: faint), labelStyle: const TextStyle(color: muted), helperStyle: const TextStyle(color: muted), errorStyle: const TextStyle(color: bad),
        prefixIconColor: muted, suffixIconColor: muted, contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
        border: edge(line), enabledBorder: edge(line), focusedBorder: edge(tv ? Colors.white : orchid, tv ? 3 : 2), errorBorder: edge(bad), focusedErrorBorder: edge(bad, 2), //
      ),
      bottomSheetTheme: const BottomSheetThemeData(
        backgroundColor: surface, surfaceTintColor: Colors.transparent, modalBarrierColor: Color(0x99000000),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(rSheet))), //
      ),
      dialogTheme: DialogThemeData(backgroundColor: surface, surfaceTintColor: Colors.transparent, titleTextStyle: heading.copyWith(fontSize: 20), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(rPanel))),
      popupMenuTheme: PopupMenuThemeData(color: surface2, surfaceTintColor: Colors.transparent, shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(rControl))),
      textButtonTheme: TextButtonThemeData(style: TextButton.styleFrom(foregroundColor: orchid, minimumSize: const Size(touch, touch), textStyle: texts.labelLarge, shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(rControl)))),
      iconButtonTheme: IconButtonThemeData(style: IconButton.styleFrom(minimumSize: const Size(touch, touch))),
      progressIndicatorTheme: const ProgressIndicatorThemeData(color: orchid, linearTrackColor: track, circularTrackColor: Colors.transparent),
      sliderTheme: const SliderThemeData(activeTrackColor: orchid, inactiveTrackColor: track, thumbColor: Colors.white),
      switchTheme: SwitchThemeData(
        thumbColor: const WidgetStatePropertyAll(text),
        trackColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.selected) ? violet : surface3),
        trackOutlineColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.selected) ? orchid : line), //
      ),
      checkboxTheme: CheckboxThemeData(
        fillColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.selected) ? violet : Colors.transparent),
        checkColor: const WidgetStatePropertyAll(Colors.white), side: const BorderSide(color: line, width: 1.5), //
      ),
      // A message is light with dark text: it has to stand out for a moment, above everything.
      snackBarTheme: SnackBarThemeData(
        backgroundColor: text, contentTextStyle: texts.bodyMedium!.copyWith(color: const Color(0xFF17151A)), actionTextColor: violetDown, behavior: SnackBarBehavior.floating, elevation: 0,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(rControl)), //
      ),
      pageTransitionsTheme: const PageTransitionsTheme(builders: {TargetPlatform.android: KPageTransition()}),
    );
  }
}

/// A new page fades in; what it shows is there at once.
class KPageTransition extends PageTransitionsBuilder {
  const KPageTransition();
  @override
  Duration get transitionDuration => const Duration(milliseconds: 260);
  @override
  Duration get reverseTransitionDuration => const Duration(milliseconds: 160);
  @override
  Widget buildTransitions<T>(PageRoute<T> route, BuildContext context, Animation<double> animation, Animation<double> secondaryAnimation, Widget child) =>
      Motion.of(context) == MotionLevel.off ? child : FadeTransition(opacity: animation, child: child);
}

String fmtTime(num seconds) {
  final s = seconds.isFinite ? seconds.floor().clamp(0, 359999) : 0;
  final h = s ~/ 3600, m = (s % 3600) ~/ 60, sec = s % 60;
  final mm = m.toString().padLeft(2, '0'), ss = sec.toString().padLeft(2, '0');
  return h > 0 ? '$h:$mm:$ss' : '$m:$ss';
}

String fmtRuntime(num? minutes) {
  if (minutes == null || minutes <= 0) return '';
  final m = minutes.round();
  return m < 60 ? '$m min' : m % 60 == 0 ? '${m ~/ 60} u' : '${m ~/ 60} u ${m % 60} min';
}

/// What is left of a film of [duration] seconds: "nog 51 min".
String fmtLeft(num position, num duration) => 'nog ${fmtRuntime(((duration - position) / 60).ceil().clamp(1, 9999))}';

String fmtBitrate(num? bps) {
  if (bps == null || bps <= 0) return '';
  if (bps >= 1e6) return '${(bps / 1e6).toStringAsFixed(1).replaceAll('.', ',')} Mbps';
  return '${(bps / 1000).round()} kbps';
}

String fmtSize(num? bytes) {
  if (bytes == null || bytes <= 0) return '';
  if (bytes >= 1e9) return '${(bytes / 1e9).toStringAsFixed(1).replaceAll('.', ',')} GB';
  return '${(bytes / 1e6).round()} MB';
}

const qualityLabels = {'original': 'Origineel', '1080': '1080p', '720': '720p', '480': '480p', '360': '360p'};
