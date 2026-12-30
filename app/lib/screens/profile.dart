import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:kinoko_core/about.dart';

import '../core/api.dart';
import '../core/theme.dart';
import '../services/device.dart';
import '../services/player_prefs.dart';
import '../widgets/common.dart';
import '../widgets/page_head.dart';
import '../widgets/tv.dart';
import 'admin.dart';
import 'player.dart';
import 'social.dart';
import 'watch_night.dart';

/// Asks for a room code and joins that Watch Together session.
Future<void> joinRoomDialog(BuildContext context, {String? code}) async {
  final entered = code ??
      await askDialog(context, title: 'Samen kijken', text: 'Vul de code in die je kreeg.', label: 'Code (6 tekens)', ok: 'Meekijken', maxLength: 6, capitalization: TextCapitalization.characters, style: const TextStyle(fontSize: 26, letterSpacing: 6, fontWeight: FontWeight.w700));
  if (entered == null || entered.trim().isEmpty || !context.mounted) return;
  final c = entered.trim().toUpperCase();
  try {
    await api.get('/api/watch/$c');
    if (context.mounted) await openPlayer(context, PlayRequest(roomCode: c));
  } catch (e) {
    if (context.mounted) showMessage(context, e);
  }
}

class ProfileScreen extends StatelessWidget {
  const ProfileScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final u = api.user ?? const {}, tv = Device.isTv;
    void open(Widget page) => Navigator.push(context, MaterialPageRoute<void>(builder: (_) => page));
    Widget item(IconData icon, String title, String sub, VoidCallback onTap, {bool autofocus = false}) => KRow(title, sub: sub, icon: icon, autofocus: autofocus, onTap: onTap);
    final list = ListView(padding: EdgeInsets.fromLTRB(tv ? tvLeft : 16, tv ? tvTop : 8, tv ? tvEdge : 16, 40), children: [
      Row(children: [
        const Avatar(56),
        const SizedBox(width: 16),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text((u['name'] ?? '').toString(), maxLines: 1, overflow: TextOverflow.ellipsis, style: K.page.copyWith(fontSize: 24)),
            Text('${api.serverName}, ${api.serverUrl}', maxLines: 1, overflow: TextOverflow.ellipsis, style: K.small(tv)),
          ]),
        ),
      ]),
      const KGroup('Kijken'),
      item(Icons.group_outlined, 'Samen kijken', 'Doe mee met een code van iemand anders', () => joinRoomDialog(context), autofocus: tv),
      item(Icons.casino_outlined, 'Watch Night', 'Dobbel voor drie films die bij het seizoen passen', () => openWatchNight(context)),
      item(Icons.calendar_today_outlined, 'Jouw jaar', 'Je uren, meest gekeken titels en genres', () => open(const WrappedScreen())),
      if (u['kids'] != true) item(Icons.add_circle_outline_rounded, 'Iets aanvragen', 'Vraag een film of serie aan bij de beheerder', () => open(const RequestsScreen())),
      const KGroup('Instellingen'),
      item(Icons.play_circle_outline_rounded, 'Afspelen', 'Kwaliteit, ondertitels en de volgende aflevering', () => open(const _PlayingSettings())),
      item(Icons.tune_rounded, 'Uiterlijk', 'Hoeveel er beweegt', () => open(const _LookSettings())),
      item(Icons.devices_rounded, 'Apparaten', 'Waar je account is ingelogd; log een apparaat uit', () => open(const _Devices())),
      item(Icons.shield_outlined, 'Tweestapsverificatie', u['twoFactor'] == true ? 'Staat aan' : 'Extra code bij het inloggen', () => open(const _TwoFactor())),
      if (u['role'] == 'admin') item(Icons.settings_outlined, 'Beheer', tv ? 'Gaat het makkelijkst op een telefoon of computer' : 'Bibliotheken, gebruikers, live tv en instellingen van de server', () => open(const AdminScreen())),
      item(Icons.info_outline_rounded, 'Over Kinoko', 'Versie van de server en bronnen', () => open(const _About())),
      const KGroup('Verbinding'),
      item(Icons.dns_outlined, 'Andere server', 'Uitloggen en een ander serveradres invullen', () => api.logout(forgetServer: true)),
      item(Icons.logout_rounded, 'Uitloggen', 'Je blijft verbonden met deze server', () => api.logout()),
    ]);
    final body = Align(alignment: Alignment.topLeft, child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 720), child: list));
    return tv ? body : KPage('Profiel', child: body);
  }
}

/// A narrow page of settings.
class _Settings extends StatelessWidget {
  final String title;
  final List<Widget> children;
  const _Settings(this.title, this.children);
  @override
  Widget build(BuildContext context) => KPage(title, child: Align(alignment: Alignment.topLeft, child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 720), child: ListView(padding: EdgeInsets.fromLTRB(K.pad(Device.isTv), 0, K.pad(Device.isTv), 40), children: children))));
}

/// One of a few, all of them in sight.
class _Choice extends StatelessWidget {
  final String label;
  final Map<String, String> options;
  final String now;
  final ValueChanged<String> onChanged;
  final bool autofocus;
  const _Choice(this.label, this.options, this.now, this.onChanged, {this.autofocus = false});
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(label, style: K.label),
          Wrap(spacing: 8, children: [for (final o in options.entries) Pill(o.value, selected: o.key == now, autofocus: autofocus && o.key == now, onTap: () => onChanged(o.key))]),
        ]),
      );
}

/// How films start, before there is a player to ask it in.
class _PlayingSettings extends StatefulWidget {
  const _PlayingSettings();
  @override
  State<_PlayingSettings> createState() => _PlayingSettingsState();
}

class _PlayingSettingsState extends State<_PlayingSettings> {
  final _prefs = PlayerPrefs.instance;

  @override
  void initState() {
    super.initState();
    _prefs.load();
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: _prefs,
        builder: (context, _) => _Settings('Afspelen', [
          const KGroup('Kwaliteit'),
          _Choice(Device.isTv ? 'Films starten in' : 'Op wifi', qualityLabels, QualityPrefs.wifi, (q) => QualityPrefs.setWifi(q).then((_) => setState(() {})), autofocus: Device.isTv),
          if (!Device.isTv) _Choice('Op mobiele data', qualityLabels, QualityPrefs.mobile, (q) => QualityPrefs.setMobile(q).then((_) => setState(() {}))),
          const SizedBox(height: 8),
          Text('Origineel is het mooist; een lagere kwaliteit zet de server om en scheelt data. Tijdens het kijken kun je altijd een andere kiezen; die geldt dan ook voor de volgende afleveringen.', style: K.small(Device.isTv)),
          const KGroup('Series'),
          KSwitchRow('Volgende aflevering vanzelf starten', sub: 'Uit: je kiest zelf als een aflevering klaar is.', value: _prefs.autoNext, onChanged: (v) => _prefs.set('autoNext', v)),
          const KGroup('Ondertitels'),
          for (final look in PlayerPrefs.looks.entries) _Choice(look.value.$1, look.value.$2, _prefs[look.key], (v) => _prefs.set(look.key, v)),
          const SizedBox(height: 8),
          KSwitchRow('Anderstalige stukken vertalen', sub: 'Ook als ondertitels uit staan.', value: _prefs.forcedSubs, onChanged: (v) => _prefs.set('forcedSubs', v)),
          const SizedBox(height: 12),
          Text('Ondertitels en de volgende aflevering gelden voor je account, op al je apparaten.', style: K.small(Device.isTv)),
        ]),
      );
}

class _LookSettings extends StatelessWidget {
  const _LookSettings();
  static const _names = {
    MotionChoice.auto: ('Automatisch', 'Eenvoudiger op een toestel dat het niet bijhoudt. Dat meet Kinoko zelf.'),
    MotionChoice.full: ('Volledig', 'Alles beweegt.'),
    MotionChoice.simple: ('Eenvoudig', 'Korte, lichte bewegingen.'),
    MotionChoice.off: ('Uit', 'Niets schuift of vervaagt.'),
  };

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: Motion.instance,
        builder: (context, _) {
          final m = Motion.instance;
          return _Settings('Uiterlijk', [
            const KGroup('Beweging'),
            for (final c in MotionChoice.values)
              Semantics(
                inMutuallyExclusiveGroup: true,
                checked: m.choice == c,
                child: KRow(_names[c]!.$1, sub: c == MotionChoice.auto && m.choice == c ? '${_names[c]!.$2} Nu: ${m.level == MotionLevel.simple ? 'eenvoudig' : 'volledig'}.' : _names[c]!.$2, autofocus: Device.isTv && m.choice == c, trailing: Icon(m.choice == c ? Icons.radio_button_checked_rounded : Icons.radio_button_off_rounded, color: m.choice == c ? K.orchid : K.line), onTap: () => m.choose(c)),
              ),
            const SizedBox(height: 12),
            Text('Staat bij Toegankelijkheid op je toestel dat animaties uit zijn, dan zijn ze hier ook uit. De grootte van letters volgt de instelling van je toestel.', style: K.small(Device.isTv)),
          ]);
        },
      );
}

/// Which server this is, and where its texts and pictures come from.
class _About extends StatelessWidget {
  const _About();
  @override
  Widget build(BuildContext context) => const _Settings('Over Kinoko', [Align(alignment: Alignment.centerLeft, child: Padding(padding: EdgeInsets.only(bottom: 16), child: Logo(size: 20))), AboutKinoko()]);
}

/// Every place this account is signed in, with a way to sign each one out.
class _Devices extends StatefulWidget {
  const _Devices();
  @override
  State<_Devices> createState() => _DevicesState();
}

class _DevicesState extends State<_Devices> {
  late Future<Json> _future = api.get('/api/auth/sessions');
  bool _busy = false;

  static String _when(dynamic ts) {
    final d = DateTime.fromMillisecondsSinceEpoch(((ts as num?) ?? 0).toInt() * 1000);
    String two(int n) => n.toString().padLeft(2, '0');
    return '${d.day}-${d.month}-${d.year} ${two(d.hour)}:${two(d.minute)}';
  }

  Future<void> _run(Future<Json> Function() action, String done) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await action();
      if (mounted) showMessage(context, done);
    } catch (e) {
      if (mounted) showMessage(context, e);
    }
    if (mounted) {
      setState(() {
        _busy = false;
        _future = api.get('/api/auth/sessions');
      });
    }
  }

  @override
  Widget build(BuildContext context) => KPage(
        'Apparaten',
        child: Loader<Json>(
          future: _future,
          onRetry: () => setState(() {
            _future = api.get('/api/auth/sessions');
          }),
          builder: (context, d) {
            final sessions = listOf(d['sessions']), tv = Device.isTv;
            return Align(
              alignment: Alignment.topLeft,
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 720),
                child: ListView(padding: EdgeInsets.fromLTRB(K.pad(tv), 4, K.pad(tv), 40), children: [
                  const Text('Hier is je account ingelogd. Herken je er een niet? Log het uit en wijzig je wachtwoord.', style: TextStyle(color: K.muted)),
                  const SizedBox(height: 8),
                  for (final s in sessions)
                    KRow(
                      (s['device'] ?? '').toString().isEmpty ? 'Onbekend apparaat' : s['device'].toString(),
                      sub: 'Laatst gebruikt ${_when(s['last_seen'])}',
                      trailing: s['current'] == true ? const Badge2('Dit apparaat', best: true) : KButton('Uitloggen', onTap: _busy ? null : () => _run(() => api.delete('/api/auth/sessions/${s['id']}'), 'Apparaat uitgelogd')),
                    ),
                  const SizedBox(height: 24),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: KButton('Overal anders uitloggen', icon: Icons.logout_rounded, autofocus: tv, onTap: _busy || sessions.length < 2 ? null : () => _run(() => api.post('/api/auth/sessions/revoke-others', const {}), 'Alle andere apparaten zijn uitgelogd')),
                  ),
                  const SizedBox(height: 12),
                  Text('Een apparaat dat ${d['idleDays'] ?? 90} dagen niet is gebruikt, wordt vanzelf uitgelogd.', style: K.small(tv)),
                ]),
              ),
            );
          },
        ),
      );
}

/// Two-factor sign-in: copy the key into an authenticator app, confirm with a
/// code, keep the recovery codes.
class _TwoFactor extends StatefulWidget {
  const _TwoFactor();
  @override
  State<_TwoFactor> createState() => _TwoFactorState();
}

class _TwoFactorState extends State<_TwoFactor> {
  final _code = TextEditingController();
  final _pass = TextEditingController();
  String? _secret;
  List<String>? _recovery;
  bool _busy = false;
  bool get _on => api.user?['twoFactor'] == true;

  Future<void> _run(Future<void> Function() action) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await action();
    } catch (e) {
      if (mounted) showMessage(context, e);
    }
    if (mounted) setState(() => _busy = false);
  }

  void _copy(String text, String done) {
    Clipboard.setData(ClipboardData(text: text));
    showMessage(context, done);
  }

  @override
  void dispose() {
    _code.dispose();
    _pass.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    const gap = SizedBox(height: 16);
    final List<Widget> children;
    if (_recovery != null) {
      children = [
        const Text('Tweestapsverificatie staat aan', style: K.heading),
        gap,
        const Text('Bewaar deze herstelcodes op een veilige plek. Elke code werkt één keer als je je telefoon kwijt bent. Ze worden niet opnieuw getoond.', style: TextStyle(color: K.muted)),
        gap,
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(color: K.surface2, borderRadius: BorderRadius.circular(K.rControl)),
          child: SelectableText(_recovery!.join('\n'), style: const TextStyle(fontFamily: 'monospace', height: 1.7)),
        ),
        gap,
        KButton('Kopiëren', icon: Icons.copy_rounded, onTap: () => _copy(_recovery!.join('\n'), 'Herstelcodes gekopieerd')),
        gap,
        KButton('Ik heb ze bewaard', primary: true, expand: true, autofocus: Device.isTv, onTap: () => Navigator.pop(context)),
      ];
    } else if (_on) {
      children = [
        const Text('Staat aan: bij het inloggen vraagt Kinoko om een code uit je authenticator-app.', style: TextStyle(color: K.muted)),
        gap,
        KField('Wachtwoord', controller: _pass, obscure: true),
        gap,
        KField('Code uit de app', controller: _code, help: 'Of een herstelcode'),
        gap,
        KButton('Uitzetten', expand: true, busy: _busy, onTap: () => _run(() async {
              await api.post('/api/auth/2fa/disable', {'password': _pass.text, 'code': _code.text.trim()});
              await api.refreshUser();
              if (context.mounted) {
                showMessage(context, 'Tweestapsverificatie uitgezet');
                Navigator.pop(context);
              }
            })),
      ];
    } else if (_secret == null) {
      children = [
        const Text('Naast je wachtwoord vraagt Kinoko dan om een code uit een authenticator-app (Aegis, Google Authenticator, 1Password…).', style: TextStyle(color: K.muted)),
        gap,
        KButton('Instellen', primary: true, expand: true, busy: _busy, autofocus: Device.isTv, onTap: () => _run(() async {
              final r = await api.post('/api/auth/2fa/setup', const {});
              setState(() => _secret = r['secret'].toString());
            })),
      ];
    } else {
      children = [
        const Text('Voeg in je authenticator-app een account toe met deze sleutel (type: tijdgebaseerd):', style: TextStyle(color: K.muted)),
        gap,
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(color: K.surface2, borderRadius: BorderRadius.circular(K.rControl)),
          child: SelectableText(_secret!, style: const TextStyle(fontFamily: 'monospace', fontSize: 16, letterSpacing: 1.2)),
        ),
        gap,
        KButton('Sleutel kopiëren', icon: Icons.copy_rounded, onTap: () => _copy(_secret!, 'Sleutel gekopieerd')),
        gap,
        KField('Code die de app nu toont', controller: _code, keyboardType: TextInputType.number),
        gap,
        KButton('Aanzetten', primary: true, expand: true, busy: _busy, onTap: () => _run(() async {
              final r = await api.post('/api/auth/2fa/enable', {'code': _code.text.trim()});
              await api.refreshUser();
              setState(() => _recovery = [for (final c in listOf2(r['recoveryCodes'])) c.toString()]);
            })),
      ];
    }
    return _Settings('Tweestapsverificatie', [const SizedBox(height: 4), ...children]);
  }
}
