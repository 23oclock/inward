import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.mjs']);
const TEST_FILE_RE = /\.(test|spec)\.(ts|tsx|mts|mjs)$/;

const RUNTIME_AGNOSTIC_FORBIDDEN_IMPORTS = [
  { test: (s) => s === 'node:fs' || s.startsWith('node:fs/'), label: 'node:fs' },
  { test: (s) => s === 'node:http' || s === 'node:https', label: 'node:http(s)' },
  { test: (s) => s === 'node:sqlite', label: 'node:sqlite' },
  { test: (s) => s === 'node:child_process', label: 'node:child_process' },
];

const CORE_FORBIDDEN_IMPORTS = [
  { test: (s) => s === '@inward/kernel' || s.startsWith('@inward/kernel/'), label: '@inward/kernel' },
  { test: (s) => /packages\/kernel(\/|$)/.test(s), label: 'packages/kernel' },
  { test: (s) => /(^|\/)apps\//.test(s), label: 'apps/*' },
  { test: (s) => s === 'react' || s.startsWith('react/'), label: 'react' },
  { test: (s) => s === 'react-dom' || s.startsWith('react-dom/'), label: 'react-dom' },
  { test: (s) => s === 'zustand' || s.startsWith('zustand/'), label: 'zustand' },
  { test: (s) => s.startsWith('@codemirror/'), label: '@codemirror/*' },
  { test: (s) => s.startsWith('@tauri-apps/'), label: '@tauri-apps/*' },
  { test: (s) => s === 'katex' || s.startsWith('katex/'), label: 'katex' },
  { test: (s) => s === 'lucide-react' || s.startsWith('lucide-react/'), label: 'lucide-react' },
  ...RUNTIME_AGNOSTIC_FORBIDDEN_IMPORTS,
];

const KERNEL_FORBIDDEN_IMPORTS = CORE_FORBIDDEN_IMPORTS.filter(
  (r) => r.label !== '@inward/kernel' && r.label !== 'packages/kernel',
);

const SYNC_SERVER_FORBIDDEN_IMPORTS = [
  { test: (s) => /(^|\/)apps\/client(\/|$)/.test(s), label: 'apps/client/*' },
  { test: (s) => s === 'react' || s.startsWith('react/'), label: 'react' },
  { test: (s) => s === 'react-dom' || s.startsWith('react-dom/'), label: 'react-dom' },
  { test: (s) => s === 'zustand' || s.startsWith('zustand/'), label: 'zustand' },
  { test: (s) => s.startsWith('@codemirror/'), label: '@codemirror/*' },
  { test: (s) => s.startsWith('@tauri-apps/'), label: '@tauri-apps/*' },
  { test: (s) => s === 'katex' || s.startsWith('katex/'), label: 'katex' },
  { test: (s) => s === 'lucide-react' || s.startsWith('lucide-react/'), label: 'lucide-react' },
];

const DOM_GLOBAL_PATTERNS = [
  { re: /\b(indexedDB|localStorage|sessionStorage)\b/g, label: 'Browser storage global' },
  { re: /\b(window|document|navigator)\s*\./g, label: 'Browser DOM/window global' },
];

export const CORE_WRITE_FUNCTIONS = new Set([
  'createChildNode',
  'updateNodeContent',
  'splitNode',
  'indentNode',
  'outdentNode',
  'moveNodeUp',
  'moveNodeDown',
  'moveNodeToTarget',
  'toggleCollapse',
  'orgCycleNode',
  'orgCycleGlobal',
  'mergeNodeWithPrev',
  'deleteNode',
  'deleteNodes',
  'restoreNode',
  'purgeNode',
  'emptyTrash',
  'ensureRootNode',
  'ensureJournalNode',
  'renameRootNode',
  'promoteNodeToRoot',
  'toggleNodeFavorite',
  'toggleNodeFullWidth',
  'addNodeTag',
  'removeNodeTag',
  'liftNodeInlineTags',
  'createPropertyDef',
  'updatePropertyDef',
  'deletePropertyDef',
  'setNodeProperty',
  'removeNodeProperty',
  'setNodeSchemaProperties',
  'setNodeExtendsTags',
  'createViewNode',
  'toggleNodeViewConfig',
  'updateNodeViewConfig',
  'toggleNodeTodo',
  'cycleNodeTaskStatus',
  'setNodeTaskStatus',
  'updateNodeTaskMeta',
  'toggleNodeTimer',
  'resetNodeTimer',
  'deleteNodeTimeLog',
  'insertNodeSubtrees',
  'pruneEmptyPastJournals',
  'importMarkdownIntoRoot',
  'mergeInwardDB',
  'applySyncDelta',
  'ensureSystemViewNodes',
]);

function isClientCoreWriteAllowed(normPath) {
  if (normPath.startsWith('apps/client/src/kernel/')) return true;
  // syncClient.ts runs transport-level LWW delta/DB merge before committing via kernel.
  if (normPath === 'apps/client/src/utils/syncClient.ts') return true;
  return false;
}

export function extractNamedCoreImports(source) {
  const codeOnly = stripCommentsAndStrings(source, { stripStrings: false });
  const results = [];
  const re = /\bimport\s*(type\s+)?\{([^}]*)\}\s*from\s*['"]@inward\/core['"]/g;
  let match;
  while ((match = re.exec(codeOnly)) !== null) {
    if (match[1]) continue; // skip `import type { ... }`
    const baseLine = codeOnly.slice(0, match.index).split('\n').length;
    const rawList = match[2];
    let offsetInList = 0;
    for (const part of rawList.split(',')) {
      const trimmed = part.trim();
      if (trimmed && !/^type\s+/.test(trimmed)) {
        const name = trimmed.split(/\s+as\s+/)[0].trim();
        const partOffset = rawList.indexOf(part, offsetInList);
        const line =
          baseLine +
          rawList.slice(0, Math.max(0, partOffset)).split('\n').length -
          1;
        results.push({ name, line });
      }
      offsetInList += part.length + 1;
    }
  }
  return results;
}

/**
 * Strip comments (and optionally string/template literals) while preserving
 * newlines so reported line numbers remain exact.
 */
export function stripCommentsAndStrings(source, { stripStrings = true } = {}) {
  let out = '';
  let i = 0;
  const n = source.length;

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      out += '  ';
      i += 2;
      while (i < n && source[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < n) {
        out += '  ';
        i += 2;
      }
      continue;
    }

    // String / template literals
    if (stripStrings && (ch === "'" || ch === '"' || ch === '`')) {
      const quote = ch;
      out += ' ';
      i += 1;
      while (i < n) {
        const c = source[i];
        if (c === '\\') {
          out += source[i + 1] === '\n' ? ' \n' : '  ';
          i += 2;
          continue;
        }
        if (c === quote) {
          out += ' ';
          i += 1;
          break;
        }
        out += c === '\n' ? '\n' : ' ';
        i += 1;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * Extract static/dynamic import and re-export module specifiers with 1-based line numbers.
 */
export function extractImportSpecifiers(source) {
  const codeOnly = stripCommentsAndStrings(source, { stripStrings: false });
  const results = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];

  for (const re of patterns) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(codeOnly)) !== null) {
      const line = codeOnly.slice(0, match.index).split('\n').length;
      results.push({ specifier: match[1], line });
    }
  }

  return results;
}

function getLayer(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  if (norm.startsWith('packages/core/src/')) return 'core';
  if (norm.startsWith('packages/kernel/src/')) return 'kernel';
  if (norm.startsWith('apps/client/src/')) return 'client';
  if (norm.startsWith('apps/sync-server/src/')) return 'sync-server';
  return null;
}

export function checkFileContent(relPath, content) {
  const normPath = relPath.replace(/\\/g, '/');
  if (TEST_FILE_RE.test(normPath)) return [];

  const layer = getLayer(normPath);
  if (!layer) return [];

  const violations = [];
  const imports = extractImportSpecifiers(content);

  if (layer === 'core' || layer === 'kernel' || layer === 'sync-server') {
    const forbidden =
      layer === 'core'
        ? CORE_FORBIDDEN_IMPORTS
        : layer === 'kernel'
          ? KERNEL_FORBIDDEN_IMPORTS
          : SYNC_SERVER_FORBIDDEN_IMPORTS;
    for (const { specifier, line } of imports) {
      for (const rule of forbidden) {
        if (rule.test(specifier)) {
          violations.push({
            file: normPath,
            line,
            message: `${layer} must not import "${specifier}" (forbidden: ${rule.label})`,
          });
        }
      }
    }

    const stripped = stripCommentsAndStrings(content, { stripStrings: true });
    for (const { re, label } of DOM_GLOBAL_PATTERNS) {
      re.lastIndex = 0;
      let match;
      while ((match = re.exec(stripped)) !== null) {
        const line = stripped.slice(0, match.index).split('\n').length;
        violations.push({
          file: normPath,
          line,
          message: `${layer} must not access ${label} (${match[0].trim()})`,
        });
      }
    }
  }

  if (layer === 'client') {
    for (const { specifier, line } of imports) {
      if (/packages\/(core|kernel)\/src(\/|$)/.test(specifier)) {
        violations.push({
          file: normPath,
          line,
          message: `client must import from "@inward/core" or "@inward/kernel" instead of deep path "${specifier}"`,
        });
      }
    }
    if (!isClientCoreWriteAllowed(normPath)) {
      for (const { name, line } of extractNamedCoreImports(content)) {
        if (CORE_WRITE_FUNCTIONS.has(name)) {
          violations.push({
            file: normPath,
            line,
            message: `client must not import mutating @inward/core function "${name}" directly; route writes through @inward/kernel`,
          });
        }
      }
    }
  }

  return violations;
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      walkFiles(full, out);
    } else if (entry.isFile() && CODE_EXTENSIONS.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

export function checkWorkspace(rootDir) {
  const targetDirs = [
    path.join(rootDir, 'packages', 'core', 'src'),
    path.join(rootDir, 'packages', 'kernel', 'src'),
    path.join(rootDir, 'apps', 'client', 'src'),
    path.join(rootDir, 'apps', 'sync-server', 'src'),
  ];

  const violations = [];
  let checkedCount = 0;

  for (const dir of targetDirs) {
    for (const fullPath of walkFiles(dir)) {
      const relPath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
      if (TEST_FILE_RE.test(relPath)) continue;
      checkedCount += 1;
      const content = fs.readFileSync(fullPath, 'utf8');
      violations.push(...checkFileContent(relPath, content));
    }
  }

  return { checkedCount, violations };
}

const isMain =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { checkedCount, violations } = checkWorkspace(rootDir);

  if (violations.length > 0) {
    for (const v of violations) {
      console.error(`[arch] ${v.file}:${v.line} ${v.message}`);
    }
    process.exit(1);
  }

  console.log(`Arch boundary check passed (${checkedCount} files checked).`);
}
