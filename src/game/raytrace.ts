import { coordKey } from './types.ts';
import type {
  BeamSegment,
  Coord,
  Direction,
  PlacedNodes,
  Puzzle,
  SimulationResult,
  ToolType,
} from './types.ts';

/**
 * Grid step vectors for each cardinal direction.
 * Row increases downward (S), column increases rightward (E).
 */
export const DIR_DELTA: Record<Direction, Coord> = {
  N: { r: -1, c: 0 },
  E: { r: 0, c: 1 },
  S: { r: 1, c: 0 },
  W: { r: 0, c: -1 },
};

/**
 * Reflects an incoming beam off a `/` (forward-slash) mirror.
 * Imagine a line from bottom-left to top-right:
 * - Moving North (up) hits the underside and bounces East (right).
 * - Moving East (right) hits the left face and bounces North (up).
 * - Moving South (down) bounces West (left); West bounces South.
 */
export function reflectSlash(dir: Direction): Direction {
  switch (dir) {
    case 'N':
      return 'E';
    case 'E':
      return 'N';
    case 'S':
      return 'W';
    case 'W':
      return 'S';
  }
}

/**
 * Reflects an incoming beam off a `\` (backslash) mirror.
 * Imagine a line from top-left to bottom-right:
 * - Moving North <-> West, and South <-> East.
 */
export function reflectBackslash(dir: Direction): Direction {
  switch (dir) {
    case 'N':
      return 'W';
    case 'W':
      return 'N';
    case 'S':
      return 'E';
    case 'E':
      return 'S';
  }
}

/**
 * Splits a beam symmetrically into both perpendicular directions (`❖` Prism Splitter).
 * Vertical rays (N/S) split horizontally (E + W), and horizontal rays (E/W) split vertically (N + S).
 */
export function splitPerpendicular(dir: Direction): [Direction, Direction] {
  if (dir === 'N' || dir === 'S') {
    return ['E', 'W'];
  }
  return ['N', 'S'];
}

/** Applies a player-placed optical tool to an incoming beam direction and returns all outgoing directions. */
export function applyTool(tool: ToolType, incoming: Direction): Direction[] {
  switch (tool) {
    case 'slash':
      return [reflectSlash(incoming)];
    case 'backslash':
      return [reflectBackslash(incoming)];
    case 'splitter':
      return splitPerpendicular(incoming);
  }
}

/** Internal BFS ray job representing a beam starting at `(r, c)` traveling in `dir`. */
interface RayJob {
  r: number;
  c: number;
  dir: Direction;
}

/**
 * Simulates the entire laser circuit on `puzzle` with the player's `placed` nodes.
 *
 * Uses a breadth-first queue of rays because Prism Splitters fork a single ray into two.
 * Loop safety: tracks every visited `(row, col, dir)` state so closed optical loops
 * terminate immediately after completing one visual pass rather than hanging.
 */
export function simulateCircuit(puzzle: Puzzle, placed: PlacedNodes): SimulationResult {
  const { size, grid, emitter } = puzzle;
  const segments: BeamSegment[] = [];
  const litTargets = new Set<string>();
  const litBonuses = new Set<string>();
  const hitHazards = new Set<string>();
  const beamCells = new Set<string>();
  const visitedStates = new Set<string>();
  const queuedRays = new Set<string>();

  // Start the simulation with the single ray emerging from the board's emitter.
  const queue: RayJob[] = [{ r: emitter.r, c: emitter.c, dir: emitter.dir }];
  queuedRays.add(`${emitter.r},${emitter.c},${emitter.dir}`);
  beamCells.add(coordKey(emitter.r, emitter.c));

  // Defensive iteration cap in case of pathological configurations.
  const maxSteps = size * size * 8;
  let safetyCounter = 0;

  while (queue.length > 0 && safetyCounter < maxSteps) {
    safetyCounter++;
    const ray = queue.shift()!;
    const delta = DIR_DELTA[ray.dir];
    const start: Coord = { r: ray.r, c: ray.c };

    let cr = ray.r;
    let cc = ray.c;

    // March cell-by-cell in `ray.dir` until the beam hits an obstacle, tool, target, or edge.
    while (true) {
      const nr = cr + delta.r;
      const nc = cc + delta.c;

      // 1. Out of bounds: record a segment terminating at the outer border of the last valid cell.
      if (nr < 0 || nr >= size || nc < 0 || nc >= size) {
        if (cr !== start.r || cc !== start.c) {
          segments.push({
            from: start,
            to: { r: cr, c: cc },
            dir: ray.dir,
            terminatedAtEdge: true,
            hitHazard: false,
            hitTarget: false,
          });
        } else {
          // Edge case: emitter sits on the edge and points directly off the grid.
          segments.push({
            from: start,
            to: start,
            dir: ray.dir,
            terminatedAtEdge: true,
            hitHazard: false,
            hitTarget: false,
          });
        }
        break;
      }

      // 2. Optical loop guard: if a ray already entered (nr, nc) traveling in `ray.dir`, stop here.
      const stateKey = `${nr},${nc},${ray.dir}`;
      if (visitedStates.has(stateKey)) {
        segments.push({
          from: start,
          to: { r: nr, c: nc },
          dir: ray.dir,
          terminatedAtEdge: false,
          hitHazard: false,
          hitTarget: false,
        });
        break;
      }
      visitedStates.add(stateKey);

      const cellKey = coordKey(nr, nc);
      beamCells.add(cellKey);

      const fixed = grid[nr][nc];
      const tool = placed[cellKey];

      // 3. Solid blockers (walls or the emitter housing itself) stop the ray cleanly.
      if (fixed.type === 'wall' || fixed.type === 'emitter') {
        segments.push({
          from: start,
          to: { r: nr, c: nc },
          dir: ray.dir,
          terminatedAtEdge: false,
          hitHazard: false,
          hitTarget: false,
        });
        break;
      }

      // 4. Overload Mine (hazard): trips the circuit breaker and stops this ray.
      if (fixed.type === 'hazard') {
        hitHazards.add(cellKey);
        segments.push({
          from: start,
          to: { r: nr, c: nc },
          dir: ray.dir,
          terminatedAtEdge: false,
          hitHazard: true,
          hitTarget: false,
        });
        break;
      }

      // 5. Target Receptor: absorbs the ray and lights up!
      if (fixed.type === 'target') {
        litTargets.add(cellKey);
        segments.push({
          from: start,
          to: { r: nr, c: nc },
          dir: ray.dir,
          terminatedAtEdge: false,
          hitHazard: false,
          hitTarget: true,
        });
        break;
      }

      // 6. Bonus Crystal: transparent pass-through relay (lights up and lets the beam continue).
      if (fixed.type === 'bonus') {
        litBonuses.add(cellKey);
      }

      // 7. Player-placed optical node: end current straight segment and enqueue redirected ray(s).
      if (tool) {
        segments.push({
          from: start,
          to: { r: nr, c: nc },
          dir: ray.dir,
          terminatedAtEdge: false,
          hitHazard: false,
          hitTarget: false,
        });
        const nextDirs = applyTool(tool, ray.dir);
        for (const nextDir of nextDirs) {
          const rayKey = `${nr},${nc},${nextDir}`;
          if (!queuedRays.has(rayKey)) {
            queuedRays.add(rayKey);
            queue.push({ r: nr, c: nc, dir: nextDir });
          }
        }
        break;
      }

      // Empty cell (or pass-through bonus): continue marching forward.
      cr = nr;
      cc = nc;
    }
  }

  const shortCircuit = hitHazards.size > 0;
  const solved = !shortCircuit && litTargets.size === puzzle.targets.length && puzzle.targets.length > 0;
  const bonusComplete =
    solved && (puzzle.bonuses.length === 0 || litBonuses.size === puzzle.bonuses.length);

  return {
    segments,
    litTargets,
    litBonuses,
    hitHazards,
    beamCells,
    shortCircuit,
    solved,
    bonusComplete,
  };
}
