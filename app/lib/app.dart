import 'dart:async';

import 'package:app_links/app_links.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:media_kit/media_kit.dart';

import 'core/api.dart';
import 'core/theme.dart';
import 'screens/detail.dart';
import 'screens/shell.dart';
import 'screens/onboarding.dart';
import 'screens/profile.dart';
import 'screens/player.dart';
import 'services/account.dart';
import 'services/downloads.dart';
import 'services/events.dart';
import 'services/home_rows.dart';
import 'services/orientation.dart';
import 'services/live_tv.dart';
import 'services/progress.dart';
import 'widgets/tv.dart';

/// Shared entry point; `main.dart` (phone) and `main_tv.dart` (TV) call this.
Future<void> runKinoko({required bool tv}) async {
  WidgetsFlutterBinding.ensureInitialized();
  MediaKit.ensureInitialized();
  Device.isTv = tv;
  await api.load();
  Motion.instance.start(await _version());
  if (tv) {
    PaintingBinding.instance.imageCache.maximumSizeBytes = 80 << 20; // these boxes have little memory
  } else {
    await Downloads.instance.load();
    await leavePlayerOrientation();
  }
  SystemChrome.setSystemUIOverlayStyle(SystemUiOverlayStyle(statusBarColor: Colors.transparent, systemNavigationBarColor: tv ? K.bg : K.surface, statusBarIconBrightness: Brightness.light));
  runApp(const KinokoApp());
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

class KinokoApp extends StatefulWidget {
  const KinokoApp({super.key});
  @override
  State<KinokoApp> createState() => _KinokoAppState();
}

class _KinokoAppState extends State<KinokoApp> with WidgetsBindingObserver {
  StreamSubscription<Uri>? _links;
  StreamSubscription<Json>? _events;
  final _messenger = GlobalKey<ScaffoldMessengerState>();

  /// "Paused on another device": offer to pick it up here.
  void _onEvent(Json m) {
    if (m['t'] == 'hello') {
      _catchUp(); // the server can be reached (again)
      return;
    }
    if (m['t'] == 'request') {
      final title = m['title'], note = (m['note'] ?? '').toString();
      final text = switch (m['status']) {
        'available' => '$title staat nu in de bibliotheek',
        'approved' => 'Je verzoek voor $title is goedgekeurd',
        'declined' => 'Je verzoek voor $title is afgewezen${note.isEmpty ? '' : ': $note'}',
        _ => 'Je verzoek voor $title is bijgewerkt',
      };
      _messenger.currentState?.showSnackBar(SnackBar(content: Text(text)));
      return;
    }
    if (m['t'] != 'resume' || PlayerScreen.open > 0) return;
    final ctx = _navigator.currentContext;
    if (ctx == null || !api.signedIn) return;
    final where = (m['episodeId'] ?? 0) != 0 ? ', S${m['season']} A${m['episode']}' : '';
    _messenger.currentState
      ?..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(
        duration: const Duration(seconds: 20),
        content: Text('Gepauzeerd op een ander apparaat: ${m['title']}$where'),
        action: SnackBarAction(
          label: 'Verder kijken',
          onPressed: () {
            final c = _navigator.currentContext;
            if (c == null) return;
            final ep = (m['episodeId'] as num?)?.toInt() ?? 0;
            openPlayer(c, PlayRequest(titleId: (m['titleId'] as num).toInt(), episodeId: ep == 0 ? null : ep, season: (m['season'] as num?)?.toInt(), resume: (m['position'] as num?)?.toDouble()));
          },
        ),
      ));
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    api.addListener(_onSession);
    _signedIn = api.signedIn;
    ServerEvents.instance.sync();
    _events = ServerEvents.instance.stream.listen(_onEvent);
    // kinoko://w/CODE — an invite opened from the web page or a chat message.
    try {
      _links = AppLinks().uriLinkStream.listen(_onLink, onError: (_) {});
    } catch (_) {
      // Deep links are a convenience; the app works without them.
    }
  }

  bool _signedIn = false;
  void _onSession() {
    ServerEvents.instance.sync();
    if (_signedIn && !api.signedIn) {
      KEntrance.forget();
      clearHomeRows(); // the next person need not see what this one watched
      // Pages on top belong to the session that ended; a download may play on.
      if (PlayerScreen.offline == 0) {
        WidgetsBinding.instance.addPostFrameCallback((_) => _navigator.currentState?.popUntil((r) => r.isFirst));
      }
    }
    _signedIn = api.signedIn;
  }

  Future<void> _catchUp() async {
    await Account.refresh();
    await Progress.instance.sync();
    await LiveTv.instance.refresh();
    if (!Device.isTv) Downloads.instance.nudge();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && api.signedIn) _catchUp();
  }

  void _onLink(Uri uri) {
    final code = uri.pathSegments.isNotEmpty ? uri.pathSegments.last : '';
    final ctx = _navigator.currentContext;
    // kinoko://title/ID — a card on the Android TV home screen.
    if (uri.host == 'title' && ctx != null && api.signedIn) {
      final id = int.tryParse(code);
      if (id != null) openDetail(ctx, id);
      return;
    }
    if (!RegExp(r'^[A-Za-z0-9]{6}$').hasMatch(code) || ctx == null || !api.signedIn) return;
    joinRoomDialog(ctx, code: code);
  }

  @override
  void dispose() {
    _links?.cancel();
    _events?.cancel();
    api.removeListener(_onSession);
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MotionScope(child: MaterialApp(
      title: 'Kinoko',
      navigatorKey: _navigator,
      scaffoldMessengerKey: _messenger,
      debugShowCheckedModeBanner: false,
      theme: K.theme(tv: Device.isTv),
      // TV remotes send "select"; map it to activate everywhere.
      shortcuts: {...WidgetsApp.defaultShortcuts, const SingleActivator(LogicalKeyboardKey.select): const ActivateIntent()},
      builder: (_, child) => TvKeys(child: child!),
      home: ListenableBuilder(
        listenable: api,
        builder: (context, _) => AnimatedSwitcher(
          duration: const Duration(milliseconds: 260),
          child: api.signedIn ? const Shell(key: ValueKey('shell')) : const OnboardingScreen(key: ValueKey('onboarding')),
        ),
      ),
    ));
  }
}
