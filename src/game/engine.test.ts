import { describe, expect, it } from 'vitest';
import { calculatePuzzleScore, getDailyPuzzle, getPracticePuzzle } from './daily';
import { pickSafeNextHint } from './hints';
import { simulateCircuit } from './raytrace';
import { decodeCustomLevel, encodeCustomLevel } from './shareCode';
import { FixedCell, PlacedNodes, Puzzle } from './types';

function makeBlankPuzzle(size = 5): Puzzle {
  const grid: FixedCell[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => ({ type: 'empty' }))
  );
  return {
    id: 'test',
    label: 'Test',
    difficulty: 'warmup',
    size,
    emitter: { r: 0, c: 0, dir: 'E' },
    grid,
    targets: [],
    bonuses: [],
    parNodes: 2,
    maxNodes: 3,
    maxSplitters: 1,
    solutionNodes: {},
  };
}

describe('simulateCircuit', () => {
  it('reflects off slash and backslash mirrors and hits target', () => {
    const p = makeBlankPuzzle(5);
    p.grid[0][0] = { type: 'emitter', dir: 'E' };
    p.grid[4][3] = { type: 'target' };
    p.targets = [{ r: 4, c: 3 }];

    // (0,0) E -> (0,3) '\' -> goes S -> hits (4,3) target
    const sim = simulateCircuit(p, { '0,3': 'backslash' });
    expect(sim.solved).toBe(true);
    expect(sim.shortCircuit).toBe(false);
    expect(sim.litTargets.has('4,3')).toBe(true);
  });

  it('splits perpendicular beams and hits multiple targets', () => {
    const p = makeBlankPuzzle(5);
    p.emitter = { r: 2, c: 0, dir: 'E' };
    p.grid[2][0] = { type: 'emitter', dir: 'E' };
    p.grid[0][2] = { type: 'target' };
    p.grid[4][2] = { type: 'target' };
    p.targets = [
      { r: 0, c: 2 },
      { r: 4, c: 2 },
    ];

    const sim = simulateCircuit(p, { '2,2': 'splitter' });
    expect(sim.solved).toBe(true);
    expect(sim.litTargets.size).toBe(2);
  });

  it('short-circuits when any beam hits a hazard', () => {
    const p = makeBlankPuzzle(5);
    p.emitter = { r: 2, c: 0, dir: 'E' };
    p.grid[2][0] = { type: 'emitter', dir: 'E' };
    p.grid[0][2] = { type: 'target' };
    p.grid[4][2] = { type: 'hazard' };
    p.targets = [{ r: 0, c: 2 }];

    const sim = simulateCircuit(p, { '2,2': 'splitter' });
    expect(sim.shortCircuit).toBe(true);
    expect(sim.solved).toBe(false);
  });

  it('handles closed optical loops safely without infinite recursion', () => {
    const p = makeBlankPuzzle(5);
    p.emitter = { r: 2, c: 0, dir: 'E' };
    p.grid[2][0] = { type: 'emitter', dir: 'E' };
    p.grid[4][4] = { type: 'target' };
    p.targets = [{ r: 4, c: 4 }];

    const loopNodes: PlacedNodes = {
      '2,2': 'splitter', // E -> N & S
      '1,2': 'slash', // N -> E
      '1,4': 'backslash', // E -> S
      '3,4': 'slash', // S -> W
      '3,2': 'backslash', // W -> N -> back into splitter!
    };
    const sim = simulateCircuit(p, loopNodes);
    expect(sim.solved).toBe(false);
    expect(sim.segments.length).toBeGreaterThan(4);
  });
});

describe('puzzle generator', () => {
  it('generates 45 consecutive daily puzzles that are solvable, non-trivial, and have no 0-node freebies', () => {
    const base = new Date(2026, 11, 1);
    for (let i = 0; i < 45; i++) {
      const d = new Date(base);
      d.setDate(base.getDate() + i);
      const puzzle = getDailyPuzzle(d);

      expect(puzzle.id.endsWith('-fallback')).toBe(false);
      expect(puzzle.targets.length).toBeGreaterThanOrEqual(2);

      const emptySim = simulateCircuit(puzzle, {});
      expect(emptySim.litTargets.size).toBe(0);

      const solSim = simulateCircuit(puzzle, puzzle.solutionNodes);
      expect(solSim.solved).toBe(true);
      expect(solSim.bonusComplete).toBe(true);
      expect(solSim.shortCircuit).toBe(false);
    }
  });

  it('generates valid warmup, expert, and 9x9 mega puzzles', () => {
    for (let i = 1; i <= 10; i++) {
      for (const diff of ['warmup', 'expert', 'mega'] as const) {
        const p = getPracticePuzzle(diff, i);
        expect(p.id.endsWith('-fallback')).toBe(false);
        const solSim = simulateCircuit(p, p.solutionNodes);
        expect(solSim.solved).toBe(true);
        expect(solSim.bonusComplete).toBe(true);
      }
    }
  });
});

describe('custom level sharing codec', () => {
  it('round-trips a custom puzzle cleanly through encode/decode', () => {
    const base = getPracticePuzzle('daily', 3);
    base.label = 'Friend Trap';
    const token = encodeCustomLevel(base);
    const decoded = decodeCustomLevel(`https://example.com/?level=${token}`);

    expect(decoded).not.toBeNull();
    expect(decoded!.label).toBe('Friend Trap');
    expect(decoded!.size).toBe(base.size);
    expect(decoded!.emitter).toEqual(base.emitter);
    expect(decoded!.targets).toHaveLength(base.targets.length);
    expect(decoded!.targets).toEqual(expect.arrayContaining(base.targets));
    expect(decoded!.isCustom).toBe(true);
    expect(simulateCircuit(decoded!, decoded!.solutionNodes).solved).toBe(true);
  });

  it('rejects malformed or invalid level tokens safely', () => {
    expect(decodeCustomLevel('')).toBeNull();
    expect(decodeCustomLevel('not-valid-base64!!!')).toBeNull();
    expect(decodeCustomLevel('?level=e30')).toBeNull();
  });

  it('sanitizes missing splitter count and out-of-bounds hint solutions', () => {
    const token = btoa(
      JSON.stringify({
        v: 1,
        n: 'Sanitized',
        s: 5,
        p: 2,
        m: 3,
        g: 'S....' + '.....'.repeat(3) + '....T',
        sol: { '99,99': 'slash', '0,0': 'slash', '4,4': 'splitter', '2,2': 'slash' },
      })
    )
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const decoded = decodeCustomLevel(token);
    expect(decoded).not.toBeNull();
    expect(decoded!.maxSplitters).toBe(2);
    expect(decoded!.solutionNodes).toEqual({ '2,2': 'slash' });
  });
});

describe('safe hint selector', () => {
  it('skips upstream nodes that throw the beam directly into an overload mine', () => {
    const p = makeBlankPuzzle(5);
    p.emitter = { r: 0, c: 1, dir: 'S' };
    p.grid[0][1] = { type: 'emitter', dir: 'S' };
    p.grid[2][4] = { type: 'hazard' };
    p.grid[0][3] = { type: 'target' };
    p.targets = [{ r: 0, c: 3 }];
    p.parNodes = 2;
    p.maxNodes = 3;
    // Insertion order intentionally puts the dangerous upstream mirror first
    p.solutionNodes = {
      '2,1': 'backslash',
      '2,3': 'slash',
    };

    const h1 = pickSafeNextHint(p, {});
    expect(h1).not.toBeNull();
    expect(h1!.key).toBe('2,3');
    expect(simulateCircuit(p, h1!.nextPlaced).shortCircuit).toBe(false);

    const h2 = pickSafeNextHint(p, h1!.nextPlaced);
    expect(h2).not.toBeNull();
    expect(h2!.key).toBe('2,1');
    const finalSim = simulateCircuit(p, h2!.nextPlaced);
    expect(finalSim.shortCircuit).toBe(false);
    expect(finalSim.solved).toBe(true);
  });

  it('never short-circuits across step-by-step hints on 100 generated boards', () => {
    const samples = [
      ...Array.from({ length: 30 }, (_, i) => getPracticePuzzle('daily', i + 1)),
      ...Array.from({ length: 30 }, (_, i) => getPracticePuzzle('warmup', i + 1)),
      ...Array.from({ length: 20 }, (_, i) => getPracticePuzzle('expert', i + 1)),
      ...Array.from({ length: 20 }, (_, i) => getPracticePuzzle('mega', i + 1)),
    ];

    for (const p of samples) {
      let current: PlacedNodes = {};
      for (let step = 0; step < Object.keys(p.solutionNodes).length + 2; step++) {
        const next = pickSafeNextHint(p, current);
        if (!next) break;
        current = next.nextPlaced;
        const sim = simulateCircuit(p, current);
        expect(sim.shortCircuit).toBe(false);
        if (sim.solved) break;
      }
      expect(simulateCircuit(p, current).solved).toBe(true);
    }
  });
});

describe('star and bolt tier scoring', () => {
  it('rewards optimal runs with 100 pts / 3 bolts and penalizes hints', () => {
    expect(
      calculatePuzzleScore({ nodesUsed: 4, parNodes: 4, bonusComplete: true, hintsUsed: 0 })
    ).toEqual({
      score: 100,
      bolts: 3,
      boltEmoji: '⚡⚡⚡',
      onPar: true,
      hintPenalty: 0,
    });

    // 1 hint: -15 pts and capped at 2 bolts even if On Par + Star
    expect(
      calculatePuzzleScore({ nodesUsed: 4, parNodes: 4, bonusComplete: true, hintsUsed: 1 })
    ).toEqual({
      score: 85,
      bolts: 2,
      boltEmoji: '⚡⚡',
      onPar: true,
      hintPenalty: 15,
    });

    // 2 hints: -30 pts and capped at 1 bolt
    expect(
      calculatePuzzleScore({ nodesUsed: 4, parNodes: 4, bonusComplete: true, hintsUsed: 2 })
    ).toEqual({
      score: 70,
      bolts: 1,
      boltEmoji: '⚡',
      onPar: true,
      hintPenalty: 30,
    });

    // Over Par + missed star + heavy hints clamps safely at 10 pts
    expect(
      calculatePuzzleScore({ nodesUsed: 6, parNodes: 4, bonusComplete: false, hintsUsed: 5 })
    ).toEqual({
      score: 10,
      bolts: 1,
      boltEmoji: '⚡',
      onPar: false,
      hintPenalty: 75,
    });
  });
});
