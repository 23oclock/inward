/**
 * Persisted UI display preferences:
 * 1. Desktop UI zoom (`Ctrl +` / `Ctrl -` / `Ctrl 0`, unconstrained upper bound)
 *    with viewport coordinate helpers so fixed portals stay pixel-accurate at any zoom level.
 * 2. Cross-platform editor/body font size adjustable from Settings menu (12px ~ 24px).
 */

const UI_ZOOM_STORAGE_KEY = 'inward_ui_zoom_v1';
const FONT_SIZE_STORAGE_KEY = 'inward_font_size_v1';
const UI_FONT_SIZE_STORAGE_KEY = 'inward_ui_font_size_v1';
const VIM_MODE_STORAGE_KEY = 'inward_vim_mode_v1';
const ORG_CYCLE_MODE_STORAGE_KEY = 'inward_org_cycle_mode_v1';
const FULL_WIDTH_STORAGE_KEY = 'inward_full_width_v1';
const MOBILE_PADDING_STORAGE_KEY = 'inward_mobile_padding_v1';

export const MIN_UI_ZOOM = 0.5;
export const DEFAULT_FONT_SIZE = 15;
export const MIN_FONT_SIZE = 12;
export const MAX_FONT_SIZE = 24;
export const DEFAULT_UI_FONT_SIZE = 13;
export const MIN_UI_FONT_SIZE = 11;
export const MAX_UI_FONT_SIZE = 20;
export const DEFAULT_MOBILE_PADDING = 14;
export const MIN_MOBILE_PADDING = 0;
export const MAX_MOBILE_PADDING = 28;

let currentUiZoom = 1;

export function loadUiZoom(): number {
  try {
    const raw = Number(localStorage.getItem(UI_ZOOM_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= MIN_UI_ZOOM && raw <= 10) {
      return Math.round(raw * 100) / 100;
    }
  } catch {
    // ignore
  }
  return 1;
}

export function getCurrentUiZoom(): number {
  return currentUiZoom;
}

export function applyUiZoom(zoom: number): number {
  const clamped = Math.max(MIN_UI_ZOOM, Math.round(zoom * 10) / 10);
  currentUiZoom = clamped;
  (document.documentElement.style as CSSStyleDeclaration & { zoom?: string }).zoom =
    clamped === 1 ? '' : String(clamped);
  try {
    localStorage.setItem(UI_ZOOM_STORAGE_KEY, String(clamped));
  } catch {
    // ignore
  }
  return clamped;
}

/**
 * Convert raw browser clientX/clientY or DOMRect coordinates into CSS coordinates
 * for `position: fixed` elements rendered inside a zoomed `<html>` root.
 */
export function getZoomedViewportSize(): { width: number; height: number } {
  const z = getCurrentUiZoom() || 1;
  return {
    width: window.innerWidth / z,
    height: window.innerHeight / z,
  };
}

export function toZoomedPoint(x: number, y: number): { x: number; y: number } {
  const z = getCurrentUiZoom() || 1;
  return { x: x / z, y: y / z };
}

export function toZoomedRect(rect: {
  top: number;
  bottom: number;
  left: number;
  right: number;
}): { top: number; bottom: number; left: number; right: number } {
  const z = getCurrentUiZoom() || 1;
  return {
    top: rect.top / z,
    bottom: rect.bottom / z,
    left: rect.left / z,
    right: rect.right / z,
  };
}

export function loadFontSize(): number {
  try {
    const raw = Number(localStorage.getItem(FONT_SIZE_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= MIN_FONT_SIZE && raw <= MAX_FONT_SIZE) {
      return Math.round(raw);
    }
  } catch {
    // ignore
  }
  return DEFAULT_FONT_SIZE;
}

export function applyFontSize(px: number): number {
  const clamped = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(px)));
  const lineHeight = Math.round(clamped * 1.6);
  const root = document.documentElement;
  root.style.setProperty('--inward-font-size', `${clamped}px`);
  root.style.setProperty('--inward-line-height', `${lineHeight}px`);
  root.style.setProperty('--inward-title-font-size', `${Math.round(clamped * 1.6)}px`);
  root.style.setProperty('--inward-title-font-size-mobile', `${Math.round(clamped * 1.4)}px`);
  try {
    localStorage.setItem(FONT_SIZE_STORAGE_KEY, String(clamped));
  } catch {
    // ignore
  }
  return clamped;
}

export function loadUiFontSize(): number {
  try {
    const raw = Number(localStorage.getItem(UI_FONT_SIZE_STORAGE_KEY));
    if (Number.isFinite(raw) && raw >= MIN_UI_FONT_SIZE && raw <= MAX_UI_FONT_SIZE) {
      return Math.round(raw);
    }
  } catch {
    // ignore
  }
  return DEFAULT_UI_FONT_SIZE;
}

export function applyUiFontSize(px: number): number {
  const clamped = Math.max(MIN_UI_FONT_SIZE, Math.min(MAX_UI_FONT_SIZE, Math.round(px)));
  const root = document.documentElement;
  root.style.setProperty('--inward-ui-font-size', `${clamped}px`);
  root.style.setProperty('--inward-ui-font-size-sm', `${Math.max(10, clamped - 2)}px`);
  try {
    localStorage.setItem(UI_FONT_SIZE_STORAGE_KEY, String(clamped));
  } catch {
    // ignore
  }
  return clamped;
}

export function loadVimMode(): boolean {
  try {
    return localStorage.getItem(VIM_MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveVimMode(enabled: boolean): void {
  try {
    localStorage.setItem(VIM_MODE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export function loadOrgCycleMode(): boolean {
  try {
    return localStorage.getItem(ORG_CYCLE_MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveOrgCycleMode(enabled: boolean): void {
  try {
    localStorage.setItem(ORG_CYCLE_MODE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export function loadFullWidth(): boolean {
  try {
    return localStorage.getItem(FULL_WIDTH_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveFullWidth(enabled: boolean): void {
  try {
    localStorage.setItem(FULL_WIDTH_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export function loadMobilePadding(): number {
  try {
    const raw = localStorage.getItem(MOBILE_PADDING_STORAGE_KEY);
    if (raw === null) return DEFAULT_MOBILE_PADDING;
    const num = Number(raw);
    if (Number.isFinite(num) && num >= MIN_MOBILE_PADDING && num <= MAX_MOBILE_PADDING) {
      return Math.round(num);
    }
  } catch {
    // ignore
  }
  return DEFAULT_MOBILE_PADDING;
}

export function applyMobilePadding(px: number): number {
  const clamped = Math.max(MIN_MOBILE_PADDING, Math.min(MAX_MOBILE_PADDING, Math.round(px)));
  document.documentElement.style.setProperty('--inward-mobile-padding', `${clamped}px`);
  try {
    localStorage.setItem(MOBILE_PADDING_STORAGE_KEY, String(clamped));
  } catch {
    // ignore
  }
  return clamped;
}


const TABLE_COLLAPSED_GROUPS_KEY = 'inward_table_collapsed_groups_v1';
const MAX_COLLAPSED_GROUP_SCOPES = 200;

export function buildTableGroupScopeKey(viewId: string, groupBy: string | null): string {
  return `${viewId}::${groupBy ?? ''}`;
}

export function loadCollapsedTableGroups(scopeKey: string): Set<string> {
  try {
    const raw = localStorage.getItem(TABLE_COLLAPSED_GROUPS_KEY);
    if (!raw) return new Set();
    const map = JSON.parse(raw) as Record<string, unknown>;
    const list = map?.[scopeKey];
    if (!Array.isArray(list)) return new Set();
    return new Set(list.filter((item): item is string => typeof item === 'string'));
  } catch {
    return new Set();
  }
}

export function saveCollapsedTableGroups(scopeKey: string, keys: Set<string>): void {
  try {
    const raw = localStorage.getItem(TABLE_COLLAPSED_GROUPS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string[]>) : {};
    const nextMap: Record<string, string[]> =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...parsed } : {};

    if (keys.size === 0) {
      delete nextMap[scopeKey];
    } else {
      nextMap[scopeKey] = Array.from(keys).slice(0, 200);
    }

    const scopeKeys = Object.keys(nextMap);
    if (scopeKeys.length > MAX_COLLAPSED_GROUP_SCOPES) {
      for (const oldKey of scopeKeys.slice(0, scopeKeys.length - MAX_COLLAPSED_GROUP_SCOPES)) {
        delete nextMap[oldKey];
      }
    }

    localStorage.setItem(TABLE_COLLAPSED_GROUPS_KEY, JSON.stringify(nextMap));
  } catch {
    // ignore
  }
}


export function detectTouchMobile(hasNativeAndroid = false): boolean {
  if (typeof window === 'undefined') return false;
  if (hasNativeAndroid) return true;
  const coarseNoHover =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse) and (hover: none)').matches;
  const mobileUa = /Android|iPhone|iPod|Mobile/i.test(navigator.userAgent ?? '');
  return coarseNoHover || mobileUa;
}

export function isTouchMobileViewport(hasNativeAndroid = false): boolean {
  if (typeof window === 'undefined') return false;
  return detectTouchMobile(hasNativeAndroid) && window.innerWidth < 1024;
}
