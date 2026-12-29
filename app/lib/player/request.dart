import '../core/api.dart';
import '../services/downloads.dart';

/// What to play. Exactly one of: a library title, a room, a download, a channel.
class PlayRequest {
  final int? titleId;
  final int? episodeId;

  /// The season of [episodeId], when known: saves fetching the whole series.
  final int? season;
  final int? fileId;

  /// Null: the viewer's default for this network.
  final String? quality;
  final double? resume;
  final String? roomCode;
  final String? guest;
  final DownloadItem? offline;
  final Json? channel;

  /// Bonus material (trailer, featurette) of a title: plays on its own, no progress kept.
  final Json? extra;

  const PlayRequest({this.titleId, this.episodeId, this.season, this.fileId, this.quality, this.resume, this.roomCode, this.guest, this.offline, this.channel, this.extra});
}
