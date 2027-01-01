import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDeterministicClock,
  createDeterministicIdGen,
  createTestPureCtx,
} from './testUtils.ts';

test('deterministic ID generator produces predictable sequential IDs', () => {
  const nextId = createDeterministicIdGen('node');
  assert.equal(nextId(), 'node_1');
  assert.equal(nextId(), 'node_2');
  assert.equal(nextId(), 'node_3');
});

test('deterministic clock advances monotonically and supports set()', () => {
  const clock = createDeterministicClock(10_000, 500);
  assert.equal(clock.now(), 10_000);
  assert.equal(clock.advance(), 10_500);
  assert.equal(clock.advance(250), 10_750);
  clock.set(20_000);
  assert.equal(clock.now(), 20_000);
});

test('createTestPureCtx tracks now, today, and produces frozen snapshots', () => {
  const ctx = createTestPureCtx({ startMs: 5_000, today: '2027-01-01', idPrefix: 'id' });
  assert.equal(ctx.now, 5_000);
  assert.equal(ctx.today, '2027-01-01');
  assert.equal(ctx.nextId(), 'id_1');

  ctx.advance(1_500);
  ctx.setToday('2027-01-02');
  assert.equal(ctx.now, 6_500);
  assert.equal(ctx.today, '2027-01-02');

  const snap = ctx.snapshot();
  assert.equal(Object.isFrozen(snap), true);
  assert.equal(snap.now, 6_500);
  assert.equal(snap.today, '2027-01-02');
  assert.equal(snap.nextId(), 'id_2');

  // Mutating ctx later does not mutate the captured snapshot values
  ctx.setNow(99_000);
  ctx.setToday('2027-01-03');
  assert.equal(snap.now, 6_500);
  assert.equal(snap.today, '2027-01-02');
});
