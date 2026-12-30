import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/scheduler.dart';
import 'package:flutter/widgets.dart';

import 'api.dart';

/// How long things take and how they move. Movement answers what the viewer does; nothing moves by itself.
/// What appears may spring, what goes away uses [ease]. Always with `K.dur(context, …)`.
abstract final class KMotion {
  static const press = Duration(milliseconds: 80);
  static const fast = Duration(milliseconds: 120); // colour, small things
  static const base = Duration(milliseconds: 200); // switch, the line under a tab, the player's buttons
  static const wide = Duration(milliseconds: 320); // a sheet, rows on a tv
  static const hero = Duration(milliseconds: 360); // a picture that grows along; the longest there is
  static const tint = Duration(milliseconds: 400); // only for pictures and colours that dissolve

  static const Curve ease = Cubic(.2, 0, 0, 1);
  static const Curve spring = KSpring(620, .68, .25);
  static const Curve soft = KSpring(330, .86, .36);
  static const Curve loose = KSpring(900, .45, .25); // only the small "downloaded" icon

  /// For what a finger lets go of; the speed of the finger goes along.
  static final openClose = SpringDescription.withDampingRatio(mass: 1, stiffness: 300, ratio: .92);
  static final backAgain = SpringDescription.withDampingRatio(mass: 1, stiffness: 330, ratio: .9);
  static final nextCover = SpringDescription.withDampingRatio(mass: 1, stiffness: 420, ratio: 1);
}

/// A spring of mass 1, sampled over a fixed time.
class KSpring extends Curve {
  final double stiffness, ratio, seconds;
  const KSpring(this.stiffness, this.ratio, this.seconds);

  @override
  double transformInternal(double t) {
    final w = math.sqrt(stiffness), d = w * math.sqrt(1 - ratio * ratio), s = t * seconds;
    final x = 1 - math.exp(-ratio * w * s) * (math.cos(d * s) + ratio * w / d * math.sin(d * s));
    return 1 + (x - 1) * math.min(1, (1 - t) * 24 / 9); // the rest dies out, so the end does not jump
  }
}

/// What the viewer asked for: automatic measures whether this device keeps up.
enum MotionChoice { auto, full, simple, off }

/// What that comes down to now.
enum MotionLevel { full, simple, off }

/// Decides how much moves. The system's own "less motion" always wins.
class Motion extends ChangeNotifier {
  Motion._();
  static final instance = Motion._();
  static const _choice = 'motion', _measured = 'motion_measured';

  /// How many moving frames decide, how slow a frame is too slow, and how many of those are too many.
  static const frames = 240, slowFrame = Duration(milliseconds: 24), slowShare = .2;

  MotionChoice _wanted = MotionChoice.auto;
  bool _slow = false, _done = false, _listening = false;
  String _version = '';
  int _seen = 0, _late = 0;
  final _moving = <int>{}; // numbers of frames in which something moved

  MotionChoice get choice => _wanted;
  MotionLevel get level => switch (_wanted) {
        MotionChoice.off => MotionLevel.off,
        MotionChoice.simple => MotionLevel.simple,
        MotionChoice.full => MotionLevel.full,
        MotionChoice.auto => _slow ? MotionLevel.simple : MotionLevel.full,
      };

  static MotionLevel of(BuildContext context) {
    if (MediaQuery.maybeDisableAnimationsOf(context) ?? false) return MotionLevel.off;
    return (context.dependOnInheritedWidgetOfExactType<MotionScope>()?.notifier ?? instance).level;
  }

  static bool simple(BuildContext context) => of(context) != MotionLevel.full;

  /// Reads the choice and, once per [version] of the app, measures how this device does.
  void start(String version) {
    _version = version;
    _wanted = MotionChoice.values.asNameMap()[api.prefs.getString(_choice)] ?? MotionChoice.auto;
    final known = (api.prefs.getString(_measured) ?? '').split('|');
    _done = known.length == 2 && known.first == version;
    _slow = _done && known.last == 'slow';
    _seen = _late = 0;
    if (!_done && !_listening) {
      _listening = true;
      SchedulerBinding.instance
        ..addPersistentFrameCallback((_) => _mark())
        ..addTimingsCallback(_timings);
    }
    notifyListeners();
  }

  void choose(MotionChoice c) {
    _wanted = c;
    unawaited(api.prefs.setString(_choice, c.name));
    notifyListeners();
  }

  void _mark() {
    if (_done || SchedulerBinding.instance.transientCallbackCount == 0) return;
    if (_moving.length > 600) _moving.clear(); // no timings on this platform
    _moving.add(SchedulerBinding.instance.platformDispatcher.frameData.frameNumber);
  }

  void _timings(List<FrameTiming> list) {
    for (final t in list) {
      if (_moving.remove(t.frameNumber)) record(t.totalSpan);
    }
    if (_done) {
      _listening = false;
      SchedulerBinding.instance.removeTimingsCallback(_timings);
    }
  }

  /// One frame in which something moved.
  @visibleForTesting
  void record(Duration span) {
    if (_done) return;
    if (_seen < frames) {
      _seen++;
      if (span > slowFrame) _late++;
    }
    // Never halfway a movement.
    if (_seen < frames || SchedulerBinding.instance.transientCallbackCount > 0) return;
    _done = true;
    _slow = _late > frames * slowShare;
    unawaited(api.prefs.setString(_measured, '$_version|${_slow ? 'slow' : 'fine'}'));
    notifyListeners();
  }
}

/// Around the app, so everything follows when the choice or the measurement changes.
class MotionScope extends InheritedNotifier<Motion> {
  MotionScope({super.key, required super.child}) : super(notifier: Motion.instance);
}

/// Lets the [KEnter]s below it come in one after the other, the first time [id] is shown.
class KEntrance extends StatefulWidget {
  /// Null: every time this is built anew.
  final String? id;
  final double from;
  final Duration each, step, wait;
  final int most;
  final Widget child;

  /// The cards of a row.
  const KEntrance({super.key, required this.id, required this.child, this.from = 18, this.each = const Duration(milliseconds: 280), this.step = const Duration(milliseconds: 28), this.wait = Duration.zero, this.most = 9});

  /// The lines of a page.
  const KEntrance.page({super.key, required this.child}) : id = null, from = 14, each = const Duration(milliseconds: 240), step = const Duration(milliseconds: 35), wait = const Duration(milliseconds: 90), most = 8;

  static final _shown = <String>{};

  /// After signing out: the next one sees it all for the first time.
  static void forget() => _shown.clear();

  @override
  State<KEntrance> createState() => _KEntranceState();
}

class _KEntranceState extends State<KEntrance> with SingleTickerProviderStateMixin {
  late final AnimationController _time = AnimationController(vsync: this, duration: widget.wait + widget.each + widget.step * widget.most);
  bool _asked = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_asked) return;
    _asked = true;
    final fresh = widget.id == null || KEntrance._shown.add(widget.id!);
    if (fresh && Motion.of(context) == MotionLevel.full) {
      _time.forward();
    } else {
      _time.value = 1;
    }
  }

  @override
  void dispose() {
    _time.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => _Entrance(this, child: widget.child);
}

class _Entrance extends InheritedWidget {
  final _KEntranceState state;
  const _Entrance(this.state, {required super.child});
  @override
  bool updateShouldNotify(_Entrance old) => false;
}

/// One part of a [KEntrance]: comes up a little while it appears.
class KEnter extends StatelessWidget {
  final int index;
  final Widget child;
  const KEnter(this.index, {super.key, required this.child});

  @override
  Widget build(BuildContext context) {
    final e = context.getInheritedWidgetOfExactType<_Entrance>()?.state;
    if (e == null) return child;
    final w = e.widget, all = e._time.duration!.inMicroseconds;
    final begin = (w.wait + w.step * math.min(index, w.most)).inMicroseconds / all;
    final at = e._time.drive(CurveTween(curve: Interval(begin, math.min(1, begin + w.each.inMicroseconds / all), curve: KMotion.ease)));
    return FadeTransition(
      opacity: at,
      child: AnimatedBuilder(animation: at, builder: (_, child) => Transform.translate(offset: Offset(0, w.from * (1 - at.value)), child: child), child: child),
    );
  }
}
