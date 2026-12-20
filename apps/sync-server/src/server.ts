import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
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
  const spaces = new Map<string, InwardDB>();

  async function loadSpace(spaceId: string): Promise<InwardDB> {
    const cached = spaces.get(spaceId);
    if (cached) return cached;
    const filePath = path.join(dataDir, `${spaceId}.json`);
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed = JSON.parse(raw) as InwardDB;
      if (parsed && parsed.version === 2 && parsed.nodes) {
        const normalized = normalizeInwardDB(parsed);
        spaces.set(spaceId, normalized);
        return normalized;
      }
    } catch {
      // Fresh space
    }
    const empty = createEmptyDB();
    spaces.set(spaceId, empty);
    return empty;
  }

  async function saveSpace(spaceId: string, db: InwardDB): Promise<void> {
    spaces.set(spaceId, db);
    await fs.mkdir(dataDir, { recursive: true });
    const filePath = path.join(dataDir, `${spaceId}.json`);
    const tmpPath = `${filePath}.${Date.now()}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(db), 'utf8');
    await fs.rename(tmpPath, filePath);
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

    if (req.method === 'POST' && url.pathname === '/api/sync') {
      if (!isAuthorized(req)) {
        sendJson(res, 401, { ok: false, error: '同步密钥无效或未提供' });
        return;
      }

      try {
        const body = (await readJsonBody(req)) as SyncRequestBody;
        const spaceId = sanitizeSpaceId(body.spaceId);
        const clientSince = typeof body.since === 'number' && body.since > 0 ? body.since : 0;
        const serverDb = await loadSpace(spaceId);
        const now = Date.now();

        let nextDb = serverDb;
        if (body.delta && Array.isArray(body.delta.nodes)) {
          const merged = applySyncDelta(serverDb, body.delta);
          nextDb = merged.db;
          if (merged.changedLocal) {
            await saveSpace(spaceId, nextDb);
          }
        }

        const outDelta = computeDeltaSince(nextDb, clientSince, now);
        sendJson(res, 200, {
          ok: true,
          spaceId,
          serverTime: now,
          delta: outDelta,
        });
      } catch (err) {
        sendJson(res, 400, {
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
