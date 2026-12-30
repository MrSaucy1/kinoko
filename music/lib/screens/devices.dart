import 'dart:async';

import 'package:flutter/material.dart';
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/events.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';

import '../player/handler.dart';
import '../widgets/common.dart';
import 'player.dart';

/// The Chromecast or DLNA device that was sent a song: {id, device, title, paused}. Null when there is none.
final castingTo = ValueNotifier<Json?>(null);

/// Where music can play: this device, other ones with Kinoko, and Chromecasts and DLNA devices.
void showDevices(BuildContext context) => showTallSheet(context, builder: (_) => const _Devices());

class _Devices extends StatefulWidget {
  const _Devices();
  @override
  State<_Devices> createState() => _DevicesState();
}

class _DevicesState extends State<_Devices> {
  List<Json> _list = [];
  Object? _error;
  bool _loading = true;
  Object? _sending; // the id of the device that is asked to play
  late Future<Json> _cast = api.get('/api/cast/devices');
  StreamSubscription<Json>? _sub;
  Timer? _debounce;

  @override
  void initState() {
    super.initState();
    _load();
    // The server says when a device appears, disappears or changes what it plays.
    _sub = ServerEvents.instance.stream.where((m) => m['t'] == 'devices').listen((_) {
      _debounce?.cancel();
      _debounce = Timer(const Duration(milliseconds: 400), _load);
    });
  }

  @override
  void dispose() {
    _sub?.cancel();
    _debounce?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    List<Json>? found;
    Object? error;
    try {
      found = listOf((await api.get('/api/music/devices'))['devices']);
    } catch (e) {
      error = e;
    }
    if (!mounted) return;
    setState(() {
      _list = found ?? _list;
      _error = error;
      _loading = false;
    });
  }

  void _again() {
    setState(() {
      _loading = true;
      _error = null;
      _cast = api.get('/api/cast/devices');
    });
    _load();
  }

  Future<bool> _send(Json d, Json body) => attempt(context, () => api.post('/api/music/devices/${d['id']}/command', body));

  Future<void> _busy(Object id, Future<void> Function() action) async {
    if (_sending != null) return;
    setState(() => _sending = id);
    await action();
    if (mounted) setState(() => _sending = null);
  }

  /// Moves what plays here to the other device and pauses here.
  Future<void> _moveTo(Json d) async {
    final all = audio.tracks, at = audio.currentIndex ?? 0;
    // The server passes on 2000 songs at most.
    final from = all.length <= 2000 ? 0 : (at - 200).clamp(0, all.length - 2000), tracks = all.skip(from).take(2000).toList();
    if (tracks.isEmpty) return showMessage(context, 'Er speelt hier niets om over te zetten.');
    final sent = await _send(d, {'cmd': 'load', 'trackIds': [for (final t in tracks) t.id], 'index': at - from, 'position': audio.position.inMilliseconds / 1000, 'play': true});
    // It keeps playing here when the other device did not take it.
    if (sent) await audio.pause();
  }

  Future<void> _castTo(Json d) async {
    final t = audio.current;
    if (t == null) return showMessage(context, 'Er speelt hier niets om over te zetten.');
    await attempt(context, () async {
      final r = await api.post('/api/cast/${d['id']}/play', {'trackId': t.id, 'position': audio.position.inMilliseconds / 1000});
      castingTo.value = {'id': d['id'], 'device': r['device'] ?? d['name'], 'title': r['title'] ?? t.title, 'paused': false};
      await audio.pause();
    });
  }

  Future<void> _castControl(Json c, String cmd) => attempt(context, () async {
        try {
          await api.post('/api/cast/${c['id']}/control', {'cmd': cmd});
        } on ApiException {
          // It may have been switched off: stopping always lets go of it here.
          if (cmd != 'stop') rethrow;
        }
        castingTo.value = cmd == 'stop' ? null : {...c, 'paused': cmd == 'pause'};
      });

  Widget _row({required Object id, required IconData icon, required String name, required String sub, VoidCallback? onTap, bool active = false, List<Widget> buttons = const []}) => Semantics(
        button: onTap != null,
        selected: active,
        child: InkWell(
          onTap: onTap,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 64),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(20, 8, 8, 8),
              child: Row(children: [
                Icon(icon, color: active ? K.orchid : K.muted),
                const SizedBox(width: 16),
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(name, maxLines: 2, overflow: TextOverflow.ellipsis, style: K.label.copyWith(color: active ? K.orchid : K.text)),
                    Text(sub, maxLines: 2, overflow: TextOverflow.ellipsis, style: small),
                  ]),
                ),
                if (_sending == id) const Padding(padding: EdgeInsets.all(12), child: SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2.5))) else ...buttons,
              ]),
            ),
          ),
        ),
      );

  Widget _kinoko(Json d) {
    final s = d['state'] as Json?, playing = s?['playing'] == true, name = '${d['name'] ?? ''}', web = name == 'Web';
    final what = s == null || '${s['title'] ?? ''}'.isEmpty ? 'Speelt niets' : '${playing ? 'Speelt' : 'Gepauzeerd'}: ${s['title']} · ${s['artist']}';
    return _row(
      id: '${d['id']}',
      icon: web ? Icons.computer_rounded : Icons.smartphone_rounded,
      name: web ? 'Webbrowser' : name,
      sub: what,
      onTap: () => _busy('${d['id']}', () => _moveTo(d)),
      buttons: [
        if (s != null && s['trackId'] != null) ...[
          IconButton(tooltip: playing ? 'Pauzeren op $name' : 'Afspelen op $name', icon: Icon(playing ? Icons.pause_rounded : Icons.play_arrow_rounded), onPressed: () => _send(d, {'cmd': playing ? 'pause' : 'play'})),
          IconButton(tooltip: 'Volgende op $name', icon: const Icon(Icons.skip_next_rounded), onPressed: () => _send(d, {'cmd': 'next'})),
        ],
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final me = ServerEvents.instance.id, others = [for (final d in _list) if (d['id'] != me) d], mine = _list.where((d) => d['id'] == me).firstOrNull;
    return Column(children: [
      const SheetTop('Apparaten'),
      Expanded(
        child: ValueListenableBuilder<Json?>(
          valueListenable: castingTo,
          builder: (context, cast, _) => ListView(padding: EdgeInsets.only(bottom: 24 + MediaQuery.paddingOf(context).bottom), children: [
            PlayingBuilder(
              builder: (_, on) => _row(id: 'me', icon: Icons.smartphone_rounded, name: 'Dit apparaat', sub: [if (mine != null) '${mine['name']}', on ? 'Speelt nu' : 'Gepauzeerd'].join(' · '), active: cast == null, buttons: [if (on) const Padding(padding: EdgeInsets.all(12), child: PlayingBars())]),
            ),
            if (cast != null)
              _row(id: 'cast', icon: Icons.cast_connected_rounded, name: '${cast['device']}', sub: '${cast['paused'] == true ? 'Gepauzeerd' : 'Speelt'}: ${cast['title']}', active: true, buttons: [
                IconButton(tooltip: cast['paused'] == true ? 'Verder' : 'Pauzeren', icon: Icon(cast['paused'] == true ? Icons.play_arrow_rounded : Icons.pause_rounded), onPressed: () => _castControl(cast, cast['paused'] == true ? 'play' : 'pause')),
                IconButton(tooltip: 'Stoppen', icon: const Icon(Icons.stop_rounded), onPressed: () => _castControl(cast, 'stop')),
              ]),
            const Padding(padding: EdgeInsets.symmetric(horizontal: 20), child: KGroup('Andere apparaten met Kinoko')),
            if (_loading) KSkeleton(child: rowsSkeleton(1)),
            if (_error != null) KEmpty('Dit lukt nu niet', '$_error', padding: const EdgeInsets.fromLTRB(20, 8, 20, 8), actions: [KButton('Opnieuw proberen', icon: Icons.refresh_rounded, onTap: _again)]),
            if (!_loading && _error == null && others.isEmpty) const Padding(padding: EdgeInsets.fromLTRB(20, 4, 20, 4), child: Text('Open Kinoko Music op een ander toestel, of de muziekpagina in een browser. Tik het hier aan om de muziek over te zetten.', style: small)),
            for (final d in others) _kinoko(d),
            if (_error == null) ...[
              const Padding(padding: EdgeInsets.symmetric(horizontal: 20), child: KGroup("Chromecast en DLNA")),
              FutureBuilder<Json>(
                future: _cast,
                builder: (context, snap) {
                  if (snap.connectionState != ConnectionState.done) return KSkeleton(child: rowsSkeleton(2));
                  final found = listOf(snap.data?['devices']);
                  if (snap.hasError || found.isEmpty) return Padding(padding: const EdgeInsets.fromLTRB(20, 4, 20, 4), child: Text(snap.hasError ? '${snap.error}' : 'Niets gevonden in het netwerk van de server. Staat het apparaat aan?', style: small));
                  return Column(children: [
                    for (final d in found)
                      if (d['id'] != cast?['id'])
                        _row(id: 'cast-${d['id']}', icon: d['kind'] == 'chromecast' ? Icons.cast_rounded : Icons.speaker_outlined, name: '${d['name']}', sub: d['kind'] == 'chromecast' ? 'Chromecast, speelt alleen dit nummer' : 'DLNA, speelt alleen dit nummer', onTap: () => _busy('cast-${d['id']}', () => _castTo(d))),
                  ]);
                },
              ),
            ],
          ]),
        ),
      ),
    ]);
  }
}
