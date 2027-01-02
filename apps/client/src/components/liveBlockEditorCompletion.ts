import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { expandTemplate, type LatexSnippet } from '../utils/latexSuite.ts';

export interface CompletionRange { from: number; to: number }

export function applyLatexSnippetCompletion(
  view: Pick<EditorView, 'dispatch'>,
  snippet: LatexSnippet,
  range: CompletionRange,
): number {
  const { insert, cursorOffset } = expandTemplate(snippet.template);
  const cursor = range.from + cursorOffset;
  view.dispatch({
    changes: { from: range.from, to: range.to, insert },
    selection: EditorSelection.cursor(cursor),
  });
  return cursor;
}

export function cycleCompletionIndex(index: number, count: number, direction: -1 | 1): number {
  if (count <= 0) return 0;
  return (index + direction + count) % count;
}
