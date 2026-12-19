import katex from 'katex';

const cache = new Map<string, string>();
const MAX_CACHE = 300;

export function renderMathToHtml(formula: string, displayMode: boolean): string {
  const key = `${displayMode ? 'D' : 'I'}:${formula}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;

  let html: string;
  try {
    html = katex.renderToString(formula, {
      displayMode,
      throwOnError: false,
      strict: false,
      errorColor: '#be123c',
    });
  } catch {
    html = `<span class="text-rose-600 font-mono text-xs">${formula}</span>`;
  }

  if (cache.size >= MAX_CACHE) {
    const firstKey = cache.keys().next().value;
    if (firstKey !== undefined) cache.delete(firstKey);
  }
  cache.set(key, html);
  return html;
}
