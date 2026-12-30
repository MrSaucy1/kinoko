import 'dart:math' as math;

import 'package:audio_service/audio_service.dart';
import 'package:flutter/material.dart';
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';

import '../data/downloads.dart';
import '../data/library.dart';
import '../data/models.dart';
import '../data/source.dart';
import '../player/handler.dart';
import '../screens/collection.dart';
import '../screens/shell.dart';
import 'cover.dart';
import 'menu.dart';

String fmtLong(num seconds) => seconds >= 3600 ? '${seconds ~/ 3600} u ${(seconds % 3600) ~/ 60} min' : '${(seconds / 60).round()} min';
String songs(int n) => n == 1 ? '1 nummer' : '$n nummers';

/// Second lines of text in this app.
const small = TextStyle(fontFamily: K.font, fontSize: 14, height: 1.35, color: K.muted);

/// Room at the end of a list, so the last row is not under the mini player.
double roomBelow(BuildContext context) => MediaQuery.paddingOf(context).bottom + 24;

/// Runs something that talks to the server and shows what went wrong, if anything.
/// [undo] takes back what [done] says has happened. Returns whether it worked.
Future<bool> attempt(BuildContext context, Future<void> Function() action, {String? done, Future<void> Function()? undo}) async {
  // Looked up first: the row that was tapped may be gone by the time the answer is there.
  final messenger = ScaffoldMessenger.maybeOf(context);
  void show(Object m, [Future<void> Function()? undo]) => say(messenger, m, undo);
  try {
    await action();
    if (done != null) show(done, undo);
    return true;
  } catch (e) {
    show(e is ApiException ? e : 'Er ging iets mis. Probeer het opnieuw.');
    return false;
  }
}

/// A message at the bottom, with "Ongedaan maken" when there is something to take back.
void say(ScaffoldMessengerState? messenger, Object message, [Future<void> Function()? undo]) {
  if (messenger == null || !messenger.mounted) return;
  messenger
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(
      content: Text(message.toString()),
      duration: const Duration(seconds: 5),
      persist: false,
      actionOverflowThreshold: .6, // the way back next to the message, also on a narrow phone
      action: undo == null
          ? null
          : SnackBarAction(
              label: 'Ongedaan maken',
              onPressed: () async {
                try {
                  await undo();
                } catch (e) {
                  say(messenger, e is ApiException ? e : 'Ongedaan maken is niet gelukt.');
                }
              }),
    ));
}

/// Asks before something is gone for good.
Future<bool> confirm(BuildContext context, String title, String text, String yes) => confirmDialog(context, title: title, text: text, ok: yes);

Future<String?> askName(BuildContext context, String title, {String initial = '', String ok = 'Opslaan'}) => askDialog(context, title: title, label: 'Naam', value: initial, ok: ok, maxLength: 80);

/// A page of the shell. The cover flies along while the rest appears.
class MusicRoute extends PageRouteBuilder<void> {
  MusicRoute(Widget page)
      : super(
          transitionDuration: const Duration(milliseconds: 340),
          reverseTransitionDuration: const Duration(milliseconds: 300),
          pageBuilder: (_, __, ___) => page,
          transitionsBuilder: (context, a, _, child) => Motion.of(context) == MotionLevel.off ? child : FadeTransition(opacity: a.drive(CurveTween(curve: const Interval(0, .55))), child: child),
        );
}

/// Opens a page inside the shell, with the mini player in reach. Anything on
/// top of the shell (the big player, lyrics) closes first.
void openPage(BuildContext context, Widget page) {
  final shell = shellNavigator.currentState;
  if (shell == null) {
    Navigator.of(context).push(MusicRoute(page));
    return;
  }
  Navigator.of(context, rootNavigator: true).popUntil((r) => r.isFirst);
  closePlayer();
  shell.push(MusicRoute(page));
}

/// The heading of a part of a page.
class SectionTitle extends StatelessWidget {
  final String text;
  final Widget? trailing;
  const SectionTitle(this.text, {super.key, this.trailing});
  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsets.fromLTRB(16, 24, trailing == null ? 16 : 8, 4),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 40),
          child: Row(children: [
            Expanded(child: Semantics(header: true, child: Text(text, style: K.heading.copyWith(fontSize: 20)))),
            if (trailing != null) trailing!,
          ]),
        ),
      );
}

/// Cards next to each other, that come in one after the other the first time.
class Shelf extends StatelessWidget {
  final String id;
  final int lines;
  final List<Widget> cards;
  const Shelf(this.id, this.cards, {super.key, this.lines = 1});
  @override
  Widget build(BuildContext context) => SizedBox(
        height: cardHeight(context, 148, lines),
        child: KEntrance(
          id: 'music-$id',
          child: ListView.separated(scrollDirection: Axis.horizontal, padding: const EdgeInsets.symmetric(horizontal: 16), itemCount: cards.length, separatorBuilder: (_, __) => const SizedBox(width: 12), itemBuilder: (_, i) => KEnter(i, child: cards[i])),
        ),
      );
}

/// Height of a [MusicCard] of the given width, whatever text size the user has set.
double cardHeight(BuildContext context, double width, [int lines = 1]) {
  final t = MediaQuery.textScalerOf(context);
  return (width + 8 + t.scale(15) * 1.4 + t.scale(14) * 1.35 * lines + 2).ceilToDouble();
}

/// Whether the music plays, for things that move along with it.
class PlayingBuilder extends StatefulWidget {
  final Widget Function(BuildContext, bool playing) builder;
  const PlayingBuilder({super.key, required this.builder});
  @override
  State<PlayingBuilder> createState() => _PlayingBuilderState();
}

class _PlayingBuilderState extends State<PlayingBuilder> {
  late final _playing = audio.playbackState.map((s) => s.playing).distinct();
  @override
  Widget build(BuildContext context) => StreamBuilder<bool>(stream: _playing, initialData: audio.playbackState.value.playing, builder: (c, s) => widget.builder(c, s.data ?? false));
}

/// Three bars that move while the music does; nothing runs when it is paused or out of sight.
class PlayingBars extends StatelessWidget {
  final double size;
  const PlayingBars({super.key, this.size = 18});
  @override
  Widget build(BuildContext context) => PlayingBuilder(
        builder: (_, on) => Semantics(label: on ? 'Speelt nu' : 'Gepauzeerd', child: _Bars(on, size)),
      );
}

class _Bars extends StatefulWidget {
  final bool on;
  final double size;
  const _Bars(this.on, this.size);
  @override
  State<_Bars> createState() => _BarsState();
}

class _BarsState extends State<_Bars> with SingleTickerProviderStateMixin {
  late final _c = AnimationController(vsync: this, duration: const Duration(seconds: 60));

  void _run() {
    final go = widget.on && Motion.of(context) != MotionLevel.off;
    if (go == _c.isAnimating) return;
    go ? _c.repeat(reverse: true) : _c.stop();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _run();
  }

  @override
  void didUpdateWidget(_Bars old) {
    super.didUpdateWidget(old);
    _run();
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => RepaintBoundary(child: CustomPaint(size: Size.square(widget.size), painter: _BarsPainter(_c)));
}

class _BarsPainter extends CustomPainter {
  final Animation<double> time;
  _BarsPainter(this.time) : super(repaint: time);
  static const _ms = [900, 620, 760], _still = [.45, 1.0, .7];

  @override
  void paint(Canvas canvas, Size size) {
    final w = size.width / 4.6, paint = Paint()..color = K.orchid, t = time.value * 60000;
    for (var i = 0; i < 3; i++) {
      final k = t == 0 ? _still[i] : .6 - .4 * math.cos(math.pi * (t / _ms[i] + i * .4)), h = size.height * k, x = i * w * 1.6 + w * .2;
      canvas.drawRRect(RRect.fromLTRBR(x, size.height - h, x + w, size.height, const Radius.circular(1)), paint);
    }
  }

  @override
  bool shouldRepaint(_BarsPainter old) => old.time != time;
}

/// The sign for play or pause; one turns into the other.
class PlayPause extends StatelessWidget {
  final bool playing;
  final double size;
  final Color color;
  const PlayPause(this.playing, {super.key, required this.size, this.color = Colors.white});
  @override
  Widget build(BuildContext context) => AnimatedSwitcher(
        duration: K.dur(context, KMotion.base),
        reverseDuration: K.dur(context, KMotion.press),
        switchInCurve: KMotion.spring,
        transitionBuilder: (child, a) => FadeTransition(opacity: a.drive(_visible), child: ScaleTransition(scale: a.drive(Tween(begin: .5, end: 1)), child: child)),
        child: Icon(playing ? Icons.pause_rounded : Icons.play_arrow_rounded, key: ValueKey(playing), size: size, color: color),
      );
  static final _visible = Animatable<double>.fromCallback((t) => t.clamp(0.0, 1.0));
}

/// The round button that plays a list, or pauses it when it is what plays.
class PlayButton extends StatelessWidget {
  final PlaySource from;
  final Future<void> Function()? onPlay;
  final double size;
  const PlayButton(this.from, {super.key, required this.onPlay, this.size = 56});
  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: NowFrom.instance,
        builder: (context, _) => PlayingBuilder(builder: (context, playing) {
          final mine = NowFrom.instance.source == from, on = mine && playing;
          return Semantics(
            button: true,
            enabled: onPlay != null,
            label: on ? 'Pauzeren' : '${from.name} afspelen',
            child: Tappable(
              radius: size,
              pressScale: .93,
              onTap: onPlay == null ? null : () => mine ? (on ? audio.pause() : audio.play()) : attempt(context, onPlay!),
              child: Container(
                width: size,
                height: size,
                alignment: Alignment.center,
                decoration: BoxDecoration(shape: BoxShape.circle, color: onPlay == null ? K.surface3 : K.violet),
                child: PlayPause(on, size: size * .55, color: onPlay == null ? K.faint : Colors.white),
              ),
            ),
          );
        }),
      );
}

/// The heart, purple when you like the song. Flips at once; the server follows.
class LikeButton extends StatefulWidget {
  final int trackId;
  final double size;
  final Color color;
  const LikeButton(this.trackId, {super.key, this.size = 24, this.color = K.muted});
  @override
  State<LikeButton> createState() => _LikeButtonState();
}

class _LikeButtonState extends State<LikeButton> with SingleTickerProviderStateMixin {
  late final _pop = AnimationController(vsync: this, duration: const Duration(milliseconds: 250), value: 1);
  static final _scale = TweenSequence([
    TweenSequenceItem(tween: Tween(begin: 1.0, end: .72), weight: 30),
    TweenSequenceItem(tween: Tween(begin: .72, end: 1.28), weight: 35),
    TweenSequenceItem(tween: Tween(begin: 1.28, end: 1.0), weight: 35),
  ]);

  @override
  void dispose() {
    _pop.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: Likes.instance,
        builder: (context, _) {
          final on = Likes.instance.has(widget.trackId);
          return IconButton(
            tooltip: on ? 'Niet meer leuk' : 'Vind ik leuk',
            constraints: const BoxConstraints(minWidth: K.touch, minHeight: K.touch),
            icon: ScaleTransition(scale: _pop.drive(_scale), child: Icon(on ? Icons.favorite_rounded : Icons.favorite_border_rounded, color: on ? K.orchid : widget.color, size: widget.size)),
            onPressed: () {
              if (Motion.of(context) != MotionLevel.off) _pop.forward(from: 0);
              attempt(context, () => Likes.instance.toggle(widget.trackId));
            },
          );
        },
      );
}

/// One row in any list of songs.
class TrackTile extends StatelessWidget {
  final Track track;
  final List<Track> all;
  final int index;

  /// Its number on the album in front, instead of the cover.
  final bool numbered;
  final VoidCallback? onRemove;
  final PlaySource? from;
  const TrackTile(this.track, this.all, this.index, {super.key, this.numbered = false, this.onRemove, this.from});

  void _tap(BuildContext context) {
    // The song that plays, in the list it plays from: pause or go on. A song that is in the list twice just plays.
    if (audio.current?.id == track.id && from != null && NowFrom.instance.source == from && all.where((t) => t.id == track.id).length == 1) {
      audio.playbackState.value.playing ? audio.pause() : audio.play();
      return;
    }
    attempt(context, () => NowFrom.instance.play(from, all, index: index, exact: true));
  }

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<MediaItem?>(
      stream: audio.mediaItem,
      builder: (context, snap) {
        final current = snap.data?.id == '${track.id}';
        void menu() => trackMenu(context, track, onRemove: onRemove);
        return InkWell(
          onTap: () => _tap(context),
          onLongPress: menu,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 60),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 6, 4, 6),
              child: Row(children: [
                SizedBox(
                  width: numbered ? 32 : 44,
                  child: numbered
                      ? Center(child: current ? const PlayingBars() : Text('${track.trackNo > 0 ? track.trackNo : index + 1}', maxLines: 1, textScaler: MediaQuery.textScalerOf(context).clamp(maxScaleFactor: 1.4), style: const TextStyle(color: K.muted, fontFeatures: K.digits)))
                      : Stack(alignment: Alignment.center, children: [
                          Cover(track.cover, size: 44, radius: 4),
                          if (current) const SizedBox(width: 44, height: 44, child: ColoredBox(color: Color(0xA6000000), child: Center(child: PlayingBars()))),
                        ]),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                    Text(track.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.label.copyWith(fontWeight: current ? FontWeight.w700 : FontWeight.w500, color: current ? K.orchid : K.text)),
                    Row(children: [
                      _OnDevice(track.id),
                      Expanded(child: Text(numbered ? track.artist : '${track.artist} · ${track.album}', maxLines: 1, overflow: TextOverflow.ellipsis, style: small)),
                    ]),
                  ]),
                ),
                LikeButton(track.id),
                IconButton(tooltip: 'Meer', icon: const Icon(Icons.more_horiz_rounded, color: K.muted), onPressed: menu),
              ]),
            ),
          ),
        );
      },
    );
  }
}

/// A small sign in front of the artist: this song plays without a connection.
class _OnDevice extends StatelessWidget {
  final int id;
  const _OnDevice(this.id);
  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: MusicDownloads.instance,
        builder: (_, __) => MusicDownloads.instance.pathOf(id) == null ? const SizedBox.shrink() : const Padding(padding: EdgeInsets.only(right: 4), child: Icon(Icons.download_done_rounded, size: 16, color: K.orchid, semanticLabel: 'Op dit apparaat')),
      );
}

/// What a card or a row opens, and what it looks like. [covers]: more than one makes a mosaic.
class Thing {
  final String kind, title, sub;
  final List<String> covers;
  final int count;

  /// Opens it; [hero] and [cover] let the picture fly along.
  final Widget Function(Object? hero) page;
  const Thing(this.kind, this.title, this.sub, this.covers, this.page, {this.count = 0});

  static int _id(Json j) => (j['id'] as num).toInt();
  factory Thing.album(Json a) => Thing('album', a['title'].toString(), [a['artist'], a['year']].where((x) => x != null).join(' · '), [if (a['cover'] != null) '${a['cover']}'], (h) => AlbumScreen(_id(a), known: a, hero: h));
  factory Thing.artist(Json a) => Thing('artist', a['name'].toString(), 'Artiest', [if (a['image'] != null) '${a['image']}'], (h) => ArtistScreen(_id(a), known: a, hero: h));
  factory Thing.playlist(Json p) => Thing('playlist', p['name'].toString(), '${songs(numOf(p['count']).toInt())}${p['mine'] == false ? ' · van ${p['owner']}' : ''}', strings(p['covers']), (_) => PlaylistScreen(_id(p), known: p), count: numOf(p['count']).toInt());
  factory Thing.likes(int n) => Thing('likes', 'Gelikete nummers', songs(n), const [], (_) => const LikesScreen(), count: n);

  bool get round => kind == 'artist';

  /// A mosaic does not fly.
  bool get flies => covers.length == 1 && kind != 'playlist' && kind != 'mix';

  /// The same with its kind in front, for where everything is mixed.
  String get full => switch (kind) { 'album' => 'Album · $sub', 'playlist' || 'likes' => 'Playlist · $sub', _ => sub };

  Widget picture(double size, {double? radius}) => switch (kind) {
        'likes' => HeartCover(size: size, radius: radius ?? rCover),
        'artist' => Cover(covers.firstOrNull, size: size, round: true, fallback: Icons.person_rounded),
        'album' => Cover(covers.firstOrNull, size: size, radius: radius ?? rCover, fallback: Icons.album_rounded),
        _ => Covers(covers, size: size, radius: radius ?? rCover),
      };
}

/// The picture of a [Thing], that flies to the top of the page it opens.
class _Flying extends StatelessWidget {
  final Object tag;
  final Thing thing;
  final Widget child;
  const _Flying(this.tag, this.thing, this.child);
  @override
  Widget build(BuildContext context) => thing.flies && Motion.of(context) != MotionLevel.off ? Hero(tag: tag, child: child) : child;
}

/// A card for an album, playlist, mix or (round) artist.
class MusicCard extends StatefulWidget {
  final Thing thing;
  final double width;
  final int lines;

  /// Says "Album" or "Playlist" as well.
  final bool full;
  const MusicCard(this.thing, {super.key, this.width = 148, this.lines = 1, this.full = false});
  @override
  State<MusicCard> createState() => _MusicCardState();
}

class _MusicCardState extends State<MusicCard> {
  final _tag = Object();
  @override
  Widget build(BuildContext context) {
    final t = widget.thing;
    return SizedBox(
      width: widget.width,
      child: MergeSemantics(
        child: Semantics(
          button: true,
          child: Tappable(
            radius: rCover,
            onTap: () => openPage(context, t.page(t.flies ? _tag : null)),
            child: Column(crossAxisAlignment: t.round ? CrossAxisAlignment.center : CrossAxisAlignment.start, children: [
              _Flying(_tag, t, t.picture(widget.width)),
              const SizedBox(height: 8),
              Text(t.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.label),
              Text(widget.full ? t.full : t.sub, maxLines: widget.lines, overflow: TextOverflow.ellipsis, textAlign: t.round ? TextAlign.center : null, style: small),
            ]),
          ),
        ),
      ),
    );
  }
}

/// The same as a row: in the library, in search results and in menus.
class ThingRow extends StatefulWidget {
  final Thing thing;
  final double size;
  final Widget? trailing;
  final VoidCallback? onTap;
  final bool full;
  const ThingRow(this.thing, {super.key, this.size = 60, this.trailing, this.onTap, this.full = true});
  @override
  State<ThingRow> createState() => _ThingRowState();
}

class _ThingRowState extends State<ThingRow> {
  final _tag = Object();
  @override
  Widget build(BuildContext context) {
    final t = widget.thing;
    return Semantics(
      button: true,
      child: InkWell(
        onTap: widget.onTap ?? () => openPage(context, t.page(t.flies ? _tag : null)),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 6, 8, 6),
          child: Row(children: [
            _Flying(_tag, t, t.picture(widget.size, radius: 4)),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Text(t.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: K.label),
                Text(widget.full ? t.full : t.sub, maxLines: 1, overflow: TextOverflow.ellipsis, style: small),
              ]),
            ),
            if (widget.trailing != null) widget.trailing!,
          ]),
        ),
      ),
    );
  }
}

/// Grey blocks where a shelf is going to be.
Widget shelfSkeleton() => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Padding(padding: const EdgeInsets.fromLTRB(16, 32, 16, 16), child: KSkeleton.block(width: 140, height: 18)),
      SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        physics: const NeverScrollableScrollPhysics(),
        padding: const EdgeInsets.symmetric(horizontal: 16),
        child: Row(children: [
          for (var i = 0; i < 5; i++)
            Padding(
              padding: const EdgeInsets.only(right: 12),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [KSkeleton.block(width: 148, height: 148, radius: rCover), const SizedBox(height: 12), KSkeleton.block(width: 100, height: 12)]),
            ),
        ]),
      ),
    ]);

/// Grey blocks where rows of songs are going to be.
Widget rowsSkeleton([int n = 6]) => Column(children: [
      for (var i = 0; i < n; i++)
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
          child: Row(children: [
            KSkeleton.block(width: 44, height: 44),
            const SizedBox(width: 12),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [FractionallySizedBox(widthFactor: .6, child: KSkeleton.block(height: 13)), const SizedBox(height: 8), FractionallySizedBox(widthFactor: .35, child: KSkeleton.block(height: 11))])),
          ]),
        ),
    ]);

/// A long list from the server as a sliver: asks for the next page when its last rows are built.
class PagedSliver<T> extends StatefulWidget {
  final String path;
  final int pageSize;

  /// Turns an item into what [sliver] shows; once per item, not at every redraw.
  final T Function(Json) parse;

  /// Makes the list; call [near] with the index of every row that is built.
  final Widget Function(BuildContext, List<T> all, void Function(int index) near) sliver;
  final Widget skeleton;
  final Widget Function(BuildContext)? empty;

  /// Under the message when the server cannot be reached.
  final List<Widget> help;
  
  /// How many there are, after the first page.
  final ValueChanged<int>? onTotal;
  const PagedSliver({super.key, required this.path, required this.parse, required this.sliver, required this.skeleton, this.empty, this.pageSize = 60, this.help = const [], this.onTotal});
  @override
  State<PagedSliver<T>> createState() => _PagedSliverState<T>();
}

class _PagedSliverState<T> extends State<PagedSliver<T>> {
  final _items = <T>[];
  bool _busy = false, _done = false;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _more();
    Net.changed.addListener(_onNetwork);
  }

  @override
  void dispose() {
    Net.changed.removeListener(_onNetwork);
    super.dispose();
  }

  void _onNetwork() {
    if (_error != null && mounted) _more();
  }

  Future<void> _more() async {
    if (_busy || _done) return;
    _busy = true;
    if (_error != null) setState(() => _error = null);
    try {
      final d = await musicGet('${widget.path}${widget.path.contains('?') ? '&' : '?'}limit=${widget.pageSize}&offset=${_items.length}');
      final page = listOf(d['items']), first = _items.isEmpty;
      if (!mounted) return;
      setState(() {
        _items.addAll(page.map(widget.parse));
        _done = page.isEmpty || _items.length >= ((d['total'] as num?)?.toInt() ?? 1 << 30);
      });
      if (first) widget.onTotal?.call((d['total'] as num?)?.toInt() ?? _items.length);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
    _busy = false;
  }

  void _near(int i) {
    if (i < _items.length - 20 || _busy || _done || _error != null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && _error == null) _more();
    });
  }

  @override
  Widget build(BuildContext context) {
    final failed = _error == null ? null : SliverToBoxAdapter(child: KEmpty('Dit lukt nu niet', '$_error', actions: [KButton('Opnieuw proberen', icon: Icons.refresh_rounded, onTap: _more), ...widget.help]));
    if (_items.isEmpty) {
      return failed ?? SliverToBoxAdapter(child: _done ? (widget.empty?.call(context) ?? const KEmpty('', 'Nog niets te zien.')) : KSkeleton(child: widget.skeleton));
    }
    return SliverMainAxisGroup(slivers: [widget.sliver(context, _items, _near), if (failed != null) failed]);
  }
}

/// Scrolls to [child] when it becomes the chosen one, so it is not half off the screen.
class Revealed extends StatefulWidget {
  final bool when;
  final Widget child;
  const Revealed({super.key, required this.when, required this.child});
  @override
  State<Revealed> createState() => _RevealedState();
}

class _RevealedState extends State<Revealed> {
  @override
  void initState() {
    super.initState();
    if (widget.when) _show();
  }

  @override
  void didUpdateWidget(Revealed old) {
    super.didUpdateWidget(old);
    if (widget.when && !old.when) _show();
  }

  void _show() => WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        final box = context.findRenderObject(), row = Scrollable.maybeOf(context, axis: Axis.horizontal)?.position;
        if (box != null && row != null) row.ensureVisible(box, alignment: .5, duration: K.dur(context, KMotion.base), curve: K.ease);
      });

  @override
  Widget build(BuildContext context) => Center(widthFactor: 1, child: widget.child);
}
