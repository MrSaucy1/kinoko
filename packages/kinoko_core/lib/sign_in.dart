import 'package:flutter/material.dart';

import 'api.dart';
import 'theme.dart';
import 'widgets.dart';

/// Server address, then name and password (and the two-factor code when the
/// account asks for it). Shared by the Kinoko apps that have no onboarding of
/// their own. When signing in succeeds, [Session] notifies and the app moves on.
class SignInScreen extends StatefulWidget {
  /// Shown under the logo, e.g. "Music".
  final String subtitle;
  const SignInScreen({super.key, this.subtitle = ''});
  @override
  State<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends State<SignInScreen> {
  late bool _askServer = !api.hasServer;
  final _url = TextEditingController(text: api.serverUrl);
  final _name = TextEditingController();
  final _pass = TextEditingController();
  final _code = TextEditingController();
  bool _busy = false, _needCode = false;
  String? _error;

  Future<void> _run(Future<void> Function() action) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _connect() => _run(() async {
        if (_url.text.trim().isEmpty) throw ApiException(0, 'Vul het adres van je Kinoko-server in.');
        await api.connect(_url.text);
        if (mounted) setState(() => _askServer = false);
      });

  Future<void> _signIn() => _run(() async {
        final done = await api.login(_name.text.trim(), _pass.text, code: _code.text.trim());
        // Two-factor sign-in: show the code field and wait for it.
        if (!done && mounted) setState(() => _needCode = true);
      });

  bool _showPass = false;

  @override
  void dispose() {
    for (final c in [_url, _name, _pass, _code]) {
      c.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    const gap = SizedBox(height: 16);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Row(children: [const Logo(size: 20), if (widget.subtitle.isNotEmpty) Text(' ${widget.subtitle}', style: const TextStyle(fontSize: 20, color: K.muted))]),
                const SizedBox(height: 32),
                if (_askServer) ...[
                  const Text('Waar staat je server?', style: K.page),
                  const SizedBox(height: 8),
                  const Text('Vul het adres in dat je ook in de browser gebruikt.', style: TextStyle(color: K.muted)),
                  const SizedBox(height: 24),
                  KField('Serveradres', controller: _url, autofocus: true, keyboardType: TextInputType.url, action: TextInputAction.go, onSubmitted: (_) => _connect(), hint: 'http://192.168.1.10:8096', error: _error),
                  gap,
                  KButton('Verbinden', primary: true, expand: true, busy: _busy, onTap: _connect),
                ] else ...[
                  const Text('Inloggen', style: K.page),
                  const SizedBox(height: 8),
                  Text('Je account op ${api.serverName}.', style: const TextStyle(color: K.muted)),
                  const SizedBox(height: 24),
                  KField('Naam', controller: _name, autofocus: true, action: TextInputAction.next),
                  gap,
                  KField('Wachtwoord', controller: _pass, obscure: !_showPass, action: TextInputAction.go, onSubmitted: (_) => _signIn(), error: _needCode ? null : _error, suffix: IconButton(tooltip: _showPass ? 'Wachtwoord verbergen' : 'Wachtwoord tonen', icon: Icon(_showPass ? Icons.visibility_off_outlined : Icons.visibility_outlined), onPressed: () => setState(() => _showPass = !_showPass))),
                  if (_needCode) ...[
                    gap,
                    KField('Code uit je authenticator-app', controller: _code, autofocus: true, action: TextInputAction.go, onSubmitted: (_) => _signIn(), help: 'Of een herstelcode', error: _error),
                  ],
                  gap,
                  KButton('Inloggen', primary: true, expand: true, busy: _busy, onTap: _signIn),
                  const SizedBox(height: 8),
                  Center(
                    child: KButton('Andere server', quiet: true, onTap: () => setState(() {
                          _askServer = true;
                          _error = null;
                        })),
                  ),
                ],
              ]),
            ),
          ),
        ),
      ),
    );
  }
}
