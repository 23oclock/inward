import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  type InwardDB,
  type SyncDelta,
  applySyncDelta,
  computeDeltaSince,
  createEmptyDB,
  normalizeInwardDB,
} from '@inward/core';

export interface SyncServerOptions {
  port?: number;
  host?: string;
  dataDir?: string;
  token?: string;
}

interface SyncRequestBody {
  spaceId?: string;
  since?: number;
  delta?: SyncDelta;
}

interface VersionCursor { generation: string; revision: number }
interface VersionedSyncRequestBody {
  spaceId?: string;
  cursor?: VersionCursor;
  delta?: SyncDelta;
}
interface SpaceState {
  generation: string;
  revision: number;
  db: InwardDB;
  nodeRevisions: Record<string, number>;
  propertyDefRevisions: Record<string, number>;
}

class SyncStorageError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidStoredDB(value: unknown): value is InwardDB {
  if (!isRecord(value) || value.version !== 2 || !isRecord(value.nodes) || !isRecord(value.propertyDefs)) {
    return false;
  }
  for (const [id, node] of Object.entries(value.nodes)) {
    if (!isRecord(node) || node.id !== id || typeof node.content !== 'string' || !Array.isArray(node.children)) {
      return false;
    }
  }
  for (const [id, def] of Object.entries(value.propertyDefs)) {
    if (!isRecord(def) || def.id !== id || typeof def.name !== 'string' || typeof def.type !== 'string') {
      return false;
    }
  }
  return true;
}

function isRevisionMap(value: unknown, revision: number): value is Record<string, number> {
  return isRecord(value) && Object.values(value).every((n) =>
    Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= revision);
}

function hasRevisionEntries<T>(records: Record<string, T>, revisions: Record<string, number>): boolean {
  return Object.keys(records).every((id) => Number.isSafeInteger(revisions[id]));
}

function changedKeys<T>(before: Record<string, T>, after: Record<string, T>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) =>
    JSON.stringify(before[key]) !== JSON.stringify(after[key]));
}

function sanitizeSpaceId(raw?: string): string {
  const cleaned = (raw || 'default').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return cleaned.slice(0, 64) || 'default';
}

function setCorsHeaders(res: http.ServerResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

const SAFE_ASSET_ID_RE = /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9]{1,8}$/;

function mimeFromAssetId(assetId: string): string {
  const ext = path.extname(assetId).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml';
    case '.avif':
      return 'image/avif';
    case '.bmp':
      return 'image/bmp';
    default:
      return 'application/octet-stream';
  }
}

async function readBinaryBody(
  req: http.IncomingMessage,
  maxBytes = 25 * 1024 * 1024,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Asset payload too large (max 25MB)'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  setCorsHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: http.IncomingMessage, maxBytes = 25 * 1024 * 1024): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export function createSyncServer(options: SyncServerOptions = {}): {
  server: http.Server;
  start: () => Promise<{ port: number; host: string }>;
  stop: () => Promise<void>;
} {
  const dataDir =
    options.dataDir ??
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data');
  const expectedToken = (options.token ?? process.env.INWARD_SYNC_TOKEN ?? '').trim();
  const spaces = new Map<string, SpaceState>();
  const spaceQueues = new Map<string, Promise<void>>();

  async function withSpaceLock<T>(spaceId: string, operation: () => Promise<T>): Promise<T> {
    const previous = spaceQueues.get(spaceId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    spaceQueues.set(spaceId, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (spaceQueues.get(spaceId) === current) spaceQueues.delete(spaceId);
    }
  }

  async function loadSpace(spaceId: string): Promise<SpaceState> {
    const cached = spaces.get(spaceId);
    if (cached) return cached;
    const filePath = path.join(dataDir, `${spaceId}.json`);
    let raw: string;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        const empty = createEmptyDB();
        const initial: SpaceState = {
          generation: randomUUID(), revision: 0, db: empty,
          nodeRevisions: {}, propertyDefRevisions: {},
        };
        await saveSpace(spaceId, initial);
        return initial;
      }
      throw new SyncStorageError(`读取同步空间失败: ${spaceId}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new SyncStorageError(`同步空间文件损坏: ${spaceId}`);
    }
    let state: SpaceState;
    if (isValidStoredDB(parsed)) {
      let db: InwardDB;
      try { db = normalizeInwardDB(parsed); }
      catch { throw new SyncStorageError(`同步空间文件格式无效: ${spaceId}`); }
      const backupPath = `${filePath}.v2.bak`;
      try { await fs.copyFile(filePath, backupPath, fs.constants.COPYFILE_EXCL); }
      catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw new SyncStorageError(`备份旧同步空间失败: ${spaceId}`);
        }
      }
      state = {
        generation: randomUUID(), revision: 0, db,
        nodeRevisions: Object.fromEntries(Object.keys(db.nodes).map((id) => [id, 0])),
        propertyDefRevisions: Object.fromEntries(Object.keys(db.propertyDefs).map((id) => [id, 0])),
      };
      await saveSpace(spaceId, state);
      return state;
    }
    if (!isRecord(parsed) || parsed.formatVersion !== 3 || typeof parsed.generation !== 'string' ||
      !Number.isSafeInteger(parsed.revision) || (parsed.revision as number) < 0 ||
      !isValidStoredDB(parsed.db) || !isRevisionMap(parsed.nodeRevisions, parsed.revision as number) ||
      !isRevisionMap(parsed.propertyDefRevisions, parsed.revision as number) ||
      !hasRevisionEntries(parsed.db.nodes, parsed.nodeRevisions) ||
      !hasRevisionEntries(parsed.db.propertyDefs, parsed.propertyDefRevisions)) {
      throw new SyncStorageError(`同步空间文件版本不支持或格式无效: ${spaceId}`);
    }
    state = {
      generation: parsed.generation,
      revision: parsed.revision as number,
      db: parsed.db,
      nodeRevisions: parsed.nodeRevisions,
      propertyDefRevisions: parsed.propertyDefRevisions,
    };
    spaces.set(spaceId, state);
    return state;
  }

  async function saveSpace(spaceId: string, state: SpaceState): Promise<void> {
    const filePath = path.join(dataDir, `${spaceId}.json`);
    const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    let createdTemp = false;
    try {
      await fs.mkdir(dataDir, { recursive: true });
      const handle = await fs.open(tmpPath, 'wx');
      createdTemp = true;
      try {
        await handle.writeFile(JSON.stringify({
          formatVersion: 3,
          generation: state.generation,
          revision: state.revision,
          db: state.db,
          nodeRevisions: state.nodeRevisions,
          propertyDefRevisions: state.propertyDefRevisions,
        }), 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(tmpPath, filePath);
      spaces.set(spaceId, state);
    } catch (err) {
      if (createdTemp) await fs.rm(tmpPath, { force: true }).catch(() => undefined);
      throw new SyncStorageError(`写入同步空间失败: ${spaceId}`);
    }
  }

  async function mergeAndCommit(spaceId: string, state: SpaceState, delta: SyncDelta): Promise<SpaceState> {
    const merged = applySyncDelta(state.db, delta);
    const changedNodes = changedKeys(state.db.nodes, merged.db.nodes);
    const changedDefs = changedKeys(state.db.propertyDefs, merged.db.propertyDefs);
    if (changedNodes.length === 0 && changedDefs.length === 0) return state;
    const revision = state.revision + 1;
    const next: SpaceState = {
      ...state,
      db: merged.db,
      revision,
      nodeRevisions: { ...state.nodeRevisions },
      propertyDefRevisions: { ...state.propertyDefRevisions },
    };
    for (const id of changedNodes) next.nodeRevisions[id] = revision;
    for (const id of changedDefs) next.propertyDefRevisions[id] = revision;
    await saveSpace(spaceId, next);
    return next;
  }

  function isAuthorized(req: http.IncomingMessage): boolean {
    if (!expectedToken) return true;
    const auth = req.headers.authorization ?? '';
    return auth === `Bearer ${expectedToken}`;
  }

  const server = http.createServer(async (req, res) => {
    setCorsHeaders(res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');

    if (req.method === 'GET' && (url.pathname === '/api/health' || url.pathname === '/health')) {
      sendJson(res, 200, {
        ok: true,
        service: 'inward-sync-server',
        version: 2,
        authRequired: Boolean(expectedToken),
        serverTime: Date.now(),
      });
      return;
    }

    if (req.method === 'POST' && (url.pathname === '/api/sync' || url.pathname === '/api/sync/v3')) {
      if (!isAuthorized(req)) {
        sendJson(res, 401, { ok: false, error: '同步密钥无效或未提供' });
        return;
      }

      try {
        const body = (await readJsonBody(req)) as SyncRequestBody & VersionedSyncRequestBody;
        const spaceId = sanitizeSpaceId(body.spaceId);
        if (url.pathname === '/api/sync/v3' && body.cursor !== undefined &&
          (typeof body.cursor.generation !== 'string' || !Number.isSafeInteger(body.cursor.revision) || body.cursor.revision < 0)) {
          sendJson(res, 400, { ok: false, error: '同步游标无效' });
          return;
        }
        const clientSince = typeof body.since === 'number' && body.since > 0 ? body.since : 0;
        const response = await withSpaceLock(spaceId, async () => {
          let state = await loadSpace(spaceId);
          const now = Date.now();
          if (body.delta && Array.isArray(body.delta.nodes)) {
            state = await mergeAndCommit(spaceId, state, body.delta);
          }
          if (url.pathname === '/api/sync/v3') {
            const supplied = body.cursor;
            const fullSync = !supplied || supplied.generation !== state.generation || supplied.revision > state.revision;
            const afterRevision = fullSync ? -1 : supplied.revision;
            return {
              spaceId,
              protocolVersion: 3,
              cursor: { generation: state.generation, revision: state.revision },
              fullSync,
              delta: {
                since: fullSync ? 0 : supplied.revision,
                serverTime: now,
                nodes: Object.entries(state.db.nodes)
                  .filter(([id]) => fullSync || (state.nodeRevisions[id] ?? 0) > afterRevision)
                  .map(([, node]) => node),
                propertyDefs: Object.entries(state.db.propertyDefs)
                  .filter(([id]) => fullSync || (state.propertyDefRevisions[id] ?? 0) > afterRevision)
                  .map(([, def]) => def),
              } satisfies SyncDelta,
            };
          }
          return { spaceId, serverTime: now, delta: computeDeltaSince(state.db, clientSince, now) };
        });
        sendJson(res, 200, {
          ok: true,
          ...response,
        });
      } catch (err) {
        const status = err instanceof SyncStorageError ? 500 : 400;
        sendJson(res, status, {
          ok: false,
          error: err instanceof Error ? err.message : '同步请求解析失败',
        });
      }
      return;
    }

    // Binary asset endpoints: HEAD / GET / PUT / DELETE /api/assets/:spaceId/:assetId
    const assetMatch = url.pathname.match(/^\/api\/assets\/([^/]+)\/([^/]+)$/);
    if (
      assetMatch &&
      (req.method === 'HEAD' ||
        req.method === 'GET' ||
        req.method === 'PUT' ||
        req.method === 'DELETE')
    ) {
      if (!isAuthorized(req)) {
        sendJson(res, 401, { ok: false, error: '同步密钥无效或未提供' });
        return;
      }
      const spaceId = sanitizeSpaceId(decodeURIComponent(assetMatch[1]));
      const assetId = decodeURIComponent(assetMatch[2]);
      if (!SAFE_ASSET_ID_RE.test(assetId)) {
        sendJson(res, 400, { ok: false, error: '非法资产文件名' });
        return;
      }
      const assetsDir = path.join(dataDir, spaceId, 'assets');
      const assetPath = path.join(assetsDir, assetId);

      if (req.method === 'HEAD') {
        try {
          const stat = await fs.stat(assetPath);
          setCorsHeaders(res);
          res.writeHead(200, {
            'Content-Type': mimeFromAssetId(assetId),
            'Content-Length': String(stat.size),
            'Cache-Control': 'public, max-age=31536000, immutable',
          });
          res.end();
        } catch {
          res.writeHead(404);
          res.end();
        }
        return;
      }

      if (req.method === 'GET') {
        try {
          const buf = await fs.readFile(assetPath);
          setCorsHeaders(res);
          res.writeHead(200, {
            'Content-Type': mimeFromAssetId(assetId),
            'Content-Length': String(buf.length),
            'Cache-Control': 'public, max-age=31536000, immutable',
          });
          res.end(buf);
        } catch {
          sendJson(res, 404, { ok: false, error: 'Asset not found' });
        }
        return;
      }

      if (req.method === 'PUT') {
        try {
          const buf = await readBinaryBody(req);
          await fs.mkdir(assetsDir, { recursive: true });
          const tmpPath = `${assetPath}.${Date.now()}.tmp`;
          await fs.writeFile(tmpPath, buf);
          await fs.rename(tmpPath, assetPath);
          sendJson(res, 200, { ok: true, assetId, size: buf.length });
        } catch (err) {
          sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : '资产上传失败',
          });
        }
        return;
      }

      if (req.method === 'DELETE') {
        try {
          await fs.unlink(assetPath);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
            sendJson(res, 500, { ok: false, error: '资产删除失败' });
            return;
          }
        }
        sendJson(res, 200, { ok: true, assetId });
        return;
      }
    }

    sendJson(res, 404, { ok: false, error: 'Not Found' });
  });

  const host = options.host ?? process.env.INWARD_SYNC_HOST ?? '0.0.0.0';
  const port = options.port ?? Number(process.env.INWARD_SYNC_PORT ?? 8787);

  return {
    server,
    start: () =>
      new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          const addr = server.address();
          const boundPort = typeof addr === 'object' && addr ? addr.port : port;
          resolve({ port: boundPort, host });
        });
      }),
    stop: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

// Run directly when invoked via `node ./src/server.ts`
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const srv = createSyncServer();
  srv.start().then(({ port, host }) => {
    console.log(`[Inward Sync Server] listening on http://${host}:${port}`);
    console.log(`  Health: http://localhost:${port}/api/health`);
    console.log(`  Sync:   POST http://localhost:${port}/api/sync`);
  });
}
