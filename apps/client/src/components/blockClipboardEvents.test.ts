import test from 'node:test';
import assert from 'node:assert/strict';
import { createBlockClipboardEventHandlers, type ClipboardEventState } from './blockClipboardEvents.ts';

function setup(statePatch: Partial<ClipboardEventState> = {}) {
  const calls: string[] = [];
  const state: ClipboardEventState = {
    searchOpen: false, exportOpen: false, trashOpen: false, syncOpen: false,
    shortcutsOpen: false, updateOpen: false, settingsOpen: false,
    selectedBlockIds: ['a', 'b'], activeBlockId: null, zoomedBlockId: null,
    activePageId: null, viewMode: 'page',
    copySelectedBlocks: () => calls.push('copy'), cutSelectedBlocks: () => calls.push('cut'),
    pasteNodesIntoSelection: ({ plainText }) => { calls.push(`paste:${plainText}`); return true; },
    updateBlock: () => {}, createChildUnderParentWithFields: () => {},
    createChildInTodayWithFields: () => {}, showToast: () => {},
    ...statePatch,
  };
  const handlers = createBlockClipboardEventHandlers({
    getState: () => state,
    isEditableElement: () => false,
    isSyntheticClipboardCopy: () => false,
    readBlocks: () => ({ payload: { nodes: [] }, plainText: 'copied nodes' }),
    getNode: () => undefined,
    saveImageAsset: async () => ({ markdown: '![image](asset)' }),
  });
  return { calls, state, handlers };
}

function clipboardEvent(clipboardData: DataTransfer | null = null): ClipboardEvent {
  const event = new Event('paste', { cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, 'clipboardData', { value: clipboardData });
  return event;
}

test('desktop multi-selection copy and cut dispatch to the store and prevent browser defaults', () => {
  (globalThis as any).document = { activeElement: null };
  (globalThis as any).window = { getSelection: () => ({ toString: () => '' }) };
  const { calls, handlers } = setup();
  const copy = clipboardEvent();
  handlers.onCopy(copy);
  const cut = clipboardEvent();
  handlers.onCut(cut);
  assert.deepEqual(calls, ['copy', 'cut']);
  assert.equal(copy.defaultPrevented, true);
  assert.equal(cut.defaultPrevented, true);
});

test('copy leaves text selection and empty block selection to the browser', () => {
  (globalThis as any).document = { activeElement: null };
  (globalThis as any).window = { getSelection: () => ({ toString: () => 'selected text' }) };
  const { calls, handlers } = setup();
  const event = clipboardEvent();
  handlers.onCopy(event);
  assert.deepEqual(calls, []);
  assert.equal(event.defaultPrevented, false);
});

test('paste dispatches structured clipboard content and preserves store handling', () => {
  (globalThis as any).document = { activeElement: null };
  const { calls, handlers } = setup();
  const event = clipboardEvent();
  handlers.onPaste(event);
  assert.deepEqual(calls, ['paste:copied nodes']);
  assert.equal(event.defaultPrevented, true);
});

test('paste is ignored while a modal is open', () => {
  (globalThis as any).document = { activeElement: null };
  const { calls, handlers } = setup({ searchOpen: true });
  const event = clipboardEvent();
  handlers.onPaste(event);
  assert.deepEqual(calls, []);
  assert.equal(event.defaultPrevented, false);
});
