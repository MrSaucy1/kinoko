import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import '../core/api.dart';

/// A phone holds the app upright; a tablet turns as it likes.
bool get _phoneSized {
  final view = WidgetsBinding.instance.platformDispatcher.views.firstOrNull;
  if (view == null || view.physicalSize.isEmpty) return true; // not known yet
  return view.physicalSize.shortestSide / view.devicePixelRatio < 600;
}

/// The film lies on its side and fills the screen.
void enterPlayerOrientation() {
  if (Device.isTv) return;
  SystemChrome.setPreferredOrientations([DeviceOrientation.landscapeLeft, DeviceOrientation.landscapeRight]);
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
}

Future<void> leavePlayerOrientation() async {
  if (Device.isTv) return;
  await SystemChrome.setPreferredOrientations(_phoneSized ? [DeviceOrientation.portraitUp] : const []);
  await SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
}
