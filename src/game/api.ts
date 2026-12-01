import {
  CommunityComparison,
  DailySessionState,
  DailyStats,
  PlacedNodes,
  Puzzle,
} from './types';

const PLAYER_ID_KEY = 'signal-matrix-player-id';

/**
 * Retrieves or creates an anonymous persistent Player ID stored in localStorage.
 * Players can also customize this ID in Daily Stats to sync across browsers/devices.
 */
export function getPlayerId(): string {
  try {
    const existing = localStorage.getItem(PLAYER_ID_KEY);
    if (existing && existing.trim()) return existing.trim();
    const generated =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? `p-${crypto.randomUUID().slice(0, 12)}`
        : `p-${Math.random().toString(36).slice(2, 12)}`;
    localStorage.setItem(PLAYER_ID_KEY, generated);
    return generated;
  } catch {
    return 'anonymous';
  }
}

export function setPlayerId(nextId: string): string {
  const cleaned = nextId.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  if (!cleaned) return getPlayerId();
  try {
    localStorage.setItem(PLAYER_ID_KEY, cleaned);
  } catch {
    // ignore storage errors
  }
  return cleaned;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T | null> {
  try {
    const res = await fetch(path, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        'X-Player-Id': getPlayerId(),
        ...(init?.headers || {}),
      },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export interface DailyBootstrapResponse {
  session: DailySessionState | null;
  stats: DailyStats;
  community: CommunityComparison;
}

export async function fetchDailyBootstrap(
  dateKey: string,
  parNodes: number
): Promise<DailyBootstrapResponse | null> {
  return requestJson<DailyBootstrapResponse>(
    `/api/daily/${encodeURIComponent(dateKey)}?par=${parNodes}`
  );
}

export async function apiStartDaily(
  dateKey: string,
  parNodes: number
): Promise<{ session: DailySessionState | null } | null> {
  return requestJson(`/api/daily/${encodeURIComponent(dateKey)}/start`, {
    method: 'POST',
    body: JSON.stringify({ parNodes }),
  });
}

export async function apiSaveDailyProgress(
  dateKey: string,
  payload: { placed: PlacedNodes; elapsedSec: number; hintsUsed: number; parNodes: number }
): Promise<{ session: DailySessionState | null } | null> {
  return requestJson(`/api/daily/${encodeURIComponent(dateKey)}/progress`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function apiSubmitDailyWin(
  dateKey: string,
  payload: {
    placed: PlacedNodes;
    nodesUsed: number;
    parNodes: number;
    elapsedSec: number;
    bonusComplete: boolean;
    hintsUsed: number;
  }
): Promise<{
  session: DailySessionState | null;
  stats: DailyStats;
  community: CommunityComparison;
} | null> {
  return requestJson(`/api/daily/${encodeURIComponent(dateKey)}/submit`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function apiSaveCustomLevel(
  puzzle: Puzzle
): Promise<{ shortId: string; title: string } | null> {
  return requestJson('/api/levels', {
    method: 'POST',
    body: JSON.stringify(puzzle),
  });
}

export async function apiLoadCustomLevel(shortId: string): Promise<Puzzle | null> {
  return requestJson<Puzzle>(`/api/levels/${encodeURIComponent(shortId)}`);
}

export async function apiRecordCustomSolve(shortId: string): Promise<void> {
  await requestJson(`/api/levels/${encodeURIComponent(shortId)}/solve`, {
    method: 'POST',
  });
}
