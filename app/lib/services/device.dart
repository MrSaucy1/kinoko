import 'package:flutter/services.dart';

import '../core/api.dart';

/// Small questions for the phone itself. Every answer may be missing (another
/// platform, tests); callers then carry on without it.
class Phone {
  static const _channel = MethodChannel('kinoko/device');

  /// Replaced in tests.
  static Future<bool?> Function() onWifi = _onWifi;
  static Future<int?> Function() freeBytes = _freeBytes;

  static Future<int?> _freeBytes() async {
    try {
      return await _channel.invokeMethod<int>('freeBytes');
    } catch (_) {
      return null;
    }
  }

  /// False when the connection is metered (mobile data, a hotspot), null when unknown.
  static Future<bool?> _onWifi() async {
    try {
      final metered = await _channel.invokeMethod<bool>('metered');
      return metered == null ? null : !metered;
    } catch (_) {
      return null;
    }
  }

  /// Keeps the app alive while something downloads; shows [text] as a notification.
  static Future<void> keepAwake(String text, int percent) => _tell('keepAwake', {'text': text, 'percent': percent});
  static Future<void> letSleep() => _tell('letSleep', null);

  static Future<void> _tell(String method, Object? args) async {
    try {
      await _channel.invokeMethod<void>(method, args);
    } catch (_) {
      // Then downloads only run while the app is open.
    }
  }
}

/// The quality a film starts in, set apart for wifi and mobile data.
class QualityPrefs {
  static const _wifi = 'video_quality_wifi', _mobile = 'video_quality_mobile';
  static String get wifi => api.prefs.getString(_wifi) ?? 'original';
  static String get mobile => api.prefs.getString(_mobile) ?? 'original';
  static Future<void> setWifi(String q) => api.prefs.setString(_wifi, q);
  static Future<void> setMobile(String q) => api.prefs.setString(_mobile, q);

  static Future<String> current() async => !Device.isTv && (await Phone.onWifi()) == false ? mobile : wifi;
}
