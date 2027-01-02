import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFileContent } from './check-arch-boundaries.mjs';

test('clean core, kernel, and client files pass with zero violations', () => {
  assert.deepEqual(
    checkFileContent(
      'packages/core/src/engine.ts',
      `import type { InwardDB } from './types.ts';\nexport const ok = (db: InwardDB) => db;\n`,
    ),
    [],
  );

  assert.deepEqual(
    checkFileContent(
      'packages/kernel/src/kernel.ts',
      `import { createEmptyDB } from '@inward/core';\nexport const boot = () => createEmptyDB();\n`,
    ),
    [],
  );

  assert.deepEqual(
    checkFileContent(
      'apps/client/src/App.tsx',
      `import React from 'react';\nimport { createEmptyDB } from '@inward/core';\n`,
    ),
    [],
  );
});

test('core rejects forbidden imports (react, tauri, kernel)', () => {
  const v1 = checkFileContent('packages/core/src/bad.ts', `import React from 'react';\n`);
  assert.equal(v1.length, 1);

  const v2 = checkFileContent(
    'packages/core/src/bad.ts',
    `import { invoke } from '@tauri-apps/api/core';\n`,
  );
  assert.equal(v2.length, 1);

  const v3 = checkFileContent(
    'packages/core/src/bad.ts',
    `import { createKernel } from '@inward/kernel';\n`,
  );
  assert.equal(v3.length, 1);
});

test('core rejects DOM/browser globals in code, but ignores comments and strings', () => {
  const bad = checkFileContent(
    'packages/core/src/bad.ts',
    [
      'const a = indexedDB.open("x");',
      'const b = localStorage.getItem("y");',
      'const c = window.location.href;',
      'const d = document.body;',
    ].join('\n'),
  );
  assert.equal(bad.length, 4);

  const safe = checkFileContent(
    'packages/core/src/safe.ts',
    [
      '// localStorage and indexedDB are handled in client',
      '/* window.location and document.body are ignored in comments */',
      'const doc = "localStorage window.document indexedDB";',
    ].join('\n'),
  );
  assert.deepEqual(safe, []);
});

test('kernel rejects react and DOM globals', () => {
  const bad = checkFileContent(
    'packages/kernel/src/bad.ts',
    `import { useState } from 'react';\nconst el = document.createElement('div');\n`,
  );
  assert.equal(bad.length, 2);
});

test('client rejects deep relative imports into packages/core/src or packages/kernel/src', () => {
  const bad = checkFileContent(
    'apps/client/src/Bad.tsx',
    `import { createId } from '../../../packages/core/src/engine';\n`,
  );
  assert.equal(bad.length, 1);
});

test('client rejects direct @inward/core write imports while allowing read-only and type imports', () => {
  const bad = checkFileContent(
    'apps/client/src/components/BadWriter.tsx',
    [
      "import { createChildNode, deleteNode as removeNode, getNodeDisplayTitle } from '@inward/core';",
      "import { type InwardNode, updateNodeContent } from '@inward/core';",
    ].join('\n'),
  );
  assert.equal(bad.length, 3);
  assert.match(bad[0].message, /createChildNode/);
  assert.match(bad[1].message, /deleteNode/);
  assert.match(bad[2].message, /updateNodeContent/);

  const readOnlyAndTypes = checkFileContent(
    'apps/client/src/components/GoodReader.tsx',
    [
      "import type { InwardDB, createChildNode } from '@inward/core';",
      "import { type InwardNode, type deleteNode, createEmptyDB, getNodeDisplayTitle, normalizeInwardDB } from '@inward/core';",
    ].join('\n'),
  );
  assert.deepEqual(readOnlyAndTypes, []);

  const syncAllowed = checkFileContent(
    'apps/client/src/utils/syncClient.ts',
    "import { applySyncDelta, mergeInwardDB, normalizeInwardDB } from '@inward/core';\n",
  );
  assert.deepEqual(syncAllowed, []);

  const kernelBridgeAllowed = checkFileContent(
    'apps/client/src/kernel/clientKernel.ts',
    "import { ensureSystemViewNodes } from '@inward/core';\n",
  );
  assert.deepEqual(kernelBridgeAllowed, []);
});

test('core and kernel reject Node I/O imports', () => {
  const coreNode = checkFileContent(
    'packages/core/src/badNode.ts',
    "import fs from 'node:fs/promises';\nimport { DatabaseSync } from 'node:sqlite';\n",
  );
  assert.equal(coreNode.length, 2);

  const kernelNode = checkFileContent(
    'packages/kernel/src/badNode.ts',
    "import http from 'node:http';\n",
  );
  assert.equal(kernelNode.length, 1);
});

test('sync-server rejects UI/DOM/client imports while allowing core and node:http/fs', () => {
  const bad = checkFileContent(
    'apps/sync-server/src/bad.ts',
    "import React from 'react';\nimport { foo } from 'apps/client/src/App';\nconst x = window.location;\n",
  );
  assert.equal(bad.length, 3);

  const ok = checkFileContent(
    'apps/sync-server/src/ok.ts',
    "import http from 'node:http';\nimport fs from 'node:fs/promises';\nimport { applySyncDelta } from '@inward/core';\n",
  );
  assert.deepEqual(ok, []);
});
