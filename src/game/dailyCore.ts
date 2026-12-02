import { generatePuzzle } from './generator.ts';
import { simulateCircuit } from './raytrace.ts';
import { coordKey } from './types.ts';
import type { PlacedNodes, Puzzle, SimulationResult, ToolType } from './types.ts';

/** Canonical UTC epoch anchor (2026-01-01T00:00:00Z) for sequential Daily Matrix numbers. */
export const DAILY_EPOCH_MS = Date.UTC(2026, 0, 1);
export const DAILY_EPOCH_DATE_KEY = '2026-01-01';
export const MS_PER_DAY = 86_400_000;
export const HINT_COOLDOWN_SEC = 20;
export const HINT_COOLDOWN_MS = HINT_COOLDOWN_SEC * 1000;
/** Minimum plausible wall-clock solve duration after clicking Start on a Daily puzzle. */
export const MIN_PLAUSIBLE_SOLVE_MS = 3000;

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const COORD_KEY_RE = /^(\d+),(\d+)$/;

/** Returns true only when `dateKey` is a valid calendar date formatted as `YYYY-MM-DD`. */
export function isValidDateKey(dateKey: string): boolean {
  if (typeof dateKey !== 'string') return false;
  const match = DATE_KEY_RE.exec(dateKey);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const utc = new Date(Date.UTC(y, m - 1, d));
  return utc.getUTCFullYear() === y && utc.getUTCMonth() === m - 1 && utc.getUTCDate() === d;
}

/**
 * Formats an instant as the single canonical UTC `YYYY-MM-DD` Daily date key.
 * Guarantees every player worldwide receives the identical Daily board for a given day.
 */
export function getCanonicalDateKey(date: Date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Returns the previous canonical UTC `YYYY-MM-DD` key for streak verification. */
export function getPreviousDateKey(dateKey: string): string {
  if (!isValidDateKey(dateKey)) {
    throw new Error(`Invalid Daily date key: ${dateKey}`);
  }
  const [y, m, d] = dateKey.split('-').map(Number);
  return getCanonicalDateKey(new Date(Date.UTC(y, m - 1, d - 1)));
}

/**
 * Converts a canonical `YYYY-MM-DD` key into a 1-based Daily puzzle index using UTC midnights.
 * Because UTC has no daylight-saving shifts, every day advances by an exact 86,400,000 ms step.
 */
export function getPuzzleNumber(dateKey: string): number {
  if (!isValidDateKey(dateKey)) {
    throw new Error(`Invalid Daily date key: ${dateKey}`);
  }
  const [y, m, d] = dateKey.split('-').map(Number);
  const currentUtcMs = Date.UTC(y, m - 1, d);
  const dayOffset = Math.round((currentUtcMs - DAILY_EPOCH_MS) / MS_PER_DAY);
  return Math.max(1, dayOffset + 1);
}

export type DailyDateAccess = 'read' | 'mutate';

export type DailyDateKeyValidation =
  | { ok: true; dateKey: string; todayKey: string }
  | { ok: false; error: string };

/**
 * Enforces canonical UTC date bounds for Daily endpoints:
 * - Future date keys (`dateKey > todayKey`) and pre-epoch dates (`dateKey < 2026-01-01`) are always rejected.
 * - Active play/session mutations (`start`, `progress`, `hint`, `submit`) require today's active UTC date;
 *   past-date submissions are rejected to prevent streak backfilling and post-hoc community distortion.
 * - Read-only historical lookups (`GET /api/daily/:dateKey`, `GET .../community`) remain allowed for `2026-01-01 <= dateKey <= todayKey`.
 */
export function validateDailyDateKey(
  dateKey: string,
  nowMs: number = Date.now(),
  access: DailyDateAccess = 'read'
): DailyDateKeyValidation {
  if (!isValidDateKey(dateKey)) {
    return { ok: false, error: `Invalid Daily date key: ${dateKey}` };
  }
  if (dateKey < DAILY_EPOCH_DATE_KEY) {
    return {
      ok: false,
      error: `Daily puzzles are only available from ${DAILY_EPOCH_DATE_KEY} onward.`,
    };
  }
  const todayKey = getCanonicalDateKey(new Date(nowMs));
  if (dateKey > todayKey) {
    return {
      ok: false,
      error: `Daily puzzle for future date ${dateKey} is not available yet (current UTC date is ${todayKey}).`,
    };
  }
  if (access === 'mutate' && dateKey < todayKey) {
    return {
      ok: false,
      error: `Daily puzzle for past date ${dateKey} is closed for play or submissions (current UTC date is ${todayKey}).`,
    };
  }
  return { ok: true, dateKey, todayKey };
}

/** Computes authoritative live Daily elapsed seconds from session start timestamp. */
export function computeLiveDailyElapsedSec(startedAt: number, nowMs: number = Date.now()): number {
  return Math.max(0, Math.min(86400, Math.floor((nowMs - startedAt) / 1000)));
}

/** Computes remaining hint cooldown seconds from either last hint timestamp or session start. */
export function computeLiveHintCooldownSec(
  startedAt: number,
  lastHintAt: number | null | undefined,
  nowMs: number = Date.now()
): number {
  const anchor = lastHintAt && lastHintAt > startedAt ? lastHintAt : startedAt;
  return Math.max(0, Math.ceil((anchor + HINT_COOLDOWN_MS - nowMs) / 1000));
}

/** Returns milliseconds until the next canonical UTC midnight rollover (+50ms safety margin). */
export function getMsUntilNextUtcMidnight(nowMs: number = Date.now()): number {
  const d = new Date(nowMs);
  const nextMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return Math.max(50, nextMidnight - nowMs + 50);
}

/** Deterministically generates the canonical 6×6 Daily Matrix puzzle for an explicit UTC date key. */
export function getDailyPuzzleForDateKey(dateKey: string): Puzzle {
  if (!isValidDateKey(dateKey)) {
    throw new Error(`Invalid Daily date key: ${dateKey}`);
  }
  const puzzleNumber = getPuzzleNumber(dateKey);
  return generatePuzzle(`daily-${dateKey}`, 'daily', {
    label: `Daily Matrix #${puzzleNumber}`,
    dateKey,
    puzzleNumber,
  });
}

/** Returns the canonical UTC Daily Matrix puzzle for the given instant (`new Date()` by default). */
export function getDailyPuzzle(date: Date = new Date()): Puzzle {
  return getDailyPuzzleForDateKey(getCanonicalDateKey(date));
}

export interface ScoreBreakdown {
  score: number;
  bolts: 1 | 2 | 3;
  boltEmoji: string;
  onPar: boolean;
  hintPenalty: number;
}

/**
 * Pure Star/Bolt Tier scoring (100 max):
 * - 60 pts base solve + 20 pts On Par + 20 pts Bonus Star - 15 pts per hint (floor 10).
 * - Bolt cap: 0 hints allows up to 3 bolts, 1 hint caps at 2, 2+ hints cap at 1.
 */
export function calculatePuzzleScore({
  nodesUsed,
  parNodes,
  bonusComplete,
  hintsUsed,
}: {
  nodesUsed: number;
  parNodes: number;
  bonusComplete: boolean;
  hintsUsed: number;
}): ScoreBreakdown {
  const onPar = nodesUsed <= parNodes;
  const safeHints = Math.max(0, Math.floor(hintsUsed || 0));
  const hintPenalty = safeHints * 15;
  const rawScore = 60 + (onPar ? 20 : 0) + (bonusComplete ? 20 : 0) - hintPenalty;
  const score = Math.max(10, Math.min(100, rawScore));

  let rawBolts: 1 | 2 | 3 = 1;
  if (onPar && bonusComplete) rawBolts = 3;
  else if (onPar || bonusComplete) rawBolts = 2;

  const maxBoltsByHints: 1 | 2 | 3 = safeHints >= 2 ? 1 : safeHints === 1 ? 2 : 3;
  const bolts = Math.min(rawBolts, maxBoltsByHints) as 1 | 2 | 3;
  return {
    score,
    bolts,
    boltEmoji: '⚡'.repeat(bolts),
    onPar,
    hintPenalty,
  };
}

export type PlacementSanitizeResult =
  | {
      ok: true;
      placed: PlacedNodes;
      nodesUsed: number;
      splittersUsed: number;
    }
  | {
      ok: false;
      error: string;
    };

export type DailyPlacementValidation =
  | {
      ok: true;
      placed: PlacedNodes;
      nodesUsed: number;
      parNodes: number;
      bonusComplete: boolean;
      sim: SimulationResult;
    }
  | {
      ok: false;
      error: string;
    };

function isToolType(value: unknown): value is ToolType {
  return value === 'slash' || value === 'backslash' || value === 'splitter';
}

/**
 * Validates and normalizes a `placed` map against board bounds, fixed cells,
 * node capacity, and splitter limits (shared by in-progress saves and win submissions).
 */
export function parseAndSanitizePlacements(
  puzzle: Puzzle,
  rawPlaced: unknown
): PlacementSanitizeResult {
  if (!rawPlaced || typeof rawPlaced !== 'object' || Array.isArray(rawPlaced)) {
    return { ok: false, error: 'Submitted placements must be an object map.' };
  }

  const sanitized: PlacedNodes = {};
  let splitterCount = 0;

  for (const [key, value] of Object.entries(rawPlaced)) {
    const match = COORD_KEY_RE.exec(key);
    if (!match) {
      return { ok: false, error: `Invalid coordinate key "${key}".` };
    }
    const r = Number(match[1]);
    const c = Number(match[2]);
    if (coordKey(r, c) !== key) {
      return { ok: false, error: `Non-canonical coordinate key "${key}".` };
    }
    if (r < 0 || r >= puzzle.size || c < 0 || c >= puzzle.size) {
      return { ok: false, error: `Placement "${key}" is outside the ${puzzle.size}×${puzzle.size} board.` };
    }
    if (puzzle.grid[r][c].type !== 'empty') {
      return { ok: false, error: `Cannot place a node on fixed cell "${key}".` };
    }
    if (!isToolType(value)) {
      return { ok: false, error: `Invalid tool type at "${key}".` };
    }
    if (value === 'splitter') {
      splitterCount++;
    }
    sanitized[key] = value;
  }

  const nodesUsed = Object.keys(sanitized).length;
  if (nodesUsed > puzzle.maxNodes) {
    return {
      ok: false,
      error: `Placement count (${nodesUsed}) exceeds puzzle limit (${puzzle.maxNodes}).`,
    };
  }
  if (splitterCount > puzzle.maxSplitters) {
    return {
      ok: false,
      error: `Splitter count (${splitterCount}) exceeds puzzle limit (${puzzle.maxSplitters}).`,
    };
  }

  return {
    ok: true,
    placed: sanitized,
    nodesUsed,
    splittersUsed: splitterCount,
  };
}

/**
 * Validates a winning Daily `placed` map against structural constraints
 * and live laser simulation rules.
 */
export function validateDailyPlacements(
  puzzle: Puzzle,
  rawPlaced: unknown
): DailyPlacementValidation {
  const parsed = parseAndSanitizePlacements(puzzle, rawPlaced);
  if (!parsed.ok) {
    return parsed;
  }
  if (parsed.nodesUsed === 0) {
    return { ok: false, error: 'At least one placed optical node is required.' };
  }

  const sim = simulateCircuit(puzzle, parsed.placed);
  if (sim.shortCircuit) {
    return { ok: false, error: 'Submitted circuit hits an overload hazard.' };
  }
  if (!sim.solved) {
    return { ok: false, error: 'Submitted circuit does not energize all targets.' };
  }

  return {
    ok: true,
    placed: parsed.placed,
    nodesUsed: parsed.nodesUsed,
    parNodes: puzzle.parNodes,
    bonusComplete: sim.bonusComplete,
    sim,
  };
}
