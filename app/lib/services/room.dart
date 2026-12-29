import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import '../core/api.dart';

class RoomMessage {
  final String from;
  final String text;
  final bool system;
  RoomMessage(this.from, this.text, {this.system = false});
}

/// Client side of Watch Together: one shared play/pause/seek state per room.
/// Reconnects by itself; the server's state is applied again afterwards.
class WatchRoom extends ChangeNotifier {
  final String code;
  final String? guest;
  final WebSocketChannel Function(Uri) _open;
  WatchRoom(this.code, {this.guest, WebSocketChannel Function(Uri)? open}) : _open = open ?? WebSocketChannel.connect;

  static const _delays = [1, 2, 4, 8, 15, 30];

  WebSocketChannel? _ch;
  StreamSubscription<dynamic>? _sub;
  Timer? _ping, _retry;
  int _attempt = 0;
  bool _alive = true, _told = false, _disposed = false;
  num _lastChat = 0;
  String? me;
  List<Json> members = [];
  final List<RoomMessage> log = [];
  bool connected = false;

  /// The room is gone or we may not be in it: no use trying again.
  bool closed = false;

  /// playing, position (seconds); [by] is null when it is the state found on connecting.
  void Function(bool playing, double position, String? by, String? action)? onState;

  /// Something else plays now. [mine]: we asked for it; [voted]: the vote decided.
  void Function(Json room, {required bool mine, required bool voted})? onLoad;
  void Function(String emoji)? onReaction;

  /// Watch Night vote while the room has no film yet; null once a film plays.
  Json? vote;
  int? myVote;

  /// One member acts for everyone when something has to happen once, like
  /// starting the next episode: the first account in the list.
  bool get leader {
    final ids = [for (final m in members) if (m['guest'] != true) m['id'].toString()]..sort();
    return me != null && (ids.isEmpty || ids.first == me);
  }

  void connect() {
    if (_disposed || closed) return;
    _retry?.cancel();
    final q = guest != null ? 'guest=${Uri.encodeComponent(guest!)}' : 'token=${Uri.encodeComponent(api.token)}';
    try {
      final ch = _open(Uri.parse(api.wsUrl('/api/watch/$code/ws?$q')));
      _ch = ch;
      ch.ready.then((_) {}, onError: (_) {}); // a failure also ends the stream
      _sub = ch.stream.listen(_onMessage, onDone: () => _lost(ch), onError: (_) => _lost(ch));
      _alive = true;
      _ping?.cancel();
      // Keeps proxies from closing a quiet room, and notices a dead connection.
      _ping = Timer.periodic(const Duration(seconds: 30), (_) {
        if (!_alive) return _lost(ch);
        _alive = false;
        ch.sink.add(jsonEncode({'t': 'ping'}));
      });
    } catch (_) {
      _lost(_ch);
    }
  }

  void _lost(WebSocketChannel? ch) {
    if (_disposed || ch != _ch) return;
    final code = ch?.closeCode;
    _ping?.cancel();
    _sub?.cancel();
    ch?.sink.close();
    _ch = null;
    connected = false;
    if (code == 4001 || code == 4003) {
      closed = true;
      _say(code == 4003 ? 'Je account heeft geen toegang tot wat hier wordt gekeken.' : 'Deze kijksessie bestaat niet meer.');
      return;
    }
    if (!_told) _say('Verbinding met de kijksessie verbroken. Opnieuw verbinden…');
    _told = true;
    _retry = Timer(Duration(seconds: _delays[math.min(_attempt++, _delays.length - 1)]), connect);
    notifyListeners();
  }

  void _say(String text) {
    log.add(RoomMessage('', text, system: true));
    notifyListeners();
  }

  void _chat(Json c) {
    final at = c['at'] as num? ?? 0;
    if (at > 0 && at <= _lastChat) return; // shown before the connection dropped
    if (at > 0) _lastChat = at;
    log.add(RoomMessage((c['from'] ?? '').toString(), (c['text'] ?? '').toString()));
  }

  void _onMessage(dynamic raw) {
    _alive = true;
    final Json m;
    try {
      m = jsonDecode(raw as String) as Json;
    } catch (_) {
      return;
    }
    final state = m['state'] as Json?;
    switch (m['t']) {
      case 'hello':
        final again = _told;
        connected = true;
        _told = false;
        _attempt = 0;
        me = m['you'] as String?;
        final r = m['room'] as Json?;
        members = listOf(r?['members']);
        vote = r?['fileId'] == null ? (r?['vote'] as Json?) : null;
        listOf(m['chat']).forEach(_chat);
        log.add(RoomMessage('', again ? 'Weer verbonden.' : vote != null ? 'Stem op een film; chatten kan alvast.' : 'Je kijkt nu samen. Iedereen kan pauzeren en spoelen.', system: true));
        // While we were away the room may have moved on to something else.
        if (again && r != null && vote == null) onLoad?.call(r, mine: false, voted: false);
        if (state != null && vote == null) onState?.call(state['playing'] == true, numOf(state['position']), null, null);
      case 'members':
        members = listOf(m['members']);
        if (m['joined'] != null) log.add(RoomMessage('', '${m['joined']} kijkt mee', system: true));
        if (m['left'] != null) log.add(RoomMessage('', '${m['left']} is weg', system: true));
      case 'state':
        if (m['byId'] != me && state != null) onState?.call(state['playing'] == true, numOf(state['position']), m['by'] as String?, m['action'] as String?);
      case 'load':
        final room = m['room'] as Json?;
        if (vote != null && m['winner'] != null) log.add(RoomMessage('', 'Gekozen: ${m['winner']}', system: true));
        vote = null;
        if (room != null) onLoad?.call(room, mine: m['byId'] == me, voted: m['winner'] != null);
      case 'vote':
        if (vote != null) vote = m['vote'] as Json?;
      case 'slow':
        log.add(RoomMessage('', 'Rustig aan — je stuurt te snel achter elkaar.', system: true));
      case 'chat':
        _chat(m);
      case 'react':
        onReaction?.call((m['emoji'] ?? '').toString());
      case 'pong':
        return;
    }
    notifyListeners();
  }

  /// False when there is no connection; nothing is queued.
  bool _send(Json m) {
    if (connected) _ch?.sink.add(jsonEncode(m));
    return connected;
  }

  bool play(double position) => _send({'t': 'play', 'position': position});
  bool pause(double position) => _send({'t': 'pause', 'position': position});
  bool seek(double position) => _send({'t': 'seek', 'position': position});
  bool load(int fileId) => _send({'t': 'load', 'fileId': fileId});
  void chat(String text) {
    if (!_send({'t': 'chat', 'text': text})) _say('Niet verstuurd: geen verbinding met de kijksessie.');
  }

  void react(String emoji) => _send({'t': 'react', 'emoji': emoji});
  void castVote(int titleId) {
    myVote = titleId;
    _send({'t': 'vote', 'titleId': titleId});
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    connected = false;
    _ping?.cancel();
    _retry?.cancel();
    _sub?.cancel();
    _ch?.sink.close();
    super.dispose();
  }
}
