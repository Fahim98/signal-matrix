import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { afterEach, describe, it } from 'node:test';
import { openDatabase } from './db.mjs';
import { createRequestListener } from './index.mjs';

describe('backend SQLite API', () => {
  const cleanups = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      fn();
    }
  });

  function setupApp() {
    const db = openDatabase(':memory:');
    const listener = createRequestListener({ db, distDir: '__nonexistent__' });
    cleanups.push(() => db.close());

    async function call(method, urlPath, { body, playerId } = {}) {
      const payload = body !== undefined ? JSON.stringify(body) : '';
      const req = Readable.from(payload ? [Buffer.from(payload)] : []);
      req.method = method;
      req.url = urlPath;
      req.headers = {
        host: 'localhost',
        ...(playerId ? { 'x-player-id': playerId } : {}),
      };

      return await new Promise((resolve) => {
        const chunks = [];
        let status = 200;
        const headers = {};
        const res = {
          writeHead(code, hdrs) {
            status = code;
            Object.assign(headers, hdrs || {});
          },
          end(chunk) {
            if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({
              status,
              headers,
              json: text ? JSON.parse(text) : null,
            });
          },
        };
        void listener(req, res);
      });
    }

    return { call };
  }

  it('tracks daily start, progress, submission, and community comparison distribution', async () => {
    const { call } = setupApp();
    const dateKey = '2026-12-01';

    const startRes = await call('POST', `/api/daily/${dateKey}/start`, {
      playerId: 'player-a',
      body: { parNodes: 4 },
    });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.json.session.started, true);

    const progRes = await call('PUT', `/api/daily/${dateKey}/progress`, {
      playerId: 'player-a',
      body: {
        placed: { '1,1': 'slash' },
        elapsedSec: 12,
        hintsUsed: 0,
        parNodes: 4,
      },
    });
    assert.equal(progRes.status, 200);
    assert.deepEqual(progRes.json.session.placed, { '1,1': 'slash' });

    const submitRes = await call('POST', `/api/daily/${dateKey}/submit`, {
      playerId: 'player-a',
      body: {
        placed: { '1,1': 'slash', '2,2': 'backslash', '3,3': 'splitter', '4,4': 'slash' },
        nodesUsed: 4,
        parNodes: 4,
        elapsedSec: 18,
        bonusComplete: true,
        hintsUsed: 0,
      },
    });
    assert.equal(submitRes.status, 200);
    const submitJson = submitRes.json;

    assert.equal(submitJson.stats.won, 1);
    assert.equal(submitJson.stats.optimalCount, 1);
    assert.equal(submitJson.community.userResult.score, 100);
    assert.equal(submitJson.community.userResult.bolts, 3);
    assert.ok(submitJson.community.avgScore > 0);
    assert.ok(submitJson.community.totalPlayers >= 65);
    assert.ok(submitJson.community.userPercentile >= 80);

    const userTimeBucket = submitJson.community.timeBuckets.find((b) => b.isUserBucket);
    assert.equal(userTimeBucket?.id, 'u20');

    const userPieceBucket = submitJson.community.pieceBuckets.find((b) => b.isUserBucket);
    assert.equal(userPieceBucket?.id, 'par');

    const userTierBucket = submitJson.community.tierBuckets.find((b) => b.isUserBucket);
    assert.equal(userTierBucket?.id, 'b3');

    // Second player uses 1 hint (5 pieces > par 4, no bonus -> 60 - 15 = 45 pts, 1 bolt)
    const submit2Res = await call('POST', `/api/daily/${dateKey}/submit`, {
      playerId: 'player-b',
      body: {
        placed: {
          '1,1': 'slash',
          '1,2': 'slash',
          '1,3': 'slash',
          '1,4': 'slash',
          '2,1': 'backslash',
        },
        nodesUsed: 5,
        parNodes: 4,
        elapsedSec: 75,
        bonusComplete: false,
        hintsUsed: 1,
      },
    });
    assert.equal(submit2Res.status, 200);
    assert.equal(submit2Res.json.community.userResult.score, 45);
    assert.equal(submit2Res.json.community.userResult.bolts, 1);
    assert.equal(submit2Res.json.community.totalPlayers, submitJson.community.totalPlayers + 1);
  });

  it('stores, validates, and tracks solves for custom levels with short share IDs', async () => {
    const { call } = setupApp();

    // Reject broken custom payload and malformed JSON with 400
    const badRes = await call('POST', '/api/levels', {
      body: { label: 'Broken', size: 99, grid: [], targets: [{ r: 0, c: 0 }] },
    });
    assert.equal(badRes.status, 400);

    const grid = Array.from({ length: 5 }, () =>
      Array.from({ length: 5 }, () => ({ type: 'empty' }))
    );
    grid[0][1] = { type: 'emitter', dir: 'S' };
    grid[4][3] = { type: 'target' };

    const createRes = await call('POST', '/api/levels', {
      body: {
        label: 'Short Link Maze',
        size: 5,
        emitter: { r: 0, c: 1, dir: 'S' },
        grid,
        targets: [{ r: 4, c: 3 }],
        bonuses: [],
        parNodes: 3,
        maxNodes: 4,
        maxSplitters: 1,
        solutionNodes: {},
      },
    });
    assert.equal(createRes.status, 201);
    assert.match(createRes.json.shortId, /^[A-Za-z0-9_-]{6}$/);

    const solveRes = await call('POST', `/api/levels/${createRes.json.shortId}/solve`);
    assert.equal(solveRes.status, 200);

    const getRes = await call('GET', `/api/levels/${createRes.json.shortId}`);
    assert.equal(getRes.status, 200);
    assert.equal(getRes.json.label, 'Short Link Maze');
    assert.equal(getRes.json.plays, 1);
    assert.equal(getRes.json.solves, 1);
    assert.equal(getRes.json.isCustom, true);
  });

  it('expires currentStreak when a player missed yesterday', async () => {
    const { call } = setupApp();
    await call('POST', '/api/daily/2026-11-28/submit', {
      playerId: 'missed-player',
      body: {
        placed: { '1,1': 'slash' },
        nodesUsed: 4,
        parNodes: 4,
        elapsedSec: 30,
        bonusComplete: true,
        hintsUsed: 0,
      },
    });

    const res = await call('GET', '/api/daily/2026-12-01?par=4', {
      playerId: 'missed-player',
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.stats.currentStreak, 0);
    assert.equal(res.json.stats.maxStreak, 1);
  });
});
