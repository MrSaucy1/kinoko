import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/theme.dart';
import '../widgets/common.dart';

/// First run: the address of the server, then signing in or using an invitation.
class OnboardingScreen extends StatefulWidget {
  const OnboardingScreen({super.key});
  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> {
  late bool _askServer = !api.hasServer;
  late final _url = TextEditingController(text: api.serverUrl);
  final _name = TextEditingController();
  final _pass = TextEditingController();
  final _invite = TextEditingController();
  final _code = TextEditingController();
  bool _busy = false, _withInvite = false, _needCode = false, _showPass = false;
  String? _error;

  @override
  void dispose() {
    for (final c in [_url, _name, _pass, _invite, _code]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _run(Future<void> Function() action) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _connect() => _run(() async {
        if (_url.text.trim().isEmpty) throw ApiException(0, 'Vul het adres van je Kinoko-server in.');
        await api.connect(_url.text);
        if (mounted) setState(() => _askServer = false);
      });

  Future<void> _signIn() => _run(() async {
        if (_withInvite) {
          // Accept a pasted invite link as well as the bare code.
          final code = _invite.text.trim().split('/').last;
          await api.register(code, _name.text.trim(), _pass.text);
        } else {
          final done = await api.login(_name.text.trim(), _pass.text, code: _code.text.trim());
          // The account uses two-factor sign-in: show the code field and wait for it.
          if (!done && mounted) setState(() => _needCode = true);
        }
      });

  @override
  Widget build(BuildContext context) => Scaffold(
        body: SafeArea(
          child: AnimatedSwitcher(
            duration: K.dur(context, KMotion.base),
            child: Center(
              key: ValueKey(_askServer),
              child: SingleChildScrollView(
                padding: EdgeInsets.all(Device.isTv ? 48 : 24),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 440),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
                    const Align(alignment: Alignment.centerLeft, child: Logo(size: 20)),
                    const SizedBox(height: 32),
                    ...(_askServer ? _serverFields() : _loginFields()),
                  ]),
                ),
              ),
            ),
          ),
        ),
      );

  static const _gap = SizedBox(height: 16);

  List<Widget> _serverFields() => [
        const Text('Verbind met je server', style: K.page),
        const SizedBox(height: 8),
        const Text('Vul het adres in dat je van de beheerder kreeg. Het staat ook in het beheer van de server, bij Overzicht.', style: TextStyle(color: K.muted)),
        const SizedBox(height: 24),
        KField('Serveradres', controller: _url, autofocus: !Device.isTv, keyboardType: TextInputType.url, action: TextInputAction.go, onSubmitted: (_) => _connect(), hint: 'kinoko.voorbeeld.nl of 192.168.1.10', error: _error),
        _gap,
        KButton('Verbinden', primary: true, expand: true, busy: _busy, onTap: _connect, autofocus: Device.isTv),
      ];

  List<Widget> _loginFields() => [
        Text(_withInvite ? 'Account aanmaken' : 'Inloggen', style: K.page),
        const SizedBox(height: 8),
        Text(_withInvite ? 'Met de uitnodiging die je kreeg voor ${api.serverName}.' : 'Je account op ${api.serverName}.', style: const TextStyle(color: K.muted)),
        const SizedBox(height: 24),
        if (_withInvite) ...[KField('Uitnodigingscode of -link', controller: _invite), _gap],
        KField('Naam', controller: _name, autofocus: !Device.isTv, action: TextInputAction.next),
        _gap,
        KField(
          'Wachtwoord',
          controller: _pass,
          obscure: !_showPass,
          action: TextInputAction.go,
          onSubmitted: (_) => _signIn(),
          error: _needCode && !_withInvite ? null : _error,
          suffix: IconButton(tooltip: _showPass ? 'Wachtwoord verbergen' : 'Wachtwoord tonen', icon: Icon(_showPass ? Icons.visibility_off_outlined : Icons.visibility_outlined), onPressed: () => setState(() => _showPass = !_showPass)),
        ),
        if (_needCode && !_withInvite) ...[
          _gap,
          KField('Code uit je authenticator-app', controller: _code, autofocus: true, action: TextInputAction.go, onSubmitted: (_) => _signIn(), help: 'Of een herstelcode', error: _error),
        ],
        _gap,
        KButton(_withInvite ? 'Account aanmaken' : 'Inloggen', primary: true, expand: true, busy: _busy, onTap: _signIn, autofocus: Device.isTv),
        const SizedBox(height: 8),
        Wrap(alignment: WrapAlignment.center, children: [
          KButton(_withInvite ? 'Ik heb al een account' : 'Ik heb een uitnodiging', quiet: true, onTap: () => setState(() {
                _withInvite = !_withInvite;
                _error = null;
              })),
          KButton('Andere server', quiet: true, onTap: () => setState(() {
                _askServer = true;
                _error = null;
              })),
        ]),
      ];
}
