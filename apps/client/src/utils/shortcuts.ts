export type ShortcutCategory = 'global' | 'outline' | 'org' | 'vim';
export type ShortcutMode = 'combo' | 'vim-seq';

export type ShortcutId =
  // Global
  | 'search'
  | 'openSettings'
  | 'undo'
  | 'redo'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'navBack'
  | 'navForward'
  | 'toggleLeftSidebar'
  | 'toggleVimMode'
  | 'toggleOrgCycleMode'
  // Outline
  | 'indent'
  | 'outdent'
  | 'moveUp'
  | 'moveDown'
  | 'selectRange'
  | 'selectAll'
  | 'multiCopy'
  | 'multiCut'
  | 'multiDelete'
  | 'exitFocus'
  // Org Cycle
  | 'orgCycleNode'
  | 'orgCycleGlobal'
  // Vim
  | 'vimDown'
  | 'vimUp'
  | 'vimCollapse'
  | 'vimExpand'
  | 'vimTop'
  | 'vimBottom'
  | 'vimInsert'
  | 'vimInsertStart'
  | 'vimAppend'
  | 'vimAppendEnd'
  | 'vimNewBelow'
  | 'vimNewAbove'
  | 'vimPasteBelow'
  | 'vimPasteAbove'
  | 'vimMoveDown'
  | 'vimMoveUp'
  | 'vimIndent'
  | 'vimOutdent'
  | 'vimCutLine'
  | 'vimDeleteSingle'
  | 'vimCopyLine'
  | 'vimCopySingle'
  | 'vimChangeLine'
  | 'vimUndo'
  | 'vimRedo'
  | 'vimToggleFold'
  | 'vimFold'
  | 'vimUnfold'
  | 'vimFoldAll'
  | 'vimUnfoldAll'
  | 'vimCenter'
  | 'vimSearch'
  | 'vimVisual';

export interface ShortcutDef {
  id: ShortcutId;
  category: ShortcutCategory;
  label: string;
  defaultKey: string;
  editable: boolean;
  mode: ShortcutMode;
  hint?: string;
}

export const SHORTCUT_CATEGORY_LABELS: Record<ShortcutCategory, string> = {
  global: '全局与导航',
  outline: '大纲与编辑',
  org: 'Org Cycle',
  vim: 'Vim 模式',
};

export const SHORTCUT_DEFS: ShortcutDef[] = [
  // 全局与导航
  { id: 'search', category: 'global', label: '全局搜索 / 快速跳转', defaultKey: 'Ctrl+K', editable: true, mode: 'combo' },
  { id: 'openSettings', category: 'global', label: '打开设置', defaultKey: 'Ctrl+,', editable: true, mode: 'combo' },
  { id: 'undo', category: 'global', label: '撤销', defaultKey: 'Ctrl+Z', editable: true, mode: 'combo' },
  { id: 'redo', category: 'global', label: '重做', defaultKey: 'Ctrl+Shift+Z', editable: true, mode: 'combo', hint: 'Ctrl+Y 亦可用作备用重做' },
  { id: 'zoomIn', category: 'global', label: '放大正文字号', defaultKey: 'Ctrl+=', editable: true, mode: 'combo' },
  { id: 'zoomOut', category: 'global', label: '缩小正文字号', defaultKey: 'Ctrl+-', editable: true, mode: 'combo' },
  { id: 'zoomReset', category: 'global', label: '重置正文字号', defaultKey: 'Ctrl+0', editable: true, mode: 'combo' },
  { id: 'navBack', category: 'global', label: '后退', defaultKey: 'Alt+ArrowLeft', editable: true, mode: 'combo' },
  { id: 'navForward', category: 'global', label: '前进', defaultKey: 'Alt+ArrowRight', editable: true, mode: 'combo' },
  { id: 'toggleLeftSidebar', category: 'global', label: '切换左侧边栏', defaultKey: '', editable: true, mode: 'combo', hint: '默认未绑定，可录制' },
  { id: 'toggleVimMode', category: 'global', label: '开关 Vim 模式', defaultKey: '', editable: true, mode: 'combo', hint: '默认未绑定，可录制' },
  { id: 'toggleOrgCycleMode', category: 'global', label: '开关 Org Cycle 模式', defaultKey: '', editable: true, mode: 'combo', hint: '默认未绑定，可录制' },

  // 大纲与编辑
  { id: 'indent', category: 'outline', label: '缩进节点', defaultKey: 'Tab', editable: true, mode: 'combo' },
  { id: 'outdent', category: 'outline', label: '反缩进节点', defaultKey: 'Shift+Tab', editable: true, mode: 'combo' },
  { id: 'moveUp', category: 'outline', label: '上移节点', defaultKey: 'Alt+ArrowUp', editable: true, mode: 'combo', hint: '编辑态内亦生效' },
  { id: 'moveDown', category: 'outline', label: '下移节点', defaultKey: 'Alt+ArrowDown', editable: true, mode: 'combo', hint: '编辑态内亦生效' },
  { id: 'selectRange', category: 'outline', label: '连续多选节点', defaultKey: 'Shift+ArrowUp / Shift+ArrowDown', editable: false, mode: 'combo' },
  { id: 'selectAll', category: 'outline', label: '多选当前页所有节点', defaultKey: 'Ctrl+A', editable: false, mode: 'combo' },
  { id: 'multiCopy', category: 'outline', label: '复制选中节点', defaultKey: 'Ctrl+C', editable: false, mode: 'combo' },
  { id: 'multiCut', category: 'outline', label: '剪切选中节点', defaultKey: 'Ctrl+X', editable: false, mode: 'combo' },
  { id: 'multiDelete', category: 'outline', label: '删除选中节点', defaultKey: 'Backspace', editable: false, mode: 'combo' },
  { id: 'exitFocus', category: 'outline', label: '退出编辑 / 取消选中', defaultKey: 'Escape', editable: false, mode: 'combo' },

  // Org Cycle
  { id: 'orgCycleNode', category: 'org', label: '轮换当前节点折叠状态', defaultKey: 'Tab', editable: true, mode: 'combo', hint: '开启 Org Cycle 且非编辑态时生效' },
  { id: 'orgCycleGlobal', category: 'org', label: '全局轮换所有节点折叠状态', defaultKey: 'Shift+Tab', editable: true, mode: 'combo', hint: '开启 Org Cycle 且非编辑态时生效' },

  // Vim 模式
  { id: 'vimDown', category: 'vim', label: '向下移动节点', defaultKey: 'j', editable: true, mode: 'vim-seq' },
  { id: 'vimUp', category: 'vim', label: '向上移动节点', defaultKey: 'k', editable: true, mode: 'vim-seq' },
  { id: 'vimCollapse', category: 'vim', label: '折叠节点 / 跳至父节点', defaultKey: 'h', editable: true, mode: 'vim-seq' },
  { id: 'vimExpand', category: 'vim', label: '展开节点 / 跳至首子节点', defaultKey: 'l', editable: true, mode: 'vim-seq' },
  { id: 'vimTop', category: 'vim', label: '跳至顶部节点', defaultKey: 'g g', editable: true, mode: 'vim-seq' },
  { id: 'vimBottom', category: 'vim', label: '跳至底部节点', defaultKey: 'G', editable: true, mode: 'vim-seq' },
  { id: 'vimInsert', category: 'vim', label: '进入编辑（默认）', defaultKey: 'i', editable: true, mode: 'vim-seq' },
  { id: 'vimInsertStart', category: 'vim', label: '进入编辑（行首）', defaultKey: 'I', editable: true, mode: 'vim-seq' },
  { id: 'vimAppend', category: 'vim', label: '进入编辑（追加）', defaultKey: 'a', editable: true, mode: 'vim-seq' },
  { id: 'vimAppendEnd', category: 'vim', label: '进入编辑（行尾）', defaultKey: 'A', editable: true, mode: 'vim-seq' },
  { id: 'vimNewBelow', category: 'vim', label: '在下方新建同级节点', defaultKey: 'o', editable: true, mode: 'vim-seq' },
  { id: 'vimNewAbove', category: 'vim', label: '在上方新建同级节点', defaultKey: 'O', editable: true, mode: 'vim-seq' },
  { id: 'vimPasteBelow', category: 'vim', label: '在下方粘贴节点', defaultKey: 'p', editable: true, mode: 'vim-seq' },
  { id: 'vimPasteAbove', category: 'vim', label: '在上方粘贴节点', defaultKey: 'P', editable: true, mode: 'vim-seq' },
  { id: 'vimMoveDown', category: 'vim', label: '下移当前节点', defaultKey: 'J', editable: true, mode: 'vim-seq' },
  { id: 'vimMoveUp', category: 'vim', label: '上移当前节点', defaultKey: 'K', editable: true, mode: 'vim-seq' },
  { id: 'vimIndent', category: 'vim', label: '缩进当前节点', defaultKey: '>', editable: true, mode: 'vim-seq' },
  { id: 'vimOutdent', category: 'vim', label: '反缩进当前节点', defaultKey: '<', editable: true, mode: 'vim-seq' },
  { id: 'vimCutLine', category: 'vim', label: '剪切当前节点', defaultKey: 'd d', editable: true, mode: 'vim-seq' },
  { id: 'vimDeleteSingle', category: 'vim', label: '快速删除当前节点', defaultKey: 'x', editable: true, mode: 'vim-seq' },
  { id: 'vimCopyLine', category: 'vim', label: '复制当前节点（双击）', defaultKey: 'y y', editable: true, mode: 'vim-seq' },
  { id: 'vimCopySingle', category: 'vim', label: '复制当前节点（单键）', defaultKey: 'y', editable: true, mode: 'vim-seq', hint: '若与双击复制前缀冲突，请保留其一' },
  { id: 'vimChangeLine', category: 'vim', label: '清空并编辑当前节点', defaultKey: 'c c', editable: true, mode: 'vim-seq' },
  { id: 'vimUndo', category: 'vim', label: '撤销', defaultKey: 'u', editable: true, mode: 'vim-seq' },
  { id: 'vimRedo', category: 'vim', label: '重做', defaultKey: 'Ctrl+R', editable: true, mode: 'vim-seq' },
  { id: 'vimToggleFold', category: 'vim', label: '切换折叠当前节点', defaultKey: 'z a', editable: true, mode: 'vim-seq' },
  { id: 'vimFold', category: 'vim', label: '折叠当前节点', defaultKey: 'z c', editable: true, mode: 'vim-seq' },
  { id: 'vimUnfold', category: 'vim', label: '展开当前节点', defaultKey: 'z o', editable: true, mode: 'vim-seq' },
  { id: 'vimFoldAll', category: 'vim', label: '折叠所有节点', defaultKey: 'z m', editable: true, mode: 'vim-seq' },
  { id: 'vimUnfoldAll', category: 'vim', label: '展开所有节点', defaultKey: 'z r', editable: true, mode: 'vim-seq' },
  { id: 'vimCenter', category: 'vim', label: '当前节点居中', defaultKey: 'z z', editable: true, mode: 'vim-seq' },
  { id: 'vimSearch', category: 'vim', label: '打开全局搜索', defaultKey: '/', editable: true, mode: 'vim-seq' },
  { id: 'vimVisual', category: 'vim', label: '切换可视多选模式', defaultKey: 'V', editable: true, mode: 'vim-seq' },
];

export type CustomShortcutsMap = Partial<Record<ShortcutId, string>>;

const STORAGE_KEY = 'inward-custom-shortcuts-v1';

export function loadCustomShortcuts(): CustomShortcutsMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as CustomShortcutsMap;
  } catch {
    return {};
  }
}

export function saveCustomShortcuts(map: CustomShortcutsMap): void {
  if (typeof window === 'undefined') return;
  try {
    if (Object.keys(map).length === 0) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage failures
  }
}

export function getShortcutDef(id: ShortcutId): ShortcutDef | undefined {
  return SHORTCUT_DEFS.find((d) => d.id === id);
}

export function getEffectiveShortcut(id: ShortcutId, overrides: CustomShortcutsMap): string {
  if (Object.prototype.hasOwnProperty.call(overrides, id)) {
    return overrides[id] ?? '';
  }
  return getShortcutDef(id)?.defaultKey ?? '';
}

const MODIFIER_KEYS = new Set(['Control', 'Meta', 'Shift', 'Alt', 'AltGraph']);

function normalizeKeyName(key: string): string {
  if (key === ' ') return 'Space';
  if (key === '+') return '=';
  if (key === 'Esc') return 'Escape';
  if (key.length === 1) return key.toUpperCase();
  return key;
}

/**
 * Convert a KeyboardEvent into a canonical combo string like "Ctrl+Shift+K" or "Alt+ArrowLeft".
 * Returns null if only a modifier key was pressed.
 */
export function eventToComboString(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(normalizeKeyName(e.key));
  return parts.join('+');
}

/**
 * Convert a KeyboardEvent into a Vim key token:
 * - If Ctrl/Meta/Alt is held, returns a combo token like "Ctrl+R".
 * - Otherwise preserves case for single characters ("g", "G", "/", ">", "<") or key name.
 */
export function eventToVimToken(e: KeyboardEvent): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  if (e.ctrlKey || e.metaKey || e.altKey) {
    return eventToComboString(e);
  }
  if (e.key === ' ') return 'Space';
  if (e.key === '／') return '/';
  if (e.key === '《') return '<';
  if (e.key === '》') return '>';
  if (e.key === 'Process' || e.key === 'Unidentified') {
    const code = e.code;
    if (/^Key[A-Z]$/.test(code)) {
      const ch = code.slice(3);
      return e.shiftKey ? ch : ch.toLowerCase();
    }
    if (code === 'Slash' && !e.shiftKey) return '/';
    if (code === 'Comma' && e.shiftKey) return '<';
    if (code === 'Period' && e.shiftKey) return '>';
  }
  return e.key;
}

/**
 * Match a KeyboardEvent against a canonical combo binding string.
 */
export function matchesCombo(e: KeyboardEvent, binding: string): boolean {
  if (!binding) return false;
  const tokens = binding.split('+').map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0) return false;

  const needCtrl = tokens.includes('Ctrl');
  const needAlt = tokens.includes('Alt');
  const needShift = tokens.includes('Shift');
  const mainKey = tokens.find((t) => t !== 'Ctrl' && t !== 'Alt' && t !== 'Shift');
  if (!mainKey) return false;

  const hasCtrl = e.ctrlKey || e.metaKey;
  if (hasCtrl !== needCtrl || e.altKey !== needAlt || e.shiftKey !== needShift) {
    return false;
  }

  const eventKey = normalizeKeyName(e.key);
  const targetKey = normalizeKeyName(mainKey);
  if (eventKey === targetKey) return true;
  // Support Ctrl+= matching '+' on some keyboards where shiftKey wasn't reported as expected
  if (targetKey === '=' && (e.key === '+' || e.key === '=')) return true;
  return false;
}

const KEY_DISPLAY_MAP: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
  Backspace: '⌫',
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
};

/**
 * Split a binding string into keycap groups for display.
 * - Combo: "Ctrl+Shift+Z" -> [["Ctrl", "Shift", "Z"]]
 * - Vim sequence: "g g" -> [["g"], ["g"]]
 * - Multi-variant static label: "Shift+ArrowUp / Shift+ArrowDown" -> [["Shift", "↑"], ["Shift", "↓"]]
 */
export function formatShortcutParts(binding: string, mode: ShortcutMode): string[][] {
  if (!binding) return [];
  if (binding.includes(' / ')) {
    return binding.split(' / ').map((part) =>
      part
        .trim()
        .split('+')
        .map((k) => KEY_DISPLAY_MAP[k] ?? k)
    );
  }
  if (mode === 'vim-seq') {
    return binding
      .split(' ')
      .filter(Boolean)
      .map((step) =>
        step.includes('+')
          ? step.split('+').map((k) => KEY_DISPLAY_MAP[k] ?? k)
          : [KEY_DISPLAY_MAP[step] ?? step]
      );
  }
  return [binding.split('+').map((k) => KEY_DISPLAY_MAP[k] ?? k)];
}

/**
 * Check if assigning `binding` to `targetId` conflicts with another shortcut in a compatible scope.
 */
export function findShortcutConflict(
  targetId: ShortcutId,
  binding: string,
  overrides: CustomShortcutsMap
): ShortcutDef | null {
  if (!binding) return null;
  const targetDef = getShortcutDef(targetId);
  if (!targetDef) return null;

  for (const def of SHORTCUT_DEFS) {
    if (def.id === targetId) continue;
    // Org Cycle shares Tab/Shift+Tab with outline indent/outdent intentionally (different active states)
    if (
      (targetDef.category === 'org' && def.category === 'outline') ||
      (targetDef.category === 'outline' && def.category === 'org')
    ) {
      continue;
    }
    // Vim shortcuts only conflict with other Vim shortcuts or Global shortcuts
    if (targetDef.category === 'vim' && def.category !== 'vim' && def.category !== 'global') {
      continue;
    }
    if (def.category === 'vim' && targetDef.category !== 'vim' && targetDef.category !== 'global') {
      continue;
    }
    const effective = getEffectiveShortcut(def.id, overrides);
    if (!effective) continue;
    if (targetDef.mode === 'combo' && def.mode === 'combo') {
      if (effective.toLowerCase() === binding.toLowerCase()) return def;
    } else if (effective === binding) {
      return def;
    }
  }
  return null;
}
