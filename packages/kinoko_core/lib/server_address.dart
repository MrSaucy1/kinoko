// From what somebody types ("192.168.1.5", "nas.lan:8096", "kinoko.example.org/")
// to the addresses worth trying, best one first. Session.connect asks them all
// and keeps the one that answers. Pure functions: every habit we know of is a
// line in test/server_address_test.dart.

/// The port Kinoko listens on unless the owner chose another one.
const defaultPort = 8096;

final _ipv4 = RegExp(r'^\d{1,3}(\.\d{1,3}){3}$');
final _homeName = RegExp(r'\.(local|lan|home|internal|intranet|localdomain|home\.arpa|fritz\.box|ts\.net)$');

/// Does this name or number belong to a home network, where https is rare?
bool isLocalHost(String host) => host.contains(':') || _ipv4.hasMatch(host) || !host.contains('.') || _homeName.hasMatch(host);

/// The addresses [input] may stand for, without a trailing slash. A scheme or port that was typed is
/// respected; what was left out is filled in with what is most likely. Empty when it is no address at all.
List<String> serverAddresses(String input) {
  var text = input.trim();
  final typed = RegExp(r'^([a-z][a-z0-9+.-]*)://', caseSensitive: false).firstMatch(text);
  final scheme = typed?.group(1)!.toLowerCase();
  if (typed != null) text = text.substring(typed.end);
  if (scheme != null && scheme != 'http' && scheme != 'https') return const [];
  text = text.split(RegExp(r'[?#]')).first;
  final slash = text.indexOf('/');
  var authority = slash < 0 ? text : text.substring(0, slash);
  // "fd00::5" without the brackets an address needs.
  if (!authority.startsWith('[') && ':'.allMatches(authority).length > 1) authority = '[$authority]';
  final Uri uri;
  try {
    uri = Uri.parse('x://$authority');
    if (uri.host.isEmpty || uri.host.contains(RegExp(r'[\s%]')) || (uri.hasPort && (uri.port < 1 || uri.port > 65535))) return const [];
  } on FormatException {
    return const [];
  }
  final host = uri.host.toLowerCase(), local = isLocalHost(host), port = uri.hasPort ? uri.port : null;
  final path = slash < 0 ? '' : text.substring(slash).replaceAll(RegExp(r'/+$'), '');

  String at(String scheme, int? port, String path) {
    final usual = port == null || port == (scheme == 'https' ? 443 : 80);
    return '$scheme://${host.contains(':') ? '[$host]' : host}${usual ? '' : ':$port'}$path';
  }

  List<String> on(String path) {
    if (scheme != null) {
      // "http://192.168.1.5" is port 80; many people simply forget to add Kinoko's own port.
      return [at(scheme, port, path), if (scheme == 'http' && port == null) at('http', defaultPort, path)];
    }
    if (port == 443) return [at('https', port, path)];
    if (port == 80) return [at('http', port, path)];
    // Kinoko itself speaks http; https on a port of one's own means there is a proxy in front.
    if (port != null) return local ? [at('http', port, path), at('https', port, path)] : [at('https', port, path), at('http', port, path)];
    // A name on the internet without a port: never fall back to an unencrypted connection by ourselves.
    if (!local) return [at('https', null, path)];
    // A path means a proxy on the usual port.
    return path.isEmpty ? [at('http', defaultPort, path), at('http', null, path), at('https', null, path)] : [at('http', null, path), at('https', null, path), at('http', defaultPort, path)];
  }

  // Copied from the browser, an address ends in the page that was open ("/login"): also try without it.
  return {...on(path), if (path.isNotEmpty) ...on('')}.toList();
}
