import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getBlockDropPosition,
  getSwipeIndentAction,
  isMobileDoubleTap,
} from './blockNodeInteractionLogic.ts';

test('desktop drop zones preserve the top, center, and bottom thresholds', () => {
  assert.equal(getBlockDropPosition(27, 0, 100), 'before');
  assert.equal(getBlockDropPosition(28, 0, 100), 'inside');
  assert.equal(getBlockDropPosition(72, 0, 100), 'inside');
  assert.equal(getBlockDropPosition(73, 0, 100), 'after');
  assert.equal(getBlockDropPosition(9, 10, 0), 'before');
});

test('mobile horizontal swipes indent or outdent only past the existing threshold', () => {
  assert.equal(getSwipeIndentAction(44), null);
  assert.equal(getSwipeIndentAction(45), 'indent');
  assert.equal(getSwipeIndentAction(-44), null);
  assert.equal(getSwipeIndentAction(-45), 'outdent');
});

test('mobile edit activation recognizes only a second tap inside 280ms', () => {
  assert.equal(isMobileDoubleTap(1000, 720), false);
  assert.equal(isMobileDoubleTap(1000, 721), true);
  assert.equal(isMobileDoubleTap(1000, 999), true);
  assert.equal(isMobileDoubleTap(1000, 0), false);
});
