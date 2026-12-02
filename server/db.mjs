import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

/**
 * Time buckets (in seconds) used for the Daily Solve Time Distribution graph.
 * Keeping bucket boundaries identical between server aggregation and UI labels ensures consistency.
 */
export const TIME_BUCKETS = [
  { id: 'u20', label: '<20s', min: 0, max: 19 },
  { id: '20_40', label: '20–40s', min: 20, max: 39 },
  { id: '40_60', label: '40–60s', min: 40, max: 59 },
  { id: '1_2m', label: '1–2m', min: 60, max: 119 },
  { id: '2_3m', label: '2–3m', min: 120, max: 179 },
  { id: '3m_plus', label: '3m+', min: 180, max: Number.POSITIVE_INFINITY },
];

/** Deterministic 32-bit FNV-1a hash + Mulberry32 PRNG for seeding daily baseline cohorts. */
function createSeededRng(seedStr) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let a = h || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Opens or initializes the SQLite database at `dbPath` (use `':memory:'` in tests).
 */
export function openDatabase(dbPath = path.resolve(process.cwd(), 'data', 'signal-matrix.db')) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS daily_sessions (
      player_id TEXT NOT NULL,
      date_key TEXT NOT NULL,
      started_at INTEGER,
      placed_json TEXT NOT NULL DEFAULT '{}',
      hints_used INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0,
      nodes_used INTEGER,
      elapsed_sec INTEGER NOT NULL DEFAULT 0,
      bonus_complete INTEGER NOT NULL DEFAULT 0,
      par_nodes INTEGER NOT NULL DEFAULT 4,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (player_id, date_key)
    );

    CREATE TABLE IF NOT EXISTS daily_submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date_key TEXT NOT NULL,
      player_id TEXT NOT NULL,
      elapsed_sec INTEGER NOT NULL,
      nodes_used INTEGER NOT NULL,
      par_nodes INTEGER NOT NULL,
      bonus_complete INTEGER NOT NULL DEFAULT 0,
      hints_used INTEGER NOT NULL DEFAULT 0,
      is_seed INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(date_key, player_id)
    );

    CREATE TABLE IF NOT EXISTS custom_levels (
      short_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      plays INTEGER NOT NULL DEFAULT 0,
      solves INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);

  return db;
}

/**
 * Ensures a realistic baseline cohort exists in `daily_submissions` for `dateKey`
 * so the daily comparison bell curve is meaningful even on a brand-new server.
 * Tagged with `is_seed = 1` so real user submissions blend seamlessly alongside it.
 */
export function ensureCommunityBaseline(db, dateKey, parNodes = 5) {
  const existing = db
    .prepare('SELECT COUNT(*) AS cnt FROM daily_submissions WHERE date_key = ?')
    .get(dateKey);

  if (existing && existing.cnt >= 45) return;

  const rng = createSeededRng(`community-baseline:${dateKey}`);
  const nowIso = new Date().toISOString();
  const insert = db.prepare(`
    INSERT OR IGNORE INTO daily_submissions
      (date_key, player_id, elapsed_sec, nodes_used, par_nodes, bonus_complete, hints_used, is_seed, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
  `);

  // Box-Muller normal-ish distribution centered around ~52s with natural right skew
  const cohortSize = 64;
  for (let i = 0; i < cohortSize; i++) {
    const u1 = Math.max(0.0001, rng());
    const u2 = rng();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const rawTime = Math.round(52 + z * 28 + (rng() < 0.2 ? rng() * 55 : 0));
    const elapsedSec = Math.max(11, Math.min(260, rawTime));

    const overParRoll = rng();
    const extraNodes = overParRoll < 0.54 ? 0 : overParRoll < 0.88 ? 1 : 2;
    const nodesUsed = Math.max(1, parNodes + extraNodes);
    const bonusComplete = rng() < 0.62 ? 1 : 0;
    const hintsUsed = rng() < 0.18 ? 1 : 0;

    insert.run(
      dateKey,
      `seed-${dateKey}-${i}`,
      elapsedSec,
      nodesUsed,
      parNodes,
      bonusComplete,
      hintsUsed,
      nowIso
    );
  }
}

function getPreviousDateKey(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - 1));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Pure Star/Bolt Tier scoring (100 max):
 * 60 base + 20 On Par + 20 Bonus Star - 15 per hint (min 10).
 * Hints also cap maximum bolts: 1 hint -> max 2 bolts, 2+ hints -> max 1 bolt.
 */
export function computeScoreAndBolts({ nodesUsed, parNodes, bonusComplete, hintsUsed }) {
  const onPar = nodesUsed <= parNodes;
  const safeHints = Math.max(0, Math.floor(hintsUsed || 0));
  const rawScore = 60 + (onPar ? 20 : 0) + (bonusComplete ? 20 : 0) - safeHints * 15;
  const score = Math.max(10, Math.min(100, rawScore));

  let rawBolts = 1;
  if (onPar && bonusComplete) rawBolts = 3;
  else if (onPar || bonusComplete) rawBolts = 2;

  const maxBoltsByHints = safeHints >= 2 ? 1 : safeHints === 1 ? 2 : 3;
  const bolts = Math.min(rawBolts, maxBoltsByHints);
  return { score, bolts };
}

/** Computes a player's aggregated Daily stats and history from `daily_sessions`. */
export function getPlayerStats(db, playerId, referenceDateKey = null) {
  const rows = db
    .prepare(
      `SELECT date_key, nodes_used, par_nodes, elapsed_sec, bonus_complete, hints_used
       FROM daily_sessions
       WHERE player_id = ? AND completed = 1
       ORDER BY date_key ASC`
    )
    .all(playerId);

  const history = {};
  let optimalCount = 0;
  let currentStreak = 0;
  let maxStreak = 0;
  let lastSolvedDate = null;

  for (const row of rows) {
    const bonusComplete = Boolean(row.bonus_complete);
    const nodesUsed = Number(row.nodes_used ?? row.par_nodes);
    const parNodes = Number(row.par_nodes ?? 4);
    const hintsUsed = Number(row.hints_used ?? 0);

    const { score, bolts } = computeScoreAndBolts({
      nodesUsed,
      parNodes,
      bonusComplete,
      hintsUsed,
    });

    history[row.date_key] = {
      nodesUsed,
      parNodes,
      elapsedSec: Number(row.elapsed_sec ?? 0),
      bonusComplete,
      hintsUsed,
      score,
      bolts,
    };

    if (nodesUsed <= parNodes && bonusComplete && hintsUsed === 0) {
      optimalCount++;
    }

    if (lastSolvedDate && getPreviousDateKey(row.date_key) === lastSolvedDate) {
      currentStreak += 1;
    } else {
      currentStreak = 1;
    }
    maxStreak = Math.max(maxStreak, currentStreak);
    lastSolvedDate = row.date_key;
  }

  // Expire currentStreak to 0 if the player missed yesterday relative to referenceDateKey
  if (referenceDateKey && lastSolvedDate) {
    const yesterdayKey = getPreviousDateKey(referenceDateKey);
    if (lastSolvedDate !== referenceDateKey && lastSolvedDate !== yesterdayKey) {
      currentStreak = 0;
    }
  }

  return {
    played: rows.length,
    won: rows.length,
    currentStreak,
    maxStreak,
    optimalCount,
    lastSolvedDate,
    history,
  };
}

/** Fetches a player's session state for `dateKey` if one exists. */
export function getDailySession(db, playerId, dateKey) {
  const row = db
    .prepare('SELECT * FROM daily_sessions WHERE player_id = ? AND date_key = ?')
    .get(playerId, dateKey);

  if (!row) return null;

  return {
    dateKey: row.date_key,
    started: Boolean(row.started_at),
    startedAt: row.started_at ? Number(row.started_at) : null,
    placed: JSON.parse(row.placed_json || '{}'),
    hintsUsed: Number(row.hints_used ?? 0),
    completed: Boolean(row.completed),
    elapsedSec: Number(row.elapsed_sec ?? 0),
    nodesUsed: row.nodes_used !== null ? Number(row.nodes_used) : null,
    bonusComplete: Boolean(row.bonus_complete),
  };
}

/** Starts (or idempotently retrieves) a player's Daily Challenge session timestamp. */
export function startDailySession(db, playerId, dateKey, parNodes = 5) {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const existing = db
    .prepare('SELECT started_at FROM daily_sessions WHERE player_id = ? AND date_key = ?')
    .get(playerId, dateKey);

  if (!existing) {
    db.prepare(
      `INSERT INTO daily_sessions
        (player_id, date_key, started_at, placed_json, hints_used, completed, elapsed_sec, par_nodes, updated_at)
       VALUES (?, ?, ?, '{}', 0, 0, 0, ?, ?)`
    ).run(playerId, dateKey, nowMs, parNodes, nowIso);
  } else if (!existing.started_at) {
    db.prepare(
      'UPDATE daily_sessions SET started_at = ?, updated_at = ? WHERE player_id = ? AND date_key = ?'
    ).run(nowMs, nowIso, playerId, dateKey);
  }

  return getDailySession(db, playerId, dateKey);
}

/** Persists in-progress placements and elapsed time for an active Daily session. */
export function saveDailyProgress(db, playerId, dateKey, { placed, elapsedSec, hintsUsed, parNodes }) {
  const nowIso = new Date().toISOString();
  const existing = db
    .prepare('SELECT completed, started_at FROM daily_sessions WHERE player_id = ? AND date_key = ?')
    .get(playerId, dateKey);

  const safePlaced = JSON.stringify(placed ?? {});
  const safeElapsed = Math.max(0, Math.floor(Number(elapsedSec) || 0));
  const safeHints = Math.max(0, Math.floor(Number(hintsUsed) || 0));
  const safePar = Math.max(1, Math.floor(Number(parNodes) || 4));

  if (!existing) {
    db.prepare(
      `INSERT INTO daily_sessions
        (player_id, date_key, started_at, placed_json, hints_used, completed, elapsed_sec, par_nodes, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`
    ).run(playerId, dateKey, Date.now(), safePlaced, safeHints, safeElapsed, safePar, nowIso);
  } else if (!existing.completed) {
    db.prepare(
      `UPDATE daily_sessions
       SET placed_json = ?, hints_used = ?, elapsed_sec = ?, par_nodes = ?, updated_at = ?
       WHERE player_id = ? AND date_key = ?`
    ).run(safePlaced, safeHints, safeElapsed, safePar, nowIso, playerId, dateKey);
  }

  return getDailySession(db, playerId, dateKey);
}

/**
 * Records a Daily puzzle win in both `daily_sessions` and `daily_submissions`.
 * Keeps the player's first official submission in `daily_submissions` for fair community stats.
 */
export function submitDailyWin(
  db,
  playerId,
  dateKey,
  { placed, nodesUsed, parNodes, elapsedSec, bonusComplete, hintsUsed }
) {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const sanitizedPlaced = {};
  if (placed && typeof placed === 'object') {
    for (const [k, v] of Object.entries(placed)) {
      if (v === 'slash' || v === 'backslash' || v === 'splitter') {
        sanitizedPlaced[k] = v;
      }
    }
  }
  const placedCount = Object.keys(sanitizedPlaced).length;
  const safeNodes =
    placedCount > 0 ? placedCount : Math.max(1, Math.min(30, Math.floor(Number(nodesUsed) || 1)));
  const safePar = Math.max(1, Math.min(30, Math.floor(Number(parNodes) || 4)));
  const safeElapsed = Math.max(1, Math.min(86400, Math.floor(Number(elapsedSec) || 1)));
  const safeBonus = bonusComplete ? 1 : 0;
  const safeHints = Math.max(0, Math.min(30, Math.floor(Number(hintsUsed) || 0)));
  const safePlaced = JSON.stringify(sanitizedPlaced);

  const existing = db
    .prepare('SELECT completed FROM daily_sessions WHERE player_id = ? AND date_key = ?')
    .get(playerId, dateKey);

  if (!existing) {
    db.prepare(
      `INSERT INTO daily_sessions
        (player_id, date_key, started_at, placed_json, hints_used, completed, nodes_used, elapsed_sec, bonus_complete, par_nodes, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`
    ).run(
      playerId,
      dateKey,
      nowMs - safeElapsed * 1000,
      safePlaced,
      safeHints,
      safeNodes,
      safeElapsed,
      safeBonus,
      safePar,
      nowIso
    );
  } else if (!existing.completed) {
    db.prepare(
      `UPDATE daily_sessions
       SET placed_json = ?, hints_used = ?, completed = 1, nodes_used = ?, elapsed_sec = ?, bonus_complete = ?, par_nodes = ?, updated_at = ?
       WHERE player_id = ? AND date_key = ?`
    ).run(safePlaced, safeHints, safeNodes, safeElapsed, safeBonus, safePar, nowIso, playerId, dateKey);
  }

  ensureCommunityBaseline(db, dateKey, safePar);

  db.prepare(
    `INSERT OR IGNORE INTO daily_submissions
      (date_key, player_id, elapsed_sec, nodes_used, par_nodes, bonus_complete, hints_used, is_seed, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(dateKey, playerId, safeElapsed, safeNodes, safePar, safeBonus, safeHints, nowIso);

  return {
    session: getDailySession(db, playerId, dateKey),
    stats: getPlayerStats(db, playerId, dateKey),
    community: getCommunityComparison(db, dateKey, playerId, safePar),
  };
}

/**
 * Aggregates all solves for `dateKey` into histogram buckets and percentile rankings
 * so players can compare their solve time and efficiency against everyone else.
 */
export function getCommunityComparison(db, dateKey, playerId, parNodesHint = 5) {
  ensureCommunityBaseline(db, dateKey, parNodesHint);

  const rows = db
    .prepare(
      `SELECT player_id, elapsed_sec, nodes_used, par_nodes, bonus_complete, hints_used
       FROM daily_submissions
       WHERE date_key = ?`
    )
    .all(dateKey);

  const scoredRows = rows.map((r) => {
    const nodesUsed = Number(r.nodes_used);
    const parNodes = Number(r.par_nodes);
    const bonusComplete = Boolean(r.bonus_complete);
    const hintsUsed = Number(r.hints_used ?? 0);
    const { score, bolts } = computeScoreAndBolts({
      nodesUsed,
      parNodes,
      bonusComplete,
      hintsUsed,
    });
    return {
      ...r,
      elapsedSec: Number(r.elapsed_sec),
      nodesUsed,
      parNodes,
      bonusComplete,
      hintsUsed,
      score,
      bolts,
    };
  });

  const totalPlayers = scoredRows.length;
  const times = scoredRows.map((r) => r.elapsedSec).sort((a, b) => a - b);
  const avgTimeSec =
    totalPlayers > 0 ? Math.round(times.reduce((sum, t) => sum + t, 0) / totalPlayers) : 0;
  const medianTimeSec = totalPlayers > 0 ? times[Math.floor(totalPlayers / 2)] : 0;

  const avgNodes =
    totalPlayers > 0
      ? Number((scoredRows.reduce((sum, r) => sum + r.nodesUsed, 0) / totalPlayers).toFixed(1))
      : 0;
  const avgScore =
    totalPlayers > 0
      ? Math.round(scoredRows.reduce((sum, r) => sum + r.score, 0) / totalPlayers)
      : 0;

  const parSolvers = scoredRows.filter((r) => r.nodesUsed <= r.parNodes).length;
  const bonusSolvers = scoredRows.filter((r) => r.bonusComplete).length;
  const parRatePct = totalPlayers > 0 ? Math.round((parSolvers / totalPlayers) * 100) : 0;
  const bonusRatePct = totalPlayers > 0 ? Math.round((bonusSolvers / totalPlayers) * 100) : 0;

  const userRow = scoredRows.find((r) => r.player_id === playerId) || null;
  const userTime = userRow ? userRow.elapsedSec : null;
  const userNodes = userRow ? userRow.nodesUsed : null;
  const userPar = userRow ? userRow.parNodes : parNodesHint;

  // Percentile: percentage of players whose solve time was strictly slower than the user's.
  let userPercentile = null;
  let userScorePercentile = null;
  if (userRow && totalPlayers > 1) {
    const slowerCount = scoredRows.filter(
      (r) => r.player_id !== playerId && r.elapsedSec > userTime
    ).length;
    userPercentile = Math.round((slowerCount / (totalPlayers - 1)) * 100);

    const lowerScoreCount = scoredRows.filter(
      (r) => r.player_id !== playerId && r.score < userRow.score
    ).length;
    userScorePercentile = Math.round((lowerScoreCount / (totalPlayers - 1)) * 100);
  }

  const timeBuckets = TIME_BUCKETS.map((b) => {
    const count = scoredRows.filter((r) => r.elapsedSec >= b.min && r.elapsedSec <= b.max).length;
    const pct = totalPlayers > 0 ? Math.round((count / totalPlayers) * 100) : 0;
    const isUserBucket = userTime !== null && userTime >= b.min && userTime <= b.max;
    return {
      id: b.id,
      label: b.label,
      count,
      pct,
      isUserBucket,
    };
  });

  const pieceCategories = [
    {
      id: 'par',
      label: 'On Par (Optimal)',
      match: (r) => r.nodesUsed <= r.parNodes,
      isUser: userNodes !== null && userNodes <= userPar,
    },
    {
      id: 'plus1',
      label: 'Par + 1',
      match: (r) => r.nodesUsed === r.parNodes + 1,
      isUser: userNodes !== null && userNodes === userPar + 1,
    },
    {
      id: 'plus2',
      label: 'Par + 2+',
      match: (r) => r.nodesUsed >= r.parNodes + 2,
      isUser: userNodes !== null && userNodes >= userPar + 2,
    },
  ];

  const pieceBuckets = pieceCategories.map((cat) => {
    const count = scoredRows.filter(cat.match).length;
    const pct = totalPlayers > 0 ? Math.round((count / totalPlayers) * 100) : 0;
    return {
      id: cat.id,
      label: cat.label,
      count,
      pct,
      isUserBucket: cat.isUser,
    };
  });

  const tierCategories = [
    {
      id: 'b3',
      label: '⚡⚡⚡ Perfect (100 pts)',
      match: (r) => r.bolts === 3,
      isUser: userRow?.bolts === 3,
    },
    {
      id: 'b2',
      label: '⚡⚡ Strong (80–85 pts)',
      match: (r) => r.bolts === 2,
      isUser: userRow?.bolts === 2,
    },
    {
      id: 'b1',
      label: '⚡ Cleared (≤70 pts)',
      match: (r) => r.bolts === 1,
      isUser: userRow?.bolts === 1,
    },
  ];

  const tierBuckets = tierCategories.map((cat) => {
    const count = scoredRows.filter(cat.match).length;
    const pct = totalPlayers > 0 ? Math.round((count / totalPlayers) * 100) : 0;
    return {
      id: cat.id,
      label: cat.label,
      count,
      pct,
      isUserBucket: Boolean(cat.isUser),
    };
  });

  return {
    dateKey,
    totalPlayers,
    avgTimeSec,
    medianTimeSec,
    avgNodes,
    avgScore,
    parRatePct,
    bonusRatePct,
    userPercentile,
    userScorePercentile,
    userResult: userRow
      ? {
          elapsedSec: userRow.elapsedSec,
          nodesUsed: userRow.nodesUsed,
          parNodes: userRow.parNodes,
          bonusComplete: userRow.bonusComplete,
          hintsUsed: userRow.hintsUsed,
          score: userRow.score,
          bolts: userRow.bolts,
        }
      : null,
    timeBuckets,
    pieceBuckets,
    tierBuckets,
  };
}

/** Saves a custom puzzle and returns a short 6-char ID for friend sharing. */
export function saveCustomLevel(db, puzzlePayload) {
  const shortId = crypto.randomBytes(4).toString('base64url').slice(0, 6);
  const title = String(puzzlePayload?.label || 'Custom Matrix').slice(0, 32);
  const nowIso = new Date().toISOString();

  db.prepare(
    `INSERT INTO custom_levels (short_id, title, payload_json, plays, solves, created_at)
     VALUES (?, ?, ?, 0, 0, ?)`
  ).run(shortId, title, JSON.stringify(puzzlePayload), nowIso);

  return { shortId, title };
}

/** Retrieves a stored custom puzzle by its short ID and increments its play counter. */
export function getCustomLevel(db, shortId) {
  const row = db
    .prepare('SELECT short_id, title, payload_json, plays, solves FROM custom_levels WHERE short_id = ?')
    .get(shortId);

  if (!row) return null;

  db.prepare('UPDATE custom_levels SET plays = plays + 1 WHERE short_id = ?').run(shortId);

  const payload = JSON.parse(row.payload_json);
  return {
    ...payload,
    id: `db-${row.short_id}`,
    shortId: row.short_id,
    plays: Number(row.plays) + 1,
    solves: Number(row.solves),
    isCustom: true,
  };
}

/** Increments the solve counter for a stored custom puzzle. */
export function recordCustomLevelSolve(db, shortId) {
  const result = db
    .prepare('UPDATE custom_levels SET solves = solves + 1 WHERE short_id = ?')
    .run(shortId);
  return result.changes > 0;
}
