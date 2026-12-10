import test from 'node:test';
import assert from 'node:assert/strict';
import { virtualRange, TRACK_ROW_HEIGHT } from '../src/lib/virtualRange.ts';

test('a large list mounts only nearby rows while preserving full indices', () => {
  const range = virtualRange(10_000, 64_000, 64_800);
  assert.ok(range.start <= 1000 && range.end > 1012);
  assert.ok(range.end - range.start < 50);
  assert.equal(1000 * TRACK_ROW_HEIGHT, 64_000);
});

test('ranges clamp to the beginning and end', () => {
  assert.deepEqual(virtualRange(300, -400, 200), { start: 0, end: 12 });
  assert.deepEqual(virtualRange(300, 30_000, 31_000), { start: 300, end: 300 });
});
