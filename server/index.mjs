import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ValidationError,
  getCommunityComparison,
  getCustomLevel,
  getDailySession,
  getPlayerStats,
  openDatabase,
  recordCustomLevelSolve,
  requestDailyHint,
  saveCustomLevel,
  saveDailyProgress,
  startDailySession,
  submitDailyWin,
} from './db.mjs';
import { getCanonicalDateKey, validateDailyDateKey } from '../src/game/dailyCore.ts';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readJsonBody(req) {
  if ('body' in req && req.body !== undefined) {
    let parsedBody;
    try {
      parsedBody = req.body;
    } catch {
      throw new HttpError(400, 'Invalid JSON body');
    }
    if (typeof parsedBody === 'string') {
      if (!parsedBody) return {};
      try {
        return JSON.parse(parsedBody);
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
    }
    if (Buffer.isBuffer(parsedBody)) {
      const raw = parsedBody.toString('utf8');
      if (!raw) return {};
      try {
        return JSON.parse(raw);
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
    }
    if (typeof parsedBody === 'object' && parsedBody !== null) {
      return parsedBody;
    }
  }

  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 256 * 1024) {
      throw new HttpError(413, 'Payload too large');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

const VALID_CELL_TYPES = new Set(['empty', 'emitter', 'target', 'wall', 'hazard', 'bonus']);
const VALID_DIRS = new Set(['N', 'E', 'S', 'W']);

/** Validates custom puzzle geometry before storing it in SQLite. */
function isValidCustomPuzzle(body) {
  if (!body || typeof body !== 'object') return false;
  const size = Number(body.size);
  if (!Number.isInteger(size) || size < 5 || size > 9) return false;
  if (!Array.isArray(body.grid) || body.grid.length !== size) return false;

  let emitterCount = 0;
  let targetCount = 0;
  for (let r = 0; r < size; r++) {
    const row = body.grid[r];
    if (!Array.isArray(row) || row.length !== size) return false;
    for (let c = 0; c < size; c++) {
      const cell = row[c];
      if (!cell || typeof cell !== 'object' || !VALID_CELL_TYPES.has(cell.type)) return false;
      if (cell.type === 'emitter') {
        if (!VALID_DIRS.has(cell.dir)) return false;
        emitterCount++;
      } else if (cell.type === 'target') {
        targetCount++;
      }
    }
  }

  return emitterCount === 1 && targetCount >= 1 && Array.isArray(body.targets) && body.targets.length === targetCount;
}

function resolvePlayerId(req, url) {
  const headerId = req.headers['x-player-id'];
  const queryId = url.searchParams.get('playerId');
  const raw = (typeof headerId === 'string' ? headerId : queryId || '').trim();
  return raw.slice(0, 64) || 'anonymous';
}

/**
 * Pure request listener wired to the given SQLite database instance.
 * Exported separately so tests can exercise the full HTTP routing layer without opening TCP sockets.
 */
export function createRequestListener({
  db,
  distDir = path.resolve(process.cwd(), 'dist'),
  now = () => Date.now(),
}) {
  return async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const rewrittenApiPath = url.searchParams.get('__path');
      const pathname =
        rewrittenApiPath !== null
          ? `/api/${rewrittenApiPath.replace(/^\/+/, '')}`
          : url.pathname;
      const method = req.method || 'GET';
      const nowMs = now();

      if (pathname === '/api/health' && method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          canonicalDateKey: getCanonicalDateKey(new Date(nowMs)),
          serverNow: nowMs,
        });
      }

      // Daily routes: /api/daily/:dateKey[/start|/progress|/hint|/submit|/community]
      const dailyMatch = pathname.match(
        /^\/api\/daily\/([^/]+)(?:\/(start|progress|hint|submit|community))?$/
      );
      if (dailyMatch) {
        const dateKey = dailyMatch[1];
        const action = dailyMatch[2] || null;
        const access =
          action === 'start' || action === 'progress' || action === 'hint' || action === 'submit'
            ? 'mutate'
            : 'read';
        const dateCheck = validateDailyDateKey(dateKey, nowMs, access);
        if (!dateCheck.ok) {
          return sendJson(res, 400, { error: dateCheck.error });
        }
        const playerId = resolvePlayerId(req, url);

        if (!action && method === 'GET') {
          const [session, stats, community] = await Promise.all([
            getDailySession(db, playerId, dateKey, nowMs),
            getPlayerStats(db, playerId, dateKey, nowMs),
            getCommunityComparison(db, dateKey, playerId, nowMs),
          ]);
          return sendJson(res, 200, {
            session,
            stats,
            community,
            canonicalDateKey: dateCheck.todayKey,
            serverNow: nowMs,
          });
        }

        if (action === 'community' && method === 'GET') {
          const community = await getCommunityComparison(db, dateKey, playerId, nowMs);
          return sendJson(res, 200, community);
        }

        if (action === 'start' && method === 'POST') {
          await readJsonBody(req);
          const session = await startDailySession(db, playerId, dateKey, nowMs);
          return sendJson(res, 200, {
            session,
            canonicalDateKey: dateCheck.todayKey,
            serverNow: nowMs,
          });
        }

        if (action === 'progress' && method === 'PUT') {
          const body = await readJsonBody(req);
          const session = await saveDailyProgress(db, playerId, dateKey, body, nowMs);
          return sendJson(res, 200, { session });
        }

        if (action === 'hint' && method === 'POST') {
          const body = await readJsonBody(req);
          const result = await requestDailyHint(db, playerId, dateKey, body, nowMs);
          return sendJson(res, 200, result);
        }

        if (action === 'submit' && method === 'POST') {
          const body = await readJsonBody(req);
          const result = await submitDailyWin(db, playerId, dateKey, body, nowMs);
          return sendJson(res, 200, result);
        }

        return sendJson(res, 405, { error: 'Method not allowed' });
      }

      // Custom level short-link routes: POST /api/levels, GET /api/levels/:shortId, POST /api/levels/:shortId/solve
      if (pathname === '/api/levels' && method === 'POST') {
        const body = await readJsonBody(req);
        if (!isValidCustomPuzzle(body)) {
          return sendJson(res, 400, { error: 'Invalid custom puzzle payload' });
        }
        const saved = await saveCustomLevel(db, body);
        return sendJson(res, 201, saved);
      }

      const levelSolveMatch = pathname.match(/^\/api\/levels\/([A-Za-z0-9_-]{4,16})\/solve$/);
      if (levelSolveMatch && method === 'POST') {
        const updated = await recordCustomLevelSolve(db, levelSolveMatch[1]);
        if (!updated) return sendJson(res, 404, { error: 'Custom puzzle not found' });
        return sendJson(res, 200, { ok: true });
      }

      const levelMatch = pathname.match(/^\/api\/levels\/([A-Za-z0-9_-]{4,16})$/);
      if (levelMatch && method === 'GET') {
        const level = await getCustomLevel(db, levelMatch[1]);
        if (!level) return sendJson(res, 404, { error: 'Custom puzzle not found' });
        return sendJson(res, 200, level);
      }

      // Serve production static files from `dist/` when built (single-port production deployment)
      if (distDir !== null && method === 'GET' && fs.existsSync(distDir)) {
        const safePath = pathname === '/' ? '/index.html' : pathname;
        const resolved = path.resolve(distDir, `.${safePath}`);
        const fileToServe =
          resolved.startsWith(distDir) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()
            ? resolved
            : path.join(distDir, 'index.html');

        if (fs.existsSync(fileToServe)) {
          const ext = path.extname(fileToServe);
          res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          });
          fs.createReadStream(fileToServe).pipe(res);
          return;
        }
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const status =
        err instanceof HttpError ? err.status : err instanceof ValidationError ? 400 : 500;
      return sendJson(res, status, { error: err instanceof Error ? err.message : 'Server error' });
    }
  };
}

/** Creates a Node `http.Server` wrapping `createRequestListener`. */
export function createAppServer(options) {
  return http.createServer(createRequestListener(options));
}

// Start the server directly when executed as the main entry point (`node server/index.mjs`)
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const port = Number(process.env.PORT || 3001);
  const db = await openDatabase();
  const server = createAppServer({ db });
  server.listen(port, () => {
    console.log(`Signal Matrix API server listening on http://localhost:${port}`);
  });
}
