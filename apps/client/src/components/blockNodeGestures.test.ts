import test from 'node:test';
import assert from 'node:assert/strict';
import { createBlockNodeGestureHandlers } from './blockNodeGestures.ts';

function setup() {
  const calls: unknown[][] = [];
  const touchStartRef = { current: null as { x: number; y: number } | null };
  const longPressTimerRef = { current: null as ReturnType<typeof setTimeout> | null };
  const suppressClickUntilRef = { current: 0 };
  let swipeDelta = 0;
  const handlers = createBlockNodeGestureHandlers({
    blockId: 'mobile-node', isMobile: true, isZoomRoot: false, isEditing: false,
    hasSelection: false, touchStartRef, longPressTimerRef, suppressClickUntilRef,
    swipeDelta,
    setSwipeDelta: (value) => { swipeDelta = value; calls.push(['swipe', value]); },
    selectBlock: (id) => calls.push(['select', id]),
    setMobileComposerMode: (mode) => calls.push(['mode', mode.kind, mode.nodeId]),
    indent: (id) => calls.push(['indent', id]), outdent: (id) => calls.push(['outdent', id]),
  });
  return { handlers, calls, touchStartRef, longPressTimerRef };
}

test('mobile horizontal movement clamps feedback and cancels long press', () => {
  const { handlers, calls, touchStartRef, longPressTimerRef } = setup();
  handlers.onTouchStart({ touches: [{ clientX: 10, clientY: 10 }] } as any);
  assert.ok(longPressTimerRef.current);
  handlers.onTouchMove({ touches: [{ clientX: 100, clientY: 12 }] } as any);
  assert.equal(longPressTimerRef.current, null);
  assert.deepEqual(calls, [['swipe', 64]]);
  assert.deepEqual(touchStartRef.current, { x: 10, y: 10 });
});

test('mobile swipe end indents beyond the threshold and clears gesture state', () => {
  const calls: unknown[][] = [];
  const ref = { current: { x: 0, y: 0 } as { x: number; y: number } | null };
  const endHandlers = createBlockNodeGestureHandlers({
    blockId: 'mobile-node', isMobile: true, isZoomRoot: false, isEditing: false,
    hasSelection: false, touchStartRef: ref, longPressTimerRef: { current: null },
    suppressClickUntilRef: { current: 0 }, swipeDelta: 45, setSwipeDelta: (v) => { calls.push(['swipe', v]); },
    selectBlock: () => {}, setMobileComposerMode: () => {},
    indent: (id) => calls.push(['indent', id]), outdent: (id) => calls.push(['outdent', id]),
  });
  endHandlers.onTouchEnd();
  assert.deepEqual(calls, [['indent', 'mobile-node'], ['swipe', 0]]);
  assert.equal(ref.current, null);
});
