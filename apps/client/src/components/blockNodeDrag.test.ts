import test from 'node:test';
import assert from 'node:assert/strict';
import { createBlockNodeDragHandlers } from './blockNodeDrag.ts';

function makeHandlers(initial: { dragged?: string | null; position?: 'before' | 'inside' | 'after' | null } = {}) {
  const calls: unknown[][] = [];
  let dragged = initial.dragged ?? null;
  let position = initial.position ?? null;
  const handlers = createBlockNodeDragHandlers({
    blockId: 'target',
    getDraggedBlockId: () => dragged,
    setDraggedBlockId: (id) => { dragged = id; calls.push(['dragged', id]); },
    dropPosition: position,
    setDropPosition: (value) => { position = value; calls.push(['position', value]); },
    dropBlock: (...args) => calls.push(['drop', ...args]),
    getContent: () => 'existing',
    updateBlock: (...args) => calls.push(['update', ...args]),
    saveImageAsset: async () => ({ markdown: '![](image)' }),
    showToast: (message) => calls.push(['toast', message]),
  });
  return { handlers, calls, getDragged: () => dragged };
}

test('drag start writes the node id and marks the store drag state', () => {
  const { handlers, calls } = makeHandlers();
  const data: Record<string, string> = {};
  const event = { dataTransfer: { setData: (key: string, value: string) => { data[key] = value; }, effectAllowed: '' } } as any;
  handlers.onDragStart(event);
  assert.equal(data['text/plain'], 'target');
  assert.deepEqual(calls, [['dragged', 'target']]);
});

test('drag over chooses a drop zone and drop moves the source once', () => {
  const { handlers, calls } = makeHandlers({ dragged: 'source' });
  const event = {
    clientY: 15, currentTarget: { getBoundingClientRect: () => ({ top: 0, height: 100 }) },
    dataTransfer: { types: [], dropEffect: '' }, preventDefault() {}, stopPropagation() {},
  } as any;
  handlers.onDragOver(event);
  assert.deepEqual(calls, [['position', 'before']]);
  const dropHandlers = createBlockNodeDragHandlers({
    blockId: 'target', getDraggedBlockId: () => 'source', setDraggedBlockId: () => {},
    dropPosition: 'before', setDropPosition: () => {},
    dropBlock: (...args) => { calls.push(['drop', ...args]); }, getContent: () => 'existing',
    updateBlock: (...args) => { calls.push(['update', ...args]); },
    saveImageAsset: async () => ({ markdown: '![](image)' }), showToast: () => {},
  });
  const drop = { ...event, dataTransfer: { files: [], getData: () => '' } } as any;
  dropHandlers.onDrop(drop);
  assert.deepEqual(calls, [['position', 'before'], ['drop', 'source', 'target', 'before']]);
});

test('external file drag over allows a copy without selecting an outline drop zone', () => {
  const { handlers, calls } = makeHandlers();
  let prevented = false;
  let stopped = false;
  const event = { dataTransfer: { types: ['Files'], dropEffect: '' }, preventDefault: () => { prevented = true; }, stopPropagation: () => { stopped = true; } } as any;
  handlers.onDragOver(event);
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(event.dataTransfer.dropEffect, 'copy');
  assert.deepEqual(calls, []);
});
