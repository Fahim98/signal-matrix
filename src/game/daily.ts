import { generatePuzzle } from './generator';
import { DailyStats, Difficulty, PlacedNodes, Puzzle, SimulationResult, coordKey } from './types';

/** Local epoch anchor (Jan 1, 2026) used to compute sequential Daily Matrix numbers (#1, #2, ...). */
const EPOCH_MS = new Date(2026, 0, 1).getTime();
const STATS_KEY = 'signal-matrix-stats-v1';
const DAILY_STATE_KEY = 'signal-matrix-daily-state-v2';

/** Removes all Signal Matrix saved progress, stats, and preferences from localStorage. */
export function clearSavedProgress(): void {
  try {
    localStorage.removeItem(STATS_KEY);
    localStorage.removeItem('signal-matrix-daily-state-v1');
    localStorage.removeItem(DAILY_STATE_KEY);
    localStorage.removeItem('signal-matrix-seen-help');
  } catch {
    // Ignore storage errors
  }
}

/** Formats a Date as `YYYY-MM-DD` in the player's local timezone. */
export function getLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Converts a `YYYY-MM-DD` key into a 1-based puzzle index relative to EPOCH_MS. */
export function getPuzzleNumber(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  const current = new Date(y, m - 1, d).getTime();
  return Math.max(1, Math.floor((current - EPOCH_MS) / (1000 * 60 * 60 * 24)) + 1);
}

/** Returns today's deterministic 6×6 Daily Matrix puzzle. */
export function getDailyPuzzle(date: Date = new Date()): Puzzle {
  const dateKey = getLocalDateKey(date);
  const puzzleNumber = getPuzzleNumber(dateKey);
  return generatePuzzle(`daily-${dateKey}`, 'daily', {
    label: `Daily Matrix #${puzzleNumber}`,
    dateKey,
    puzzleNumber,
  });
}

/** Returns a deterministic Practice Matrix puzzle for the requested difficulty and board index. */
export function getPracticePuzzle(difficulty: Difficulty, index: number): Puzzle {
  const title =
    difficulty === 'warmup'
      ? 'Easy'
      : difficulty === 'expert'
        ? 'Hard'
        : difficulty === 'mega'
          ? 'Mega Circuit'
          : 'Medium';
  return generatePuzzle(`practice-${difficulty}-${index}`, difficulty, {
    label: `${title} #${index}`,
  });
}

export function defaultStats(): DailyStats {
  return {
    played: 0,
    won: 0,
    currentStreak: 0,
    maxStreak: 0,
    optimalCount: 0,
    lastSolvedDate: null,
    history: {},
  };
}

/** Loads persisted daily stats from localStorage, expiring currentStreak if yesterday was missed. */
export function loadStats(referenceDateKey: string = getLocalDateKey()): DailyStats {
  try {
    const raw = localStorage.getItem(STATS_KEY);
    if (!raw) return defaultStats();
    const merged: DailyStats = { ...defaultStats(), ...JSON.parse(raw) };
    if (merged.lastSolvedDate) {
      const [y, m, d] = referenceDateKey.split('-').map(Number);
      const prevKey = getLocalDateKey(new Date(y, m - 1, d - 1));
      if (merged.lastSolvedDate !== referenceDateKey && merged.lastSolvedDate !== prevKey) {
        merged.currentStreak = 0;
      }
    }
    return merged;
  } catch {
    return defaultStats();
  }
}

/** Saves daily stats to localStorage. */
export function saveStats(stats: DailyStats): void {
  try {
    localStorage.setItem(STATS_KEY, JSON.stringify(stats));
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export interface SavedDailyBoard {
  dateKey: string;
  placed: PlacedNodes;
  elapsedSec: number;
  hintsUsed: number;
  completed: boolean;
  started?: boolean;
}

/** Loads today's in-progress or completed Daily Matrix placements (returns null if stale date). */
export function loadDailyBoard(dateKey: string): SavedDailyBoard | null {
  try {
    const raw = localStorage.getItem(DAILY_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedDailyBoard;
    if (parsed.dateKey !== dateKey) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Persists today's Daily Matrix placements so refreshing the browser keeps progress. */
export function saveDailyBoard(state: SavedDailyBoard): void {
  try {
    localStorage.setItem(DAILY_STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

/**
 * Records a Daily Matrix victory, updating consecutive-day streaks and 3-bolt optimal counts.
 * Idempotent for re-solves on the same day while keeping the player's lowest node score.
 */
export function recordDailyWin(
  stats: DailyStats,
  dateKey: string,
  result: {
    nodesUsed: number;
    parNodes: number;
    elapsedSec: number;
    bonusComplete: boolean;
    hintsUsed: number;
  }
): DailyStats {
  const prevEntry = stats.history[dateKey];
  const isFirstWinToday = !prevEntry;

  let currentStreak = stats.currentStreak;
  if (isFirstWinToday) {
    if (stats.lastSolvedDate) {
      const [y, m, d] = dateKey.split('-').map(Number);
      const prevDay = new Date(y, m - 1, d - 1);
      const prevKey = getLocalDateKey(prevDay);
      currentStreak = stats.lastSolvedDate === prevKey ? stats.currentStreak + 1 : 1;
    } else {
      currentStreak = 1;
    }
  }

  const isOptimal = result.nodesUsed <= result.parNodes && result.bonusComplete && result.hintsUsed === 0;
  const wasOptimal =
    prevEntry &&
    prevEntry.nodesUsed <= prevEntry.parNodes &&
    prevEntry.bonusComplete &&
    prevEntry.hintsUsed === 0;

  const updated: DailyStats = {
    played: isFirstWinToday ? stats.played + 1 : stats.played,
    won: isFirstWinToday ? stats.won + 1 : stats.won,
    currentStreak,
    maxStreak: Math.max(stats.maxStreak, currentStreak),
    optimalCount: !wasOptimal && isOptimal ? stats.optimalCount + 1 : stats.optimalCount,
    lastSolvedDate: dateKey,
    history: {
      ...stats.history,
      [dateKey]:
        prevEntry && prevEntry.nodesUsed <= result.nodesUsed
          ? prevEntry
          : result,
    },
  };

  saveStats(updated);
  return updated;
}

/** Formats elapsed seconds as `MM:SS`. */
export function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Generates a spoiler-safe emoji result card for sharing on chat/social media.
 */
export function buildShareText(
  puzzle: Puzzle,
  placed: PlacedNodes,
  sim: SimulationResult,
  elapsedSec: number,
  hintsUsed: number
): string {
  const nodesUsed = Object.keys(placed).length;
  const isPar = nodesUsed <= puzzle.parNodes;
  const stars = sim.bonusComplete && isPar && hintsUsed === 0 ? '⚡⚡⚡' : sim.bonusComplete ? '⚡⚡' : '⚡';

  const rows: string[] = [];
  for (let r = 0; r < puzzle.size; r++) {
    let line = '';
    for (let c = 0; c < puzzle.size; c++) {
      const k = coordKey(r, c);
      const fixed = puzzle.grid[r][c];
      const tool = placed[k];
      if (fixed.type === 'emitter') line += '🟦';
      else if (fixed.type === 'target') line += sim.litTargets.has(k) ? '🟩' : '⬜';
      else if (fixed.type === 'bonus') line += sim.litBonuses.has(k) ? '🟨' : '▫️';
      else if (fixed.type === 'hazard') line += '🟥';
      else if (fixed.type === 'wall') line += '⬛';
      else if (tool === 'splitter') line += '💠';
      else if (tool) line += '🔷';
      else if (sim.beamCells.has(k)) line += '🔹';
      else line += '▫️';
    }
    rows.push(line);
  }

  const title = puzzle.puzzleNumber
    ? `SIGNAL MATRIX #${puzzle.puzzleNumber}`
    : `SIGNAL MATRIX — ${puzzle.label}`;
  const hintTag = hintsUsed > 0 ? ` • ${hintsUsed} hint${hintsUsed > 1 ? 's' : ''}` : '';
  return [
    `${title} ${stars}`,
    `Nodes: ${nodesUsed}/${puzzle.parNodes} par • ${formatDuration(elapsedSec)}${hintTag}`,
    '',
    ...rows,
  ].join('\n');
}
