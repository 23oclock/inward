/**
 * Semantic Theme Tokens API for Inward's warm-paper UI.
 *
 * Plugins and host preferences can read or override these tokens without
 * mutating hardcoded component styles. Defaults match AGENTS.md §3.1.
 */
export interface InwardThemeTokens {
  /** Main canvas background (warm paper). */
  canvasBg: string;
  /** Left navigation sidebar background. */
  leftSidebarBg: string;
  /** Right reference sidebar background. */
  rightSidebarBg: string;
  /** Primary body text color. */
  textPrimary: string;
  /** Secondary / muted text color. */
  textMuted: string;
  /** Subtle divider and card border color. */
  borderSubtle: string;
  /** Primary warm-amber accent color for links and active indicators. */
  accent: string;
  /** Base editor and preview font size. */
  fontSize: string;
  /** Base editor and preview line height. */
  lineHeight: string;
  /** Outline indentation step per nesting level. */
  indentStep: string;
  /** Default vertical guide line color for outline indentation. */
  threadLineColor: string;
  /** Highlighted L-shaped bullet threading color for active ancestor path. */
  threadActiveColor: string;
}

export const DEFAULT_THEME_TOKENS: Readonly<InwardThemeTokens> = {
  canvasBg: '#fbfaf8',
  leftSidebarBg: '#f6f4f0',
  rightSidebarBg: '#f8f7f4',
  textPrimary: '#292524',
  textMuted: '#78716c',
  borderSubtle: 'rgba(231, 229, 228, 0.7)',
  accent: '#92400e',
  fontSize: '15px',
  lineHeight: '24px',
  indentStep: '24px',
  threadLineColor: 'rgba(214, 211, 209, 0.75)',
  threadActiveColor: 'rgba(245, 158, 11, 0.9)',
};

export const THEME_TOKEN_CSS_VARS: Readonly<Record<keyof InwardThemeTokens, string>> = {
  canvasBg: '--inward-canvas-bg',
  leftSidebarBg: '--inward-left-sidebar-bg',
  rightSidebarBg: '--inward-right-sidebar-bg',
  textPrimary: '--inward-text-primary',
  textMuted: '--inward-text-muted',
  borderSubtle: '--inward-border-subtle',
  accent: '--inward-accent',
  fontSize: '--inward-font-size',
  lineHeight: '--inward-line-height',
  indentStep: '--inward-indent-step',
  threadLineColor: '--inward-thread-line-color',
  threadActiveColor: '--inward-thread-active-color',
};

let activeThemeTokens: InwardThemeTokens = { ...DEFAULT_THEME_TOKENS };

function resolveTargetElement(root?: HTMLElement | null): HTMLElement | null {
  if (root !== undefined) return root;
  if (typeof document !== 'undefined') return document.documentElement;
  return null;
}

function syncCssVariables(tokens: InwardThemeTokens, target: HTMLElement | null): void {
  if (!target) return;
  const keys = Object.keys(THEME_TOKEN_CSS_VARS) as Array<keyof InwardThemeTokens>;
  for (const key of keys) {
    target.style.setProperty(THEME_TOKEN_CSS_VARS[key], tokens[key]);
  }
}

/**
 * Merges partial theme token overrides into the active theme and writes
 * the corresponding `--inward-*` CSS custom properties to the root element.
 */
export function applyThemeTokens(
  partial: Partial<InwardThemeTokens>,
  root?: HTMLElement | null,
): InwardThemeTokens {
  activeThemeTokens = {
    ...activeThemeTokens,
    ...partial,
  };
  syncCssVariables(activeThemeTokens, resolveTargetElement(root));
  return { ...activeThemeTokens };
}

/**
 * Restores all theme tokens to `DEFAULT_THEME_TOKENS` and updates CSS variables.
 */
export function resetThemeTokens(root?: HTMLElement | null): InwardThemeTokens {
  activeThemeTokens = { ...DEFAULT_THEME_TOKENS };
  syncCssVariables(activeThemeTokens, resolveTargetElement(root));
  return { ...activeThemeTokens };
}

/**
 * Returns a snapshot of the currently active theme tokens.
 */
export function getActiveThemeTokens(): InwardThemeTokens {
  return { ...activeThemeTokens };
}
