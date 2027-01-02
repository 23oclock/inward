export type BlockDropPosition = 'before' | 'after' | 'inside';
export type SwipeIndentAction = 'indent' | 'outdent' | null;

export function getBlockDropPosition(clientY: number, top: number, height: number): BlockDropPosition {
  const ratio = (clientY - top) / Math.max(1, height);
  if (ratio < 0.28) return 'before';
  if (ratio > 0.72) return 'after';
  return 'inside';
}

export function getSwipeIndentAction(deltaX: number): SwipeIndentAction {
  if (deltaX > 44) return 'indent';
  if (deltaX < -44) return 'outdent';
  return null;
}

export function isMobileDoubleTap(now: number, previousTapAt: number, windowMs = 280): boolean {
  return previousTapAt > 0 && now - previousTapAt < windowMs;
}
