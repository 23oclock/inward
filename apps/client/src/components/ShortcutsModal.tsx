import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Command, RotateCcw, Search, X } from 'lucide-react';
import { useInwardStore } from '../store/useInwardStore';
import {
  SHORTCUT_CATEGORY_LABELS,
  SHORTCUT_DEFS,
  type ShortcutCategory,
  type ShortcutDef,
  type ShortcutId,
  eventToComboString,
  eventToVimToken,
  findShortcutConflict,
  formatShortcutParts,
  getEffectiveShortcut,
} from '../utils/shortcuts';

type CategoryFilter = 'all' | ShortcutCategory;

const CATEGORY_TABS: Array<{ id: CategoryFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'global', label: SHORTCUT_CATEGORY_LABELS.global },
  { id: 'outline', label: SHORTCUT_CATEGORY_LABELS.outline },
  { id: 'org', label: SHORTCUT_CATEGORY_LABELS.org },
  { id: 'vim', label: SHORTCUT_CATEGORY_LABELS.vim },
];

export const ShortcutsModal: React.FC = () => {
  const open = useInwardStore((s) => s.shortcutsOpen);
  const setOpen = useInwardStore((s) => s.setShortcutsOpen);
  const customShortcuts = useInwardStore((s) => s.customShortcuts);
  const setCustomShortcut = useInwardStore((s) => s.setCustomShortcut);
  const resetCustomShortcut = useInwardStore((s) => s.resetCustomShortcut);
  const resetAllShortcuts = useInwardStore((s) => s.resetAllShortcuts);

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [recordingId, setRecordingId] = useState<ShortcutId | null>(null);
  const [vimFirstToken, setVimFirstToken] = useState<string | null>(null);
  const [conflictPrompt, setConflictPrompt] = useState<{
    targetId: ShortcutId;
    binding: string;
    conflictDef: ShortcutDef;
  } | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const vimTimerRef = useRef<number | null>(null);

  const clearVimTimer = () => {
    if (vimTimerRef.current !== null) {
      window.clearTimeout(vimTimerRef.current);
      vimTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!open) {
      clearVimTimer();
      setRecordingId(null);
      setVimFirstToken(null);
      setConflictPrompt(null);
      setQuery('');
      return;
    }
    const t = window.setTimeout(() => searchInputRef.current?.focus(), 40);
    return () => window.clearTimeout(t);
  }, [open]);

  const applyBinding = (targetId: ShortcutId, binding: string) => {
    const conflict = findShortcutConflict(targetId, binding, customShortcuts);
    if (conflict) {
      setConflictPrompt({ targetId, binding, conflictDef: conflict });
      setRecordingId(null);
      setVimFirstToken(null);
      return;
    }
    setCustomShortcut(targetId, binding);
    setRecordingId(null);
    setVimFirstToken(null);
    setConflictPrompt(null);
  };

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (recordingId) {
        e.preventDefault();
        e.stopPropagation();

        if (e.key === 'Escape') {
          clearVimTimer();
          setRecordingId(null);
          setVimFirstToken(null);
          return;
        }

        const def = SHORTCUT_DEFS.find((d) => d.id === recordingId);
        if (!def) return;

        if (def.mode === 'combo') {
          const combo = eventToComboString(e);
          if (!combo) return;
          applyBinding(def.id, combo);
          return;
        }

        // Vim sequence recording (1 or 2 keys)
        const token = eventToVimToken(e);
        if (!token) return;

        if (!vimFirstToken) {
          // Modifier combos (e.g., Ctrl+R) commit immediately
          if (token.includes('+')) {
            clearVimTimer();
            applyBinding(def.id, token);
            return;
          }
          setVimFirstToken(token);
          clearVimTimer();
          vimTimerRef.current = window.setTimeout(() => {
            vimTimerRef.current = null;
            applyBinding(def.id, token);
          }, 900);
        } else {
          clearVimTimer();
          if (token === 'Enter') {
            applyBinding(def.id, vimFirstToken);
          } else {
            applyBinding(def.id, `${vimFirstToken} ${token}`);
          }
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (conflictPrompt) {
          setConflictPrompt(null);
        } else {
          setOpen(false);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, recordingId, vimFirstToken, conflictPrompt, customShortcuts]);

  useEffect(() => () => clearVimTimer(), []);

  const filteredDefs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return SHORTCUT_DEFS.filter((def) => {
      if (category !== 'all' && def.category !== category) return false;
      if (!q) return true;
      const effective = getEffectiveShortcut(def.id, customShortcuts).toLowerCase();
      return (
        def.label.toLowerCase().includes(q) ||
        def.defaultKey.toLowerCase().includes(q) ||
        effective.includes(q) ||
        (def.hint?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [query, category, customShortcuts]);

  const groupedDefs = useMemo(() => {
    const groups: Array<{ category: ShortcutCategory; items: ShortcutDef[] }> = [];
    const order: ShortcutCategory[] = ['global', 'outline', 'org', 'vim'];
    for (const cat of order) {
      const items = filteredDefs.filter((d) => d.category === cat);
      if (items.length > 0) groups.push({ category: cat, items });
    }
    return groups;
  }, [filteredDefs]);

  const hasAnyOverride = Object.keys(customShortcuts).length > 0;

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/25 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !recordingId) {
          setOpen(false);
        }
      }}
    >
      <div className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-stone-200 bg-[#fbfaf8] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-stone-200/80 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Command size={16} className="text-stone-500" />
            <h2 className="text-[14px] font-semibold text-stone-800">快捷键设置</h2>
          </div>
          <div className="flex items-center gap-2">
            {hasAnyOverride && (
              <button
                type="button"
                onClick={resetAllShortcuts}
                className="flex items-center gap-1 rounded-md border border-stone-200 bg-white px-2.5 py-1 text-[11.5px] text-stone-600 transition-colors hover:bg-stone-100"
              >
                <RotateCcw size={12} />
                <span>恢复全部默认</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-md p-1 text-stone-400 transition-colors hover:bg-stone-200/60 hover:text-stone-700"
              title="关闭"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Search & Category Tabs */}
        <div className="space-y-2.5 border-b border-stone-200/70 bg-[#f7f5f0] px-5 py-3">
          <div className="relative">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-400"
            />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索功能名称或按键（如 Ctrl+K、折叠、Vim）..."
              className="w-full rounded-lg border border-stone-200/90 bg-white py-1.5 pl-8 pr-8 text-[12.5px] text-stone-800 placeholder:text-stone-400 focus:border-stone-400 focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {CATEGORY_TABS.map((tab) => {
              const active = category === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategory(tab.id)}
                  className={`rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                    active
                      ? 'bg-stone-800 text-white'
                      : 'text-stone-600 hover:bg-stone-200/60'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Conflict Warning Banner */}
        {conflictPrompt && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-[12px] text-amber-900">
            <span>
              快捷键 <strong className="font-mono">{conflictPrompt.binding}</strong>{' '}
              已被「{conflictPrompt.conflictDef.label}」占用，是否覆盖并清空原绑定？
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setCustomShortcut(conflictPrompt.conflictDef.id, '');
                  setCustomShortcut(conflictPrompt.targetId, conflictPrompt.binding);
                  setConflictPrompt(null);
                }}
                className="rounded bg-amber-700 px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-amber-800"
              >
                覆盖原绑定
              </button>
              <button
                type="button"
                onClick={() => setConflictPrompt(null)}
                className="rounded border border-amber-300 bg-white px-2 py-1 text-[11.5px] text-amber-800 hover:bg-amber-100/60"
              >
                取消
              </button>
            </div>
          </div>
        )}

        {/* List */}
        <div className="flex-1 overflow-y-auto px-5 py-3">
          {groupedDefs.length === 0 ? (
            <div className="py-12 text-center text-[12.5px] text-stone-400">
              未找到匹配的快捷键
            </div>
          ) : (
            <div className="space-y-5">
              {groupedDefs.map((group) => (
                <div key={group.category}>
                  <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-stone-400">
                    {SHORTCUT_CATEGORY_LABELS[group.category]}
                  </div>
                  <div className="divide-y divide-stone-200/60 rounded-lg border border-stone-200/80 bg-white">
                    {group.items.map((def) => {
                      const effective = getEffectiveShortcut(def.id, customShortcuts);
                      const isOverridden = Object.prototype.hasOwnProperty.call(
                        customShortcuts,
                        def.id,
                      );
                      const isRecording = recordingId === def.id;
                      const parts = formatShortcutParts(effective, def.mode);

                      return (
                        <div
                          key={def.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="text-[12.5px] font-medium text-stone-800">
                                {def.label}
                              </span>
                              {isOverridden && (
                                <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[10px] text-stone-500">
                                  已自定义
                                </span>
                              )}
                            </div>
                            {def.hint && (
                              <div className="mt-0.5 text-[11px] text-stone-400">
                                {def.hint}
                              </div>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {isRecording ? (
                              <div className="flex items-center gap-1.5">
                                <span className="animate-pulse rounded-md border border-amber-400 bg-amber-50 px-2.5 py-1 text-[11.5px] font-medium text-amber-800">
                                  {def.mode === 'vim-seq' && vimFirstToken
                                    ? `${vimFirstToken} _ （再按第 2 键或等待）`
                                    : def.mode === 'vim-seq'
                                      ? '请按下 Vim 按键（Esc 取消）'
                                      : '请按下组合键（Esc 取消）'}
                                </span>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={!def.editable}
                                onClick={() => {
                                  if (!def.editable) return;
                                  clearVimTimer();
                                  setVimFirstToken(null);
                                  setConflictPrompt(null);
                                  setRecordingId(def.id);
                                }}
                                title={def.editable ? '点击录制新快捷键' : '系统固定快捷键'}
                                className={`flex items-center gap-1 rounded-md px-2 py-1 transition-colors ${
                                  def.editable
                                    ? 'cursor-pointer hover:bg-stone-100'
                                    : 'cursor-default opacity-80'
                                }`}
                              >
                                {parts.length === 0 ? (
                                  <span className="text-[11.5px] text-stone-400">未绑定</span>
                                ) : (
                                  parts.map((groupKeys, gi) => (
                                    <React.Fragment key={gi}>
                                      {gi > 0 && (
                                        <span className="mx-0.5 text-[11px] text-stone-400">
                                          {def.mode === 'vim-seq' ? ' ' : '/'}
                                        </span>
                                      )}
                                      <span className="inline-flex items-center gap-0.5">
                                        {groupKeys.map((k, ki) => (
                                          <React.Fragment key={ki}>
                                            {ki > 0 && (
                                              <span className="text-[10px] text-stone-400">
                                                +
                                              </span>
                                            )}
                                            <kbd className="inline-flex min-w-[22px] items-center justify-center rounded border border-stone-300/90 bg-[#f7f5f0] px-1.5 py-0.5 font-mono text-[11px] font-medium text-stone-700 shadow-[0_1px_0_rgba(0,0,0,0.06)]">
                                              {k}
                                            </kbd>
                                          </React.Fragment>
                                        ))}
                                      </span>
                                    </React.Fragment>
                                  ))
                                )}
                              </button>
                            )}

                            {def.editable && !isRecording && effective && (
                              <button
                                type="button"
                                onClick={() => setCustomShortcut(def.id, '')}
                                title="清空绑定"
                                className="rounded p-1 text-stone-300 transition-colors hover:bg-stone-100 hover:text-stone-600"
                              >
                                <X size={13} />
                              </button>
                            )}

                            {def.editable && !isRecording && isOverridden && (
                              <button
                                type="button"
                                onClick={() => resetCustomShortcut(def.id)}
                                title={`恢复默认 (${def.defaultKey || '未绑定'})`}
                                className="rounded p-1 text-stone-400 transition-colors hover:bg-stone-100 hover:text-stone-700"
                              >
                                <RotateCcw size={13} />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-stone-200/80 bg-[#f7f5f0] px-5 py-2.5 text-[11px] text-stone-500">
          <span>点击任意可编辑快捷键即可开始录制；支持单键或 Vim 双键序列</span>
          <span>Esc 取消录制 / 关闭</span>
        </div>
      </div>
    </div>
  );
};
