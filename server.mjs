import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(ROOT, 'data');
const SYNC_LOG_PATH = path.join(DATA_DIR, 'sync-log.json');
const STOCK_STATE_PATH = path.join(DATA_DIR, 'stock-state.json');
const PORT = process.env.PORT || 8080;
const MAX_BODY_BYTES = 12 * 1024 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg'
};

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate'
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8') || '{}';
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

async function readJsonFile(filePath, fallback) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function writeJsonFile(filePath, data) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
}

async function processSyncOperations(operations) {
  const existingLog = await readJsonFile(SYNC_LOG_PATH, []);
  const stockState = await readJsonFile(STOCK_STATE_PATH, {});

  const seenIds = new Set(Array.isArray(existingLog) ? existingLog.map((op) => op.id) : []);
  const syncedIds = [];
  const rejected = [];
  const receivedAt = new Date().toISOString();

  for (const op of operations) {
    if (!op || !op.id) continue;

    if (seenIds.has(op.id)) {
      syncedIds.push(op.id);
      continue;
    }

    if (op.action === 'save_product' && Array.isArray(op.payload?.variants)) {
      for (const v of op.payload.variants) {
        if (v?.id) stockState[v.id] = Math.max(0, Number(v.stock || 0));
      }
    } else if (op.action === 'adjust_stock' && op.payload?.variantId) {
      const vid = op.payload.variantId;
      if (Number.isFinite(Number(op.payload.resultingStock))) {
        stockState[vid] = Math.max(0, Number(op.payload.resultingStock));
      }
    } else if (op.action === 'update_order_details' && op.payload?.stockSnapshots) {
      for (const [vid, qty] of Object.entries(op.payload.stockSnapshots)) {
        if (vid && Number.isFinite(Number(qty))) {
          stockState[vid] = Math.max(0, Number(qty));
        }
      }
    } else if (op.action === 'create_order' && Array.isArray(op.payload?.items)) {
      const unavailableItems = [];
      for (const item of op.payload.items) {
        if (!item?.variantId) continue;
        if (Object.prototype.hasOwnProperty.call(stockState, item.variantId)) {
          const available = Math.max(0, Number(stockState[item.variantId] || 0));
          const requested = Number(item.qty || 0);
          if (available < requested) {
            unavailableItems.push({
              productId: item.productId,
              variantId: item.variantId,
              name: item.name,
              variantLabel: item.variantLabel || '',
              requested,
              available
            });
          }
        }
      }

      if (unavailableItems.length > 0) {
        rejected.push({
          opId: op.id,
          orderId: op.entityId || op.payload?.id || '',
          orderNumber: op.payload?.orderNumber || '',
          code: 'OUT_OF_STOCK',
          unavailableItems
        });
        continue;
      }

      for (const item of op.payload.items) {
        if (item?.variantId && Object.prototype.hasOwnProperty.call(stockState, item.variantId)) {
          stockState[item.variantId] = Math.max(
            0,
            Number(stockState[item.variantId]) - Number(item.qty || 0)
          );
        }
      }
    } else if (
      op.action === 'update_order_status' &&
      op.payload?.status === 'cancelled' &&
      Array.isArray(op.payload?.restoredItems)
    ) {
      for (const item of op.payload.restoredItems) {
        if (item?.variantId && Object.prototype.hasOwnProperty.call(stockState, item.variantId)) {
          stockState[item.variantId] = Math.max(
            0,
            Number(stockState[item.variantId]) + Number(item.qty || 0)
          );
        }
      }
    }

    seenIds.add(op.id);
    syncedIds.push(op.id);
    existingLog.push({ ...op, receivedAt });
  }

  await writeJsonFile(SYNC_LOG_PATH, existingLog);
  await writeJsonFile(STOCK_STATE_PATH, stockState);

  return { syncedIds, rejected, stockState };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    let pathname = decodeURIComponent(url.pathname);

    if (pathname === '/api/health') {
      if (req.method === 'HEAD') {
        res.writeHead(200, { 'Cache-Control': 'no-store, no-cache, must-revalidate' });
        return res.end();
      }
      if (req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          service: 'activeX',
          serverTime: new Date().toISOString()
        });
      }
      return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
    }

    if (pathname === '/api/stock') {
      if (req.method === 'GET') {
        const stock = await readJsonFile(STOCK_STATE_PATH, {});
        return sendJson(res, 200, { ok: true, stock, serverTime: new Date().toISOString() });
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        const incoming = body?.stock && typeof body.stock === 'object' ? body.stock : {};
        const current = await readJsonFile(STOCK_STATE_PATH, {});
        const next = { ...current };
        for (const [vid, qty] of Object.entries(incoming)) {
          if (body?.overwrite || !Object.prototype.hasOwnProperty.call(next, vid)) {
            next[vid] = Math.max(0, Number(qty || 0));
          }
        }
        await writeJsonFile(STOCK_STATE_PATH, next);
        return sendJson(res, 200, { ok: true, stock: next });
      }
      return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
    }

    if (pathname === '/api/sync') {
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        const operations = Array.isArray(body?.operations) ? body.operations : [];
        const { syncedIds, rejected, stockState } = await processSyncOperations(operations);
        return sendJson(res, 200, {
          ok: true,
          syncedIds,
          rejected,
          stock: stockState,
          count: syncedIds.length,
          serverTime: new Date().toISOString()
        });
      }
      return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
    }

    if (pathname === '/data' || pathname.startsWith('/data/')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden');
    }

    if (pathname === '/') pathname = '/index.html';

    const filePath = path.resolve(ROOT, '.' + pathname);
    if (!filePath.startsWith(ROOT + path.sep)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden');
    }

    const data = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();

    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(data);
  } catch (err) {
    if (err.message === 'Payload too large') {
      return sendJson(res, 413, { ok: false, error: 'Payload too large' });
    }
    if (err.message === 'Invalid JSON body') {
      return sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
    }
    const status = err.code === 'ENOENT' ? 404 : 500;
    res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(status === 404 ? 'Not Found' : 'Server Error');
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`activeX يعمل على: http://localhost:${PORT}`);
});
