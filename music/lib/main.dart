import 'package:audio_service/audio_service.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/events.dart';
import 'package:kinoko_core/sign_in.dart';
import 'package:kinoko_core/theme.dart';

import 'data/account.dart';
import 'data/downloads.dart';
import 'data/models.dart';
import 'data/source.dart';
import 'player/handler.dart';
import 'screens/devices.dart';
import 'screens/shell.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  Device.label = 'Kinoko Music';
  await api.load();
  await Account.instance.open();
  Motion.instance.start(await _version());
  // Wifi or mobile data decides the quality asked for, and whether downloads may run.
  bool wifi(List<ConnectivityResult> r) => r.contains(ConnectivityResult.wifi) || r.contains(ConnectivityResult.ethernet);
  try {
    Net.onWifi = wifi(await Connectivity().checkConnectivity());
    Connectivity().onConnectivityChanged.listen((r) {
      final was = Net.onWifi;
      Net.onWifi = wifi(r);
      Net.changed.value++;
      Account.instance.openDownloads();
      if (Net.onWifi != was || !r.contains(ConnectivityResult.none)) MusicDownloads.instance.retry();
    });
  } catch (_) {
    // Unknown network: behave as on wifi.
  }
  // Kinoko Connect: this app is a player the user's other devices can see and control.
  ServerEvents.instance.player = true;
  api.addListener(ServerEvents.instance.sync);
  ServerEvents.instance.sync();
  // The handler lives in a foreground service while music plays, so playback
  // continues when the app is in the background or its screen is closed.
  audio = await AudioService.init(
    builder: KinokoAudioHandler.new,
    config: const AudioServiceConfig(
      androidNotificationChannelId: 'nl.kinoko.music.playback',
      androidNotificationChannelName: 'Afspelen',
      androidNotificationOngoing: true,
      androidStopForegroundOnPause: true,
      // Android Auto: show albums and playlists as a grid of covers, tracks as a list.
      androidBrowsableRootExtras: {
        'android.media.browse.CONTENT_STYLE_SUPPORTED': true,
        'android.media.browse.CONTENT_STYLE_BROWSABLE_HINT': 2,
        'android.media.browse.CONTENT_STYLE_PLAYABLE_HINT': 1,
        'android.media.browse.SEARCH_SUPPORTED': true,
      },
    ),
  );
  // Another server or another person: stop, and forget what belonged to the previous one.
  Account.instance
    ..onLeave = _left
    ..onEnter = audio.restore
    ..onExpired = _expired;
  api.addListener(Account.instance.sync);
  if (api.signedIn) {
    audio.restore();
    MusicDownloads.instance.sync();
  }
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(statusBarColor: Colors.transparent, systemNavigationBarColor: K.surface, statusBarIconBrightness: Brightness.light));
  runApp(const KinokoMusicApp());
}

/// Another server or another person: nothing on the screens is theirs either.
Future<void> _left() {
  KEntrance.forget();
  NowFrom.instance.forget();
  castingTo.value = null;
  return audio.forget();
}

/// The version in pubspec.yaml; how a device keeps up is measured once for each.
Future<String> _version() async {
  try {
    return RegExp(r'^version:\s*(\S+)', multiLine: true).firstMatch(await rootBundle.loadString('pubspec.yaml'))![1]!;
  } catch (_) {
    return '?';
  }
}

final _navigator = GlobalKey<NavigatorState>();
final _messenger = GlobalKey<ScaffoldMessengerState>();

/// The sign-in screen is underneath; whatever was open on top of it goes away.
void _expired() {
  _navigator.currentState?.popUntil((r) => r.isFirst);
  _messenger.currentState?.showSnackBar(const SnackBar(content: Text('Je sessie is verlopen. Log opnieuw in.')));
}

class KinokoMusicApp extends StatelessWidget {
  const KinokoMusicApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MotionScope(
      child: MaterialApp(
        title: 'Kinoko Music',
        navigatorKey: _navigator,
        scaffoldMessengerKey: _messenger,
        debugShowCheckedModeBanner: false,
        theme: K.theme(tv: false),
        home: ListenableBuilder(
          listenable: api,
          builder: (context, _) => AnimatedSwitcher(
            duration: K.dur(context, KMotion.wide),
            child: api.signedIn ? const Shell(key: ValueKey('shell')) : const SignInScreen(key: ValueKey('signin'), subtitle: 'Music'),
          ),
        ),
      ),
    );
  }
}
