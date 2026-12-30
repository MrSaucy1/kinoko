import 'dart:async';
import 'dart:math' as math;

import 'package:audio_service/audio_service.dart';
import 'package:flutter/material.dart';
import 'package:flutter/physics.dart';
import 'package:flutter/semantics.dart' show CustomSemanticsAction;
import 'package:just_audio/just_audio.dart' show LoopMode;
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';

import '../data/models.dart';
import '../data/source.dart';
import '../player/handler.dart';
import '../player/queue.dart';
import '../widgets/common.dart';
import '../widgets/cover.dart';
import '../widgets/menu.dart';
import 'collection.dart';
import 'devices.dart';
import 'lyrics.dart';
import 'shell.dart';

/// The big player: cover, title, seek bar, transport, and the way to devices, words and queue.
/// The shell opens and closes it under a finger; [content] is how much of it shows meanwhile.
class PlayerScreen extends StatefulWidget {
  final VoidCallback? onClose;
  final Animation<double> content;
  final Key? coverKey;

  /// False while the shell lets the cover fly.
  final bool coverVisible;

  /// How much room the buttons take at the bottom, for messages above them.
  final ValueChanged<double>? onControls;
  const PlayerScreen({super.key, this.onClose, this.content = const AlwaysStoppedAnimation(1), this.coverKey, this.coverVisible = true, this.onControls});
  @override
  State<PlayerScreen> createState() => _PlayerScreenState();
}

class _PlayerScreenState extends State<PlayerScreen> {
  final _stage = GlobalKey<_StageState>();

  void _close() => widget.onClose == null ? Navigator.maybePop(context) : widget.onClose!();

  @override
  Widget build(BuildContext context) {
    return Material(
      color: K.bg,
      child: Semantics(
        scopesRoute: true,
        namesRoute: true,
        explicitChildNodes: true,
        label: 'Speler',
        child: StreamBuilder<MediaItem?>(
          stream: audio.mediaItem,
          initialData: audio.mediaItem.value,
          builder: (context, snap) {
            final t = Track.ofItem(snap.data);
            if (t == null) return SafeArea(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [_closeButton(), const KEmpty('Er speelt niets', 'Kies een nummer, dan zie je het hier.')]));
            final at = audio.currentIndex, place = at == null ? t.id : audio.entries[at].uid;
            return GestureDetector(
              onHorizontalDragStart: (_) => _stage.currentState?.grab(),
              onHorizontalDragUpdate: (d) => _stage.currentState?.drag(d.delta.dx),
              onHorizontalDragEnd: (d) => _stage.currentState?.letGo(d.velocity.pixelsPerSecond.dx),
              child: Stack(children: [
                Positioned.fill(
                  child: CoverTint(t.cover, builder: (_, c) => TintLayer(BoxDecoration(gradient: LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, stops: const [0, .45, .9], colors: [coverTint(c, KTint.player), coverTint(c, KTint.album), K.bg])))),
                ),
                SafeArea(child: Column(children: [_top(t), Expanded(child: LayoutBuilder(builder: (context, box) => _body(context, box, t, place)))])),
              ]),
            );
          },
        ),
      ),
    );
  }

  Widget _closeButton() => IconButton(tooltip: 'Sluiten', color: K.text, icon: const Icon(Icons.keyboard_arrow_down_rounded, size: 32), onPressed: _close);

  Widget _top(Track t) => FadeTransition(
        opacity: widget.content,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(8, 4, 8, 0),
          child: Row(children: [
            _closeButton(),
            Expanded(
              child: ListenableBuilder(listenable: NowFrom.instance, builder: (_, __) => Text(NowFrom.instance.label, textAlign: TextAlign.center, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.label.copyWith(fontSize: 14))),
            ),
            IconButton(tooltip: 'Meer', color: K.text, icon: const Icon(Icons.more_horiz_rounded), onPressed: () => trackMenu(context, t)),
          ]),
        ),
      );

  Widget _body(BuildContext context, BoxConstraints box, Track t, int place) {
    final side = box.maxWidth > box.maxHeight * 1.2;
    Widget stage(double w, double h) => _Stage(key: _stage, track: t, place: place, width: w, size: math.max(96, math.min(math.min(w - 48, h - 24), 560)), coverKey: widget.coverKey, visible: widget.coverVisible);
    final controls = FadeTransition(opacity: widget.content, child: Padding(padding: const EdgeInsets.fromLTRB(24, 0, 24, 8), child: _Controls(t)));
    // On its side: the cover next to the buttons.
    if (side) {
      widget.onControls?.call(0);
      final w = box.maxWidth * .4;
      return Row(children: [
        ClipRect(child: SizedBox(width: w, height: box.maxHeight, child: stage(w, box.maxHeight))),
        Expanded(child: Center(child: SingleChildScrollView(physics: const ClampingScrollPhysics(), child: controls))),
      ]);
    }
    // The buttons get the room they need, the cover what is left.
    return CustomScrollView(physics: const ClampingScrollPhysics(), slivers: [
      SliverFillRemaining(
        hasScrollBody: false,
        child: Column(children: [
          Expanded(child: ConstrainedBox(constraints: const BoxConstraints(minHeight: 144), child: _Filling(child: LayoutBuilder(builder: (_, gap) => stage(gap.maxWidth, gap.maxHeight))))),
          Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 608),
              child: MeasuredHeight(onChange: (h) => widget.onControls?.call(h + 12 + MediaQuery.paddingOf(context).bottom), child: controls),
            ),
          ),
        ]),
      ),
    ]);
  }
}

/// Takes the space that is left over without asking for any: what is in it depends on that space.
class _Filling extends StatelessWidget {
  final Widget child;
  const _Filling({required this.child});
  @override
  Widget build(BuildContext context) => CustomSingleChildLayout(delegate: _Fill(), child: child);
}

class _Fill extends SingleChildLayoutDelegate {
  @override
  Size getSize(BoxConstraints constraints) => Size(constraints.maxWidth, constraints.minHeight);
  @override
  BoxConstraints getConstraintsForChild(BoxConstraints constraints) => BoxConstraints.tight(getSize(constraints));
  @override
  bool shouldRelayout(_Fill old) => false;
}

/// The cover, that slides away for the one next to it.
class _Stage extends StatefulWidget {
  final Track track;

  /// The number of its place in the queue: the same song can be in there twice.
  final int place;
  final double width, size;
  final Key? coverKey;
  final bool visible;
  const _Stage({super.key, required this.track, required this.place, required this.width, required this.size, this.coverKey, required this.visible});
  @override
  State<_Stage> createState() => _StageState();
}

class _StageState extends State<_Stage> with SingleTickerProviderStateMixin {
  late final _x = AnimationController.unbounded(vsync: this, value: 0);
  bool _swiped = false; // the next change has already been seen
  bool _instant = false;
  double _drag = 0;

  @override
  void initState() {
    super.initState();
    _fetch();
  }

  /// The covers on both sides, so they are there when a finger pulls at them.
  void _fetch() {
    for (final d in const [1, -1]) {
      final url = api.abs(neighbour(d)?.cover);
      if (url != null) unawaited(CoverCache.get(url));
    }
  }

  @override
  void didUpdateWidget(_Stage old) {
    super.didUpdateWidget(old);
    if (old.place == widget.place) return;
    _instant = _swiped;
    _swiped = false;
    // Also when the song ended by itself under the finger: what is on screen is what plays.
    _x.value = 0;
    _drag = 0;
    _fetch();
  }

  @override
  void dispose() {
    _x.dispose();
    super.dispose();
  }

  void grab() {
    if (_swiped) return;
    _x.stop();
    _drag = _x.value;
  }

  void drag(double dx) {
    if (_swiped) return;
    _drag += dx;
    _x.value = neighbour(_drag < 0 ? 1 : -1) == null ? _drag * .25 : _drag;
  }

  Future<void> letGo(double speed) async {
    if (_swiped) return;
    final w = widget.width, d = (_drag.abs() > 1 ? _drag : speed) < 0 ? 1 : -1, there = neighbour(d) != null;
    final far = _drag.abs() > w * .28 || speed.abs() > 600 && (speed < 0) == (d == 1);
    if (!there || !far) return _to(0, speed, KMotion.backAgain);
    _swiped = true;
    final was = widget.place;
    await _to(-d * w, speed, KMotion.nextCover);
    if (!mounted || widget.place != was) return;
    try {
      await step(d);
    } catch (_) {
      // Reported by the player itself.
    }
    // Nothing else came: back to what plays.
    await Future<void>.delayed(const Duration(milliseconds: 300));
    if (mounted && _swiped) {
      _swiped = false;
      unawaited(_to(0, 0, KMotion.backAgain));
    }
  }

  Future<void> _to(double to, double speed, SpringDescription spring) async {
    if (Motion.of(context) == MotionLevel.off) {
      _x.value = to;
      return;
    }
    try {
      await _x.animateWith(SpringSimulation(spring, _x.value, to, speed, tolerance: const Tolerance(distance: .5, velocity: 5), snapToEnd: true)).orCancel;
    } on TickerCanceled {
      // Another finger, or another song.
    }
  }

  Widget _cover(Track t) => Cover(t.cover, size: widget.size, from: 44);

  @override
  Widget build(BuildContext context) => Semantics(
        image: true,
        label: 'Hoes van ${widget.track.album}',
        child: AnimatedBuilder(
          animation: _x,
          child: Visibility.maintain(
            visible: widget.visible,
            child: SizedBox.square(key: widget.coverKey, dimension: widget.size, child: Dissolve(id: '${widget.track.cover}', instant: _instant, child: _cover(widget.track))),
          ),
          builder: (_, child) {
            final x = _x.value, d = x < 0 ? 1 : -1, next = x == 0 ? null : neighbour(d);
            return Stack(alignment: Alignment.center, children: [
              Transform.translate(offset: Offset(x, 0), child: child),
              if (next != null) Transform.translate(offset: Offset(x + d * widget.width, 0), child: _cover(next)),
            ]);
          },
        ),
      );
}

class _Controls extends StatefulWidget {
  final Track track;
  const _Controls(this.track);
  @override
  State<_Controls> createState() => _ControlsState();
}

class _ControlsState extends State<_Controls> {
  double? _drag;

  Widget _title(BuildContext context, Track t) => Row(children: [
        Expanded(
          child: AnimatedSwitcher(
            duration: K.dur(context, KMotion.base),
            layoutBuilder: (now, old) => Stack(alignment: Alignment.centerLeft, children: [...old, if (now != null) now]),
            child: Semantics(
              key: ValueKey(t.id),
              button: t.artistId > 0,
              hint: t.artistId > 0 ? 'Naar artiest' : null,
              child: Tappable(
                onTap: t.artistId <= 0 ? null : () => openPage(context, ArtistScreen(t.artistId)),
                pressScale: .99,
                child: SizedBox(
                  width: double.infinity,
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(t.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.page.copyWith(fontSize: 24, height: 1.25, fontVariations: const [FontVariation('wdth', 90)])),
                    Text(t.artist, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: K.onImage, fontSize: 16, height: 1.4)),
                  ]),
                ),
              ),
            ),
          ),
        ),
        const SizedBox(width: 8),
        LikeButton(t.id, size: 28, color: K.onImage),
      ]);

  Widget _seek(Track t) => StreamBuilder<Duration>(
        stream: audio.positionStream,
        builder: (_, pos) {
          final total = t.duration > 0 ? t.duration : (audio.mediaItem.value?.duration?.inMilliseconds ?? 0) / 1000, max = total > 0 ? total : 1.0;
          final at = (_drag ?? (pos.data ?? audio.position).inMilliseconds / 1000).clamp(0.0, max).toDouble();
          const time = TextStyle(color: K.onImage, fontSize: 13, fontFeatures: K.digits);
          return Column(children: [
            SliderTheme(
              data: SliderTheme.of(context).copyWith(trackHeight: 4, activeTrackColor: Colors.white, inactiveTrackColor: const Color(0x4DFFFFFF), thumbColor: Colors.white, thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 7), overlayColor: const Color(0x1FFFFFFF)),
              child: SizedBox(
                height: K.touch,
                child: Slider(
                  padding: EdgeInsets.zero,
                  value: at,
                  max: max,
                  semanticFormatterCallback: (v) => '${fmtTime(v)} van ${fmtTime(total)}',
                  onChanged: (v) => setState(() => _drag = v),
                  onChangeEnd: (v) {
                    audio.seek(Duration(milliseconds: (v * 1000).round()));
                    setState(() => _drag = null);
                  },
                ),
              ),
            ),
            Transform.translate(offset: const Offset(0, -8), child: ExcludeSemantics(child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [Text(fmtTime(at), style: time), Text('-${fmtTime(math.max(0, total - at))}', style: time)]))),
          ]);
        },
      );

  Widget _transport() => StreamBuilder<PlaybackState>(
        stream: audio.playbackState,
        builder: (_, s) {
          final state = s.data ?? audio.playbackState.value, playing = state.playing, loop = audio.loopMode;
          final busy = state.processingState == AudioProcessingState.loading || state.processingState == AudioProcessingState.buffering;
          return Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
            _Toggle(Icons.shuffle_rounded, 'Door elkaar', audio.shuffling, () => audio.setShuffleMode(audio.shuffling ? AudioServiceShuffleMode.none : AudioServiceShuffleMode.all)),
            IconButton(tooltip: 'Vorige', color: K.text, iconSize: 36, padding: const EdgeInsets.all(6), icon: const Icon(Icons.skip_previous_rounded), onPressed: audio.skipToPrevious),
            Semantics(
              button: true,
              label: playing ? 'Pauzeren' : 'Afspelen',
              child: Tooltip(
                message: playing ? 'Pauzeren' : 'Afspelen',
                excludeFromSemantics: true,
                child: Tappable(
                  radius: 34,
                  pressScale: .93,
                  onTap: playing ? audio.pause : audio.play,
                  child: Container(
                    width: 68,
                    height: 68,
                    alignment: Alignment.center,
                    decoration: const BoxDecoration(shape: BoxShape.circle, color: Colors.white),
                    child: Stack(alignment: Alignment.center, children: [PlayPause(playing, size: 40, color: Colors.black), if (busy) _Busy(key: ValueKey(playing))]),
                  ),
                ),
              ),
            ),
            IconButton(tooltip: 'Volgende', color: K.text, iconSize: 36, padding: const EdgeInsets.all(6), icon: const Icon(Icons.skip_next_rounded), onPressed: audio.skipToNext),
            _Toggle(loop == LoopMode.one ? Icons.repeat_one_rounded : Icons.repeat_rounded, switch (loop) { LoopMode.off => 'Herhalen', LoopMode.all => 'Herhalen: alles', LoopMode.one => 'Herhalen: dit nummer' }, loop != LoopMode.off,
                () => audio.setRepeatMode(switch (loop) { LoopMode.off => AudioServiceRepeatMode.all, LoopMode.all => AudioServiceRepeatMode.one, LoopMode.one => AudioServiceRepeatMode.none })),
          ]);
        },
      );

  Widget _bottom(BuildContext context) => Row(children: [
        Expanded(
          child: Align(
            alignment: Alignment.centerLeft,
            child: ValueListenableBuilder<Json?>(
              valueListenable: castingTo,
              builder: (_, cast, __) => Semantics(
                button: true,
                child: Tappable(
                  onTap: () => showDevices(context),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(minHeight: K.touch, minWidth: K.touch),
                    child: Row(mainAxisSize: MainAxisSize.min, children: [
                      Icon(cast == null ? Icons.speaker_group_outlined : Icons.cast_connected_rounded, size: 22, color: cast == null ? K.onImage : K.orchid, semanticLabel: 'Apparaten'),
                      const SizedBox(width: 8),
                      Flexible(child: Text(cast == null ? 'Dit apparaat' : '${cast['device']}', maxLines: 1, overflow: TextOverflow.ellipsis, style: small.copyWith(color: cast == null ? K.onImage : K.orchid))),
                    ]),
                  ),
                ),
              ),
            ),
          ),
        ),
        IconButton(tooltip: 'Songtekst', icon: const Icon(Icons.lyrics_outlined, color: K.onImage), onPressed: () => showLyrics(context)),
        IconButton(tooltip: 'Wachtrij', icon: const Icon(Icons.queue_music_rounded, color: K.onImage), onPressed: () => showQueue(context)),
      ]);

  @override
  Widget build(BuildContext context) => Column(mainAxisSize: MainAxisSize.min, children: [
        _title(context, widget.track),
        const SizedBox(height: 4),
        _seek(widget.track),
        // What is wrong, in the place where you look when the music stops.
        ValueListenableBuilder<String?>(
          valueListenable: audio.problem,
          builder: (_, p, __) => p == null
              ? const SizedBox.shrink()
              : Semantics(
                  liveRegion: true,
                  child: Container(
                    margin: const EdgeInsets.only(bottom: 8),
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                    decoration: BoxDecoration(color: K.surface, borderRadius: BorderRadius.circular(K.rControl)),
                    child: Row(children: [const Icon(Icons.cloud_off_rounded, size: 20, color: K.bad), const SizedBox(width: 8), Expanded(child: Text(p, style: small.copyWith(color: K.text)))]),
                  ),
                ),
        ),
        _transport(),
        const SizedBox(height: 8),
        _bottom(context),
      ]);
}

/// A ring around the play button when loading takes longer than a moment.
class _Busy extends StatefulWidget {
  const _Busy({super.key});
  @override
  State<_Busy> createState() => _BusyState();
}

class _BusyState extends State<_Busy> {
  bool _show = false;
  late final Timer _wait = Timer(const Duration(milliseconds: 500), () => setState(() => _show = true));

  @override
  void initState() {
    super.initState();
    _wait;
  }

  @override
  void dispose() {
    _wait.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => _show ? const SizedBox(width: 60, height: 60, child: CircularProgressIndicator(strokeWidth: 3, color: K.violet, semanticsLabel: 'Laden')) : const SizedBox.shrink();
}

/// On or off: purple with a dot under it, so it is not only a colour.
class _Toggle extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool on;
  final VoidCallback onTap;
  const _Toggle(this.icon, this.label, this.on, this.onTap);
  @override
  Widget build(BuildContext context) => Semantics(
        toggled: on,
        child: IconButton(
          tooltip: label,
          onPressed: onTap,
          icon: Stack(clipBehavior: Clip.none, alignment: Alignment.center, children: [
            Icon(icon, color: on ? K.orchid : K.onImage),
            if (on) const Positioned(bottom: -7, child: SizedBox(width: 4, height: 4, child: DecoratedBox(decoration: BoxDecoration(color: K.orchid, shape: BoxShape.circle)))),
          ]),
        ),
      );
}

/// A sheet over nearly the whole screen, with messages of its own: those of the page are behind it.
Future<void> showTallSheet(BuildContext context, {Color color = K.surface, required WidgetBuilder builder}) => showModalBottomSheet<void>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      sheetAnimationStyle: AnimationStyle(duration: K.dur(context, const Duration(milliseconds: 340)), reverseDuration: K.dur(context, const Duration(milliseconds: 240)), curve: KMotion.soft, reverseCurve: KMotion.ease),
      constraints: const BoxConstraints(maxWidth: 640),
      builder: (ctx) => SizedBox(
        height: MediaQuery.sizeOf(ctx).height * .86,
        child: ClipRRect(borderRadius: const BorderRadius.vertical(top: Radius.circular(K.rSheet)), child: ScaffoldMessenger(child: Scaffold(backgroundColor: color, body: Builder(builder: builder)))),
      ),
    );

/// The top of a tall sheet: a handle, a heading and a way out without swiping.
class SheetTop extends StatelessWidget {
  final String title, sub;
  const SheetTop(this.title, {super.key, this.sub = ''});
  @override
  Widget build(BuildContext context) => Column(mainAxisSize: MainAxisSize.min, children: [
        const Padding(padding: EdgeInsets.only(top: 8, bottom: 4), child: SizedBox(width: 40, height: 4, child: DecoratedBox(decoration: BoxDecoration(color: K.muted, borderRadius: BorderRadius.all(Radius.circular(2)))))),
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 0, 8, 4),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Semantics(header: true, child: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.heading.copyWith(fontSize: 20))),
                if (sub.isNotEmpty) Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis, style: small.copyWith(color: K.onImage)),
              ]),
            ),
            IconButton(tooltip: 'Sluiten', color: K.text, icon: const Icon(Icons.close_rounded), onPressed: () => Navigator.maybePop(context)),
          ]),
        ),
      ]);
}

/// The queue: tap to jump, drag to reorder, swipe to remove.
void showQueue(BuildContext context) => showTallSheet(context, builder: (_) => const _Queue());

class _Queue extends StatefulWidget {
  const _Queue();
  @override
  State<_Queue> createState() => _QueueState();
}

class _QueueState extends State<_Queue> {
  ScrollController? _scroll;

  /// Every row is as high as this, so the list can open at the song that plays.
  double _row(BuildContext context) => math.max(60, 14 + MediaQuery.textScalerOf(context).scale(15) * 1.4 + MediaQuery.textScalerOf(context).scale(14) * 1.35);

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _scroll ??= ScrollController(initialScrollOffset: math.max(0, (audio.currentIndex ?? 0) - 1) * _row(context));
  }

  @override
  void dispose() {
    _scroll?.dispose();
    super.dispose();
  }

  Future<void> _remove(QueueEntry e) async {
    final at = audio.entries.indexOf(e);
    if (at < 0) return;
    await attempt(context, () => audio.removeQueueItemAt(at), done: '${e.track.title} is uit de wachtrij', undo: () async {
      final before = {for (final x in audio.entries) x.uid};
      await audio.addToQueue([e.track]);
      final all = audio.entries, back = all.indexWhere((x) => !before.contains(x.uid));
      if (back >= 0) await audio.moveQueueItem(back, math.min(at, all.length - 1));
    });
  }

  @override
  Widget build(BuildContext context) => StreamBuilder<List<MediaItem>>(
        stream: audio.queue,
        builder: (context, _) => StreamBuilder<MediaItem?>(
          stream: audio.mediaItem,
          builder: (context, _) {
            final entries = audio.entries, cur = audio.currentIndex ?? -1, height = _row(context);
            return Column(children: [
              SheetTop('Wachtrij', sub: entries.isEmpty ? '' : '${cur + 1} van ${songs(entries.length)}'),
              Expanded(
                child: entries.isEmpty
                    ? const KEmpty('De wachtrij is leeg', 'Kies een nummer, album of playlist.')
                    : ReorderableListView.builder(
                        scrollController: _scroll,
                        padding: EdgeInsets.only(bottom: 24 + MediaQuery.paddingOf(context).bottom),
                        buildDefaultDragHandles: false,
                        itemExtent: height,
                        itemCount: entries.length,
                        onReorderItem: (from, to) => audio.moveQueueItem(from, to),
                        proxyDecorator: (child, _, __) => Material(color: K.surface3, borderRadius: BorderRadius.circular(K.rControl), child: child),
                        itemBuilder: (context, i) {
                          final e = entries[i];
                          return SwipeAway(
                            key: ValueKey('q-${e.uid}'),
                            enabled: i != cur,
                            onGone: () => _remove(e),
                            child: Semantics(
                              customSemanticsActions: {if (i != cur) const CustomSemanticsAction(label: 'Uit de wachtrij halen'): () => _remove(e)},
                              child: DragRow(e.track, i, current: i == cur, onTap: () => audio.skipToQueueItem(audio.entries.indexOf(e)), onMove: (d) => i + d < 0 || i + d >= entries.length ? null : audio.moveQueueItem(i, i + d)),
                            ),
                          );
                        },
                      ),
              ),
            ]);
          },
        ),
      );
}
