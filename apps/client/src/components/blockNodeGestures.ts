import type React from 'react';
import { getSwipeIndentAction } from './blockNodeInteractionLogic.ts';

interface Point { x: number; y: number }
interface Ref<T> { current: T }

export interface BlockNodeGestureDependencies {
  blockId: string;
  isMobile: boolean;
  isZoomRoot: boolean;
  isEditing: boolean;
  hasSelection: boolean;
  touchStartRef: Ref<Point | null>;
  longPressTimerRef: Ref<ReturnType<typeof setTimeout> | null>;
  suppressClickUntilRef: Ref<number>;
  swipeDelta: number;
  setSwipeDelta(value: number): void;
  selectBlock(id: string): void;
  setMobileComposerMode(mode: { kind: 'menu'; nodeId: string }): void;
  indent(id: string): void;
  outdent(id: string): void;
}

export function createBlockNodeGestureHandlers(deps: BlockNodeGestureDependencies) {
  const cancelLongPress = () => {
    if (deps.longPressTimerRef.current) {
      clearTimeout(deps.longPressTimerRef.current);
      deps.longPressTimerRef.current = null;
    }
  };

  const onTouchStart = (event: React.TouchEvent) => {
    if (!deps.isMobile || event.touches.length !== 1) return;
    deps.touchStartRef.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    if (deps.isZoomRoot || deps.isEditing || deps.hasSelection) return;
    cancelLongPress();
    deps.longPressTimerRef.current = setTimeout(() => {
      deps.longPressTimerRef.current = null;
      deps.touchStartRef.current = null;
      deps.setSwipeDelta(0);
      deps.suppressClickUntilRef.current = Date.now() + 500;
      try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
      try { navigator.vibrate?.(16); } catch { /* unsupported */ }
      deps.selectBlock(deps.blockId);
      deps.setMobileComposerMode({ kind: 'menu', nodeId: deps.blockId });
    }, 360);
  };

  const onTouchMove = (event: React.TouchEvent) => {
    if (!deps.isMobile || !deps.touchStartRef.current || event.touches.length !== 1) return;
    const dx = event.touches[0].clientX - deps.touchStartRef.current.x;
    const dy = event.touches[0].clientY - deps.touchStartRef.current.y;
    if (Math.hypot(dx, dy) > 8) cancelLongPress();
    if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 14) {
      deps.setSwipeDelta(Math.max(-64, Math.min(64, dx)));
    }
  };

  const onTouchEnd = () => {
    cancelLongPress();
    if (!deps.isMobile || !deps.touchStartRef.current) return;
    const action = getSwipeIndentAction(deps.swipeDelta);
    if (action === 'indent') deps.indent(deps.blockId);
    else if (action === 'outdent') deps.outdent(deps.blockId);
    deps.touchStartRef.current = null;
    deps.setSwipeDelta(0);
  };

  return { onTouchStart, onTouchMove, onTouchEnd };
}
