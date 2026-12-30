import '../core/api.dart';

/// A long-running series is large. The server sends the season to continue in
/// and only names the others; older servers ignore the question and send all.
String titlePath(int titleId, {int? season}) => '/api/titles/$titleId?season=${season ?? 'next'}';

String seasonName(Object? season) => season == 0 ? 'Specials' : 'Seizoen $season';

/// Whether the episodes of this season still have to be asked for.
bool seasonMissing(Json season) => listOf(season['episodes']).isEmpty && numOf(season['count']) > 0;

/// Fills in the episodes of one season of a title.
Future<void> loadSeason(int titleId, Json season) async {
  final d = await api.get(titlePath(titleId, season: (season['season'] as num).toInt()));
  final found = listOf(d['seasons']).where((s) => s['season'] == season['season']).firstOrNull;
  season['episodes'] = found?['episodes'] ?? const <dynamic>[];
  if (listOf(season['episodes']).isEmpty) season['count'] = 0; // gone meanwhile
}

/// Why there is nothing to play; null when there is.
String? unavailableMessage(Json title) {
  final said = (title['unavailable'] as Json?)?['message']?.toString() ?? '';
  if (title['kind'] == 'show') {
    if (listOf(title['seasons']).isNotEmpty) return null;
  } else if (listOf(title['versions']).isNotEmpty) {
    return null;
  }
  return said.isNotEmpty ? said : 'Deze titel is nu niet beschikbaar: de server heeft er geen bestand (meer) van.';
}

/// The episodes that are away for now, in one line; '' when none are.
String unavailableEpisodes(Json title, {int max = 20}) {
  final away = listOf(title['unavailableEpisodes']);
  if (away.isEmpty) return '';
  final names = [for (final e in away.take(max)) 'S${e['season']} A${e['episode']}'].join(', ');
  return 'Nu niet beschikbaar: $names${away.length > max ? ' en nog ${away.length - max}' : ''}';
}
