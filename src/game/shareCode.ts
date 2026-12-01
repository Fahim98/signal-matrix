import { Coord, Difficulty, Direction, FixedCell, PlacedNodes, Puzzle } from './types';

/**
 * Compact wire format for sharing custom levels via URL query parameters (`?level=...`)
 * without requiring a backend database.
 *
 * Grid encoding legend (row-major string of length size * size):
 * - '.' : empty
 * - 'T' : target receptor
 * - '#' : wall blocker
 * - 'H' : overload hazard mine
 * - 'B' : bonus relay crystal
 * - 'N' | 'E' | 'S' | 'W' : emitter pointing in that direction (exactly 1 per board)
 */
interface EncodedLevelV1 {
  v: 1;
  n: string; // level title
  s: number; // grid size (5..7)
  p: number; // parNodes
  m: number; // maxNodes
  x: number; // maxSplitters
  g: string; // flat row-major grid string
  sol?: PlacedNodes; // optional verified solution (from creator test-play)
}

const VALID_DIRS = new Set<Direction>(['N', 'E', 'S', 'W']);

/** Encodes a UTF-8 string into URL-safe Base64 (no '+', '/', or '=' padding). */
function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decodes a URL-safe Base64 string back into UTF-8 text. */
function fromBase64Url(encoded: string): string {
  const padded = encoded.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((encoded.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Serializes a custom Puzzle into a compact shareable token suitable for `?level=...` URLs.
 */
export function encodeCustomLevel(puzzle: Puzzle): string {
  let gridStr = '';
  for (let r = 0; r < puzzle.size; r++) {
    for (let c = 0; c < puzzle.size; c++) {
      const cell = puzzle.grid[r][c];
      switch (cell.type) {
        case 'emitter':
          gridStr += cell.dir ?? puzzle.emitter.dir;
          break;
        case 'target':
          gridStr += 'T';
          break;
        case 'wall':
          gridStr += '#';
          break;
        case 'hazard':
          gridStr += 'H';
          break;
        case 'bonus':
          gridStr += 'B';
          break;
        default:
          gridStr += '.';
          break;
      }
    }
  }

  const payload: EncodedLevelV1 = {
    v: 1,
    n: puzzle.label.slice(0, 32) || 'Custom Matrix',
    s: puzzle.size,
    p: puzzle.parNodes,
    m: puzzle.maxNodes,
    x: puzzle.maxSplitters,
    g: gridStr,
  };

  if (Object.keys(puzzle.solutionNodes).length > 0) {
    payload.sol = puzzle.solutionNodes;
  }

  return toBase64Url(JSON.stringify(payload));
}

/**
 * Decodes and validates a share token (or full URL containing `?level=...`) into a Puzzle.
 * Returns null if the token is malformed, corrupted, or violates board constraints.
 */
export function decodeCustomLevel(rawInput: string): Puzzle | null {
  try {
    let token = rawInput.trim();
    if (!token) return null;

    // Allow users to paste either a raw token OR a full share URL
    if (token.includes('level=')) {
      const match = token.match(/[?&]level=([^&#]+)/);
      if (!match) return null;
      token = decodeURIComponent(match[1]);
    }

    const parsed = JSON.parse(fromBase64Url(token)) as Partial<EncodedLevelV1>;
    if (parsed.v !== 1) return null;
    if (typeof parsed.s !== 'number' || parsed.s < 5 || parsed.s > 9) return null;
    if (typeof parsed.g !== 'string' || parsed.g.length !== parsed.s * parsed.s) return null;

    const size = parsed.s;
    const grid: FixedCell[][] = Array.from({ length: size }, () =>
      Array.from({ length: size }, () => ({ type: 'empty' }))
    );

    let emitter: { r: number; c: number; dir: Direction } | null = null;
    const targets: Coord[] = [];
    const bonuses: Coord[] = [];

    for (let i = 0; i < parsed.g.length; i++) {
      const r = Math.floor(i / size);
      const c = i % size;
      const ch = parsed.g[i];

      if (VALID_DIRS.has(ch as Direction)) {
        if (emitter) return null; // Only one emitter allowed
        const dir = ch as Direction;
        emitter = { r, c, dir };
        grid[r][c] = { type: 'emitter', dir };
      } else if (ch === 'T') {
        grid[r][c] = { type: 'target' };
        targets.push({ r, c });
      } else if (ch === '#') {
        grid[r][c] = { type: 'wall' };
      } else if (ch === 'H') {
        grid[r][c] = { type: 'hazard' };
      } else if (ch === 'B') {
        grid[r][c] = { type: 'bonus' };
        bonuses.push({ r, c });
      } else if (ch !== '.') {
        return null;
      }
    }

    if (!emitter || targets.length === 0) return null;

    const difficulty: Difficulty =
      size === 5 ? 'warmup' : size === 7 ? 'expert' : size >= 9 ? 'mega' : 'daily';
    const rawMaxNodes = Number(parsed.m);
    const maxNodes =
      parsed.m !== undefined && Number.isFinite(rawMaxNodes)
        ? Math.max(1, Math.min(20, Math.round(rawMaxNodes)))
        : 6;
    const rawPar = Number(parsed.p);
    const parNodes =
      parsed.p !== undefined && Number.isFinite(rawPar)
        ? Math.max(1, Math.min(maxNodes, Math.round(rawPar)))
        : maxNodes;
    const rawSplitters = Number(parsed.x);
    const maxSplitters =
      parsed.x !== undefined && Number.isFinite(rawSplitters)
        ? Math.max(0, Math.min(10, Math.round(rawSplitters)))
        : 2;
    const label = typeof parsed.n === 'string' && parsed.n.trim() ? parsed.n.trim().slice(0, 32) : 'Custom Matrix';

    // Validate optional solutionNodes strictly (must sit in bounds on an empty tile)
    const solutionNodes: PlacedNodes = {};
    if (parsed.sol && typeof parsed.sol === 'object') {
      for (const [k, tool] of Object.entries(parsed.sol)) {
        if (tool !== 'slash' && tool !== 'backslash' && tool !== 'splitter') continue;
        const match = k.match(/^(\d+),(\d+)$/);
        if (!match) continue;
        const sr = Number(match[1]);
        const sc = Number(match[2]);
        if (sr >= 0 && sr < size && sc >= 0 && sc < size && grid[sr][sc].type === 'empty') {
          solutionNodes[k] = tool;
        }
      }
    }

    return {
      id: `custom-${token.slice(0, 12)}`,
      label,
      difficulty,
      size,
      emitter,
      grid,
      targets,
      bonuses,
      parNodes,
      maxNodes,
      maxSplitters,
      solutionNodes,
      isCustom: true,
    };
  } catch {
    return null;
  }
}

/** Builds a shareable URL pointing to the current origin with `?level=<token>`. */
export function buildCustomShareUrl(puzzle: Puzzle): string {
  const token = encodeCustomLevel(puzzle);
  if (typeof window === 'undefined') return `?level=${token}`;
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('level', token);
  return url.toString();
}

/** Builds a clean short URL pointing to the backend-stored puzzle (`?c=<shortId>`). */
export function buildShortCustomShareUrl(shortId: string): string {
  if (typeof window === 'undefined') return `?c=${shortId}`;
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('c', shortId);
  return url.toString();
}
