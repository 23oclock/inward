import test from 'node:test';
import assert from 'node:assert/strict';
import { applyLatexSnippetCompletion, cycleCompletionIndex } from './liveBlockEditorCompletion.ts';
import { detectLatexCommandQuery, expandTemplate, findMathRangeAt } from '../utils/latexSuite.ts';

test('LaTeX snippet completion replaces its query and places the cursor at $0', () => {
  let transaction: any;
  const cursor = applyLatexSnippetCompletion({ dispatch: (spec: any) => { transaction = spec; } } as any,
    { trigger: '\\frac', label: 'fraction', template: '\\frac{$0}{}', preview: '' },
    { from: 4, to: 9 });
  assert.equal(transaction.changes.from, 4);
  assert.equal(transaction.changes.to, 9);
  assert.equal(transaction.changes.insert, '\\frac{}{}');
  assert.equal(transaction.selection.from, 10);
  assert.equal(cursor, 10);
});

test('LaTeX completion selection wraps in both directions and handles empty results', () => {
  assert.equal(cycleCompletionIndex(0, 4, -1), 3);
  assert.equal(cycleCompletionIndex(3, 4, 1), 0);
  assert.equal(cycleCompletionIndex(2, 0, -1), 0);
});

test('LaTeX query detection and template expansion work inside inline math', () => {
  const doc = '公式 $\\fr+x$';
  const range = findMathRangeAt(doc, 7, 7);
  assert.ok(range);
  const query = detectLatexCommandQuery(doc, 7, range);
  assert.ok(query);
  assert.equal(query.query, '\\fr');
  assert.equal(query.from, 4);
  assert.equal(query.to, 7);

  const expanded = expandTemplate('\\frac{$0}{}');
  assert.equal(expanded.insert, '\\frac{}{}');
  assert.equal(expanded.cursorOffset, 6);
});
