import test from 'node:test';
import assert from 'node:assert/strict';
import { copyBlockReference } from './blockNodeClipboard.ts';

test('copy block reference writes a stable node link and reports success', async () => {
  const writes: string[] = [];
  const messages: string[] = [];
  await copyBlockReference('node-123', { writeText: async (text) => { writes.push(text); } }, (m) => messages.push(m));
  assert.deepEqual(writes, ['[[node-123]]']);
  assert.deepEqual(messages, ['已复制块引用']);
});

test('copy block reference reports clipboard rejection', async () => {
  const messages: string[] = [];
  await copyBlockReference('node-123', { writeText: async () => { throw new Error('denied'); } }, (m) => messages.push(m));
  assert.deepEqual(messages, ['复制失败']);
});

test('copy block reference silently keeps the existing unavailable clipboard behavior', async () => {
  const messages: string[] = [];
  await copyBlockReference('node-123', undefined, (m) => messages.push(m));
  assert.deepEqual(messages, []);
});
