import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:kinoko_core/about.dart';
import 'package:kinoko_core/api.dart';
import 'package:kinoko_core/theme.dart';
import 'package:kinoko_core/widgets.dart';

import '../data/account.dart';
import '../data/downloads.dart';
import '../data/models.dart';
import '../player/handler.dart';
import '../widgets/common.dart';
import 'downloads.dart';

class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key});
  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  Json? _scrobble;
  final _token = TextEditingController();
  String? _lastfmToken, _lastfmUrl;

  static const _motion = {
    MotionChoice.auto: ('Automatisch', 'Eenvoudiger op een toestel dat het niet bijhoudt. Dat meet Kinoko zelf.'),
    MotionChoice.full: ('Volledig', 'Alles beweegt.'),
    MotionChoice.simple: ('Eenvoudig', 'Korte, lichte bewegingen.'),
    MotionChoice.off: ('Uit', 'Niets schuift of vervaagt.'),
  };

  @override
  void initState() {
    super.initState();
    _loadScrobble();
  }

  @override
  void dispose() {
    _token.dispose();
    super.dispose();
  }

  Future<void> _loadScrobble() async {
    try {
      final s = await api.get('/api/music/scrobble');
      if (mounted) setState(() => _scrobble = s);
    } catch (_) {
      // Offline: the section simply stays hidden.
    }
  }

  /// A line with what is chosen now behind it; tapping it shows the choices.
  Widget _choice<T>(String title, T value, Map<T, String> all, ValueChanged<T> set, {String sub = '', Map<T, String> help = const {}}) => KRow(
        title,
        sub: [all[value] ?? '$value', if (sub.isNotEmpty) sub].join('. '),
        trailing: const Icon(Icons.chevron_right_rounded, color: K.muted),
        onTap: () async {
          final v = await showKSheet<(T,)>(context,
              title: title,
              children: (ctx) => [
                    for (final e in all.entries)
                      Semantics(
                        inMutuallyExclusiveGroup: true,
                        checked: e.key == value,
                        child: KRow(e.value, sub: help[e.key] ?? '', divider: false, trailing: Icon(e.key == value ? Icons.radio_button_checked_rounded : Icons.radio_button_off_rounded, color: e.key == value ? K.orchid : K.line), onTap: () => Navigator.pop(ctx, (e.key,))),
                      ),
                  ]);
          if (v != null && mounted) setState(() => set(v.$1));
        },
      );

  Future<void> _leave({bool forgetServer = false}) async {
    Account.instance.leaving = true;
    KEntrance.forget();
    await audio.clear();
    await api.logout(forgetServer: forgetServer);
  }

  List<Widget> _scrobbling(Json s) => [
        const KGroup('Scrobbelen'),
        const Text('Laat wat je luistert bijhouden bij ListenBrainz of Last.fm. Staat uit tot je het zelf koppelt.', style: small),
        if (s['listenbrainz'] == true)
          KRow('ListenBrainz is gekoppeld', trailing: KButton('Ontkoppelen', quiet: true, onTap: () => attempt(context, () => api.put('/api/music/scrobble/listenbrainz', {'token': ''})).then((_) => _loadScrobble())))
        else ...[
          const SizedBox(height: 12),
          KField('ListenBrainz-token', controller: _token, help: 'Te vinden op listenbrainz.org, bij Settings'),
          Align(alignment: Alignment.centerLeft, child: KButton('Koppelen', quiet: true, onTap: () => attempt(context, () => api.put('/api/music/scrobble/listenbrainz', {'token': _token.text.trim()}), done: 'ListenBrainz gekoppeld').then((_) => _loadScrobble()))),
        ],
        if (s['lastfm'] == true)
          KRow('Last.fm is gekoppeld${'${s['lastfmName'] ?? ''}'.isEmpty ? '' : ' als ${s['lastfmName']}'}', trailing: KButton('Ontkoppelen', quiet: true, onTap: () => attempt(context, () => api.delete('/api/music/scrobble/lastfm')).then((_) => _loadScrobble())))
        else if (s['lastfmAvailable'] == true)
          if (_lastfmUrl == null)
            KRow(
              'Last.fm koppelen',
              trailing: const Icon(Icons.chevron_right_rounded, color: K.muted),
              onTap: () => attempt(context, () async {
                final r = await api.post('/api/music/scrobble/lastfm/start', const {});
                if (!mounted) return;
                setState(() {
                  _lastfmToken = r['token'].toString();
                  _lastfmUrl = r['url'].toString();
                });
              }),
            )
          else ...[
            const SizedBox(height: 12),
            const Text('Open deze link in je browser, geef Kinoko toestemming en kom hier terug:', style: small),
            const SizedBox(height: 4),
            SelectableText(_lastfmUrl!, style: small.copyWith(color: K.text)),
            Wrap(children: [
              KButton('Link kopiëren', quiet: true, onTap: () {
                Clipboard.setData(ClipboardData(text: _lastfmUrl!));
                showMessage(context, 'Link gekopieerd');
              }),
              KButton('Ik heb toestemming gegeven', quiet: true, onTap: () => attempt(context, () async {
                    await api.post('/api/music/scrobble/lastfm/finish', {'token': _lastfmToken});
                    if (mounted) setState(() => _lastfmUrl = null);
                  }, done: 'Last.fm gekoppeld').then((_) => _loadScrobble())),
            ]),
          ],
      ];

  @override
  Widget build(BuildContext context) {
    final name = '${api.user?['name'] ?? ''}', dl = MusicDownloads.instance, s = _scrobble;
    return Scaffold(
      appBar: AppBar(title: const Text('Instellingen')),
      body: ListenableBuilder(
        listenable: Listenable.merge([dl, Motion.instance]),
        builder: (context, _) => Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 640),
            child: ListView(padding: EdgeInsets.fromLTRB(16, 4, 16, roomBelow(context)), children: [
              Row(children: [
                CircleAvatar(radius: 24, backgroundColor: K.violetTint, child: Text(name.isEmpty ? '?' : name.characters.first.toUpperCase(), textScaler: TextScaler.noScaling, style: K.heading.copyWith(color: K.orchid))),
                const SizedBox(width: 12),
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(name, style: K.heading), Text('${api.serverName} · ${api.serverUrl}', maxLines: 2, overflow: TextOverflow.ellipsis, style: small)])),
              ]),
              const KGroup('Geluidskwaliteit'),
              const Text('Lager dan origineel wordt op de server omgezet naar Opus. Geldt vanaf het volgende nummer dat je start.', style: small),
              _choice('Via wifi', MusicPrefs.qualityWifi, MusicPrefs.qualities, (v) => MusicPrefs.qualityWifi = v),
              _choice('Via mobiel netwerk', MusicPrefs.qualityMobile, MusicPrefs.qualities, (v) => MusicPrefs.qualityMobile = v),
              const KGroup('Afspelen'),
              _choice('Volume gelijktrekken', MusicPrefs.normalize, const {'track': 'Per nummer', 'album': 'Per album', 'off': 'Uit'}, (v) {
                MusicPrefs.normalize = v;
                audio.refreshVolume();
              }),
              Padding(
                padding: const EdgeInsets.only(top: 12, bottom: 8),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(MusicPrefs.crossfade == 0 ? 'Overvloeien: uit' : 'Overvloeien: ${MusicPrefs.crossfade} s', style: K.label),
                  const Text('Opeenvolgende nummers van één album blijven naadloos.', style: small),
                  Slider(value: MusicPrefs.crossfade.toDouble(), max: 12, divisions: 12, label: '${MusicPrefs.crossfade} s', padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 16), semanticFormatterCallback: (v) => v == 0 ? 'Uit' : '${v.round()} seconden', onChanged: (v) => setState(() => MusicPrefs.crossfade = v.round())),
                ]),
              ),
              const Divider(),
              KSwitchRow('Doorspelen als de wachtrij op is', sub: 'Met vergelijkbare muziek uit je bibliotheek', value: MusicPrefs.autoplay, onChanged: (v) => setState(() => MusicPrefs.autoplay = v)),
              const KGroup('Downloads'),
              Text('${songs(dl.count)} · ${megabytes(dl.bytes)} op dit apparaat', style: small),
              _choice('Kwaliteit van downloads', MusicPrefs.downloadQuality, MusicPrefs.qualities, (v) => MusicPrefs.downloadQuality = v),
              KSwitchRow('Alleen via wifi downloaden', value: MusicPrefs.downloadWifiOnly, onChanged: (v) {
                setState(() => MusicPrefs.downloadWifiOnly = v);
                dl.retry();
              }),
              _choice('Opslaglimiet', MusicPrefs.downloadLimitMb, const {1024: '1 GB', 4096: '4 GB', 16384: '16 GB', 65536: '64 GB', 0: 'Geen limiet'}, (v) {
                MusicPrefs.downloadLimitMb = v;
                dl.retry();
              }),
              if (dl.otherBytes > 0)
                KRow('Downloads van andere accounts', sub: '${megabytes(dl.otherBytes)} op dit toestel', trailing: KButton('Verwijderen', quiet: true, danger: true, onTap: () async {
                  if (!await confirm(context, 'Downloads van andere accounts verwijderen?', 'Wie hier met een ander account of op een andere server inlogt, moet opnieuw downloaden.', 'Verwijderen')) return;
                  await dl.clearOthers();
                })),
              if (dl.count > 0)
                KRow('Alle downloads verwijderen', danger: true, icon: Icons.delete_outline_rounded, onTap: () async {
                  if (!await confirm(context, 'Alle downloads verwijderen?', 'De muziek blijft op de server staan.', 'Verwijderen')) return;
                  await dl.clearAll();
                }),
              const KGroup('Uiterlijk'),
              _choice('Beweging', Motion.instance.choice, {for (final e in _motion.entries) e.key: e.value.$1}, Motion.instance.choose,
                  sub: Motion.instance.choice == MotionChoice.auto ? 'Nu: ${Motion.instance.level == MotionLevel.simple ? 'eenvoudig' : 'volledig'}' : '', help: {for (final e in _motion.entries) e.key: e.value.$2}),
              if (s != null) ..._scrobbling(s),
              const KGroup('Verbinding'),
              KRow('Andere server', icon: Icons.dns_outlined, onTap: () => _leave(forgetServer: true)),
              KRow('Uitloggen', icon: Icons.logout_rounded, onTap: _leave),
              const KGroup('Over Kinoko'),
              const Text('Waar teksten en plaatjes op je server vandaan komen.', style: small),
              const SizedBox(height: 8),
              const AboutKinoko(),
            ]),
          ),
        ),
      ),
    );
  }
}
