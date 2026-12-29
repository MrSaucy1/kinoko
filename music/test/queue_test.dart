import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:kinoko_music/data/models.dart';
import 'package:kinoko_music/player/queue.dart';

import 'support/fakes.dart';

QueueEntry e(int id) => QueueEntry(Track.fromJson(trackJson(id)));
List<int> ids(PlayQueue q) => [for (final x in q.items) x.track.id];

void main() {
  test('"speel hierna" is really next, also while shuffling', () {
    for (var seed = 0; seed < 20; seed++) {
      final q = PlayQueue()..set([for (var i = 1; i <= 10; i++) e(i)], 4);
      q.shuffle(Random(seed));
      expect(q.current!.track.id, 5);
      expect(ids(q).toSet().length, 10);
      q.insertNext([e(99)]);
      expect(q[q.nextIndex()!].track.id, 99);
      q.unshuffle();
      expect(ids(q), [1, 2, 3, 4, 5, 99, 6, 7, 8, 9, 10]);
      expect(q.current!.track.id, 5);
    }
  });

  test('added while shuffling: still to come, never in the part already played', () {
    final q = PlayQueue()..set([e(1), e(2), e(3)], 2);
    q.shuffle(Random(1));
    q.index = 2;
    q.append([e(4)]);
    expect(q.items.last.track.id, 4);
  });

  test('removing and moving around the current song keeps it current', () {
    final q = PlayQueue()..set([for (var i = 1; i <= 5; i++) e(i)], 2);
    q.removeAt(0);
    expect([q.current!.track.id, q.index], [3, 1]);
    q.move(3, 0);
    expect([ids(q), q.current!.track.id], [[5, 2, 3, 4], 3]);
    q.move(q.index, 3);
    expect([ids(q), q.index], [[5, 2, 4, 3], 3]);
    q.removeAt(3); // the current one, at the end
    expect(q.current!.track.id, 4);
  });

  test('the same song twice keeps two places', () {
    final q = PlayQueue()..set([e(1), e(2), e(1)], 2);
    q.shuffle(Random(3));
    q.unshuffle();
    expect([ids(q), q.index], [[1, 2, 1], 2]);
  });

  test('recovery: waits longer and longer, and gives up after some ten minutes', () {
    final p = RecoveryPlan();
    var total = Duration.zero, last = Duration.zero;
    for (Duration? w; (w = p.offline()) != null; last = w!) {
      expect(w! >= last, isTrue);
      total += w;
    }
    expect(total.inMinutes, inInclusiveRange(8, 12));
  });

  test('recovery: a broken song is skipped after two tries, three in a row is enough', () {
    final p = RecoveryPlan();
    RecoveryStep fail(int s) => p.failed(s, Duration.zero);
    expect([fail(1), fail(1), fail(2), fail(2), fail(3), fail(3)], [RecoveryStep.retry, RecoveryStep.skip, RecoveryStep.retry, RecoveryStep.skip, RecoveryStep.retry, RecoveryStep.stop]);
    // The same song failing at quite another spot is the connection, not the file.
    final q = RecoveryPlan();
    expect(q.failed(1, Duration.zero), RecoveryStep.retry);
    expect(q.failed(1, const Duration(minutes: 1)), RecoveryStep.retry);
  });
}
