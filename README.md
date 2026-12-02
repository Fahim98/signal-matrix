# Signal Matrix

A minimalist daily optical logic puzzle game with a Node + SQLite backend, daily performance comparison charts, a `9×9` Mega Circuit mode, and a shareable Custom Level Editor.

## Features
- **Daily Matrix (`6×6`)**: Same deterministic daily puzzle for everyone, gated behind a **Start** lock so timers begin fairly, plus persistent streaks and **How You Compare Today** distribution charts.
- **Practice & Mega `9×9`**: Unlimited deterministic boards across `Easy 5×5`, `Medium 6×6`, `Hard 7×7`, and `Mega 9×9` (5 goals), with manual timer & **Reset** controls.
- **Custom Level Editor**: 3-step builder with test-play verification (`Tested & Solvable`) and short `?c=<id>` share links stored in SQLite (with `?level=...` URL fallback).
- **Light & Dark Themes**: Minimalist editorial palette with instant theme switching and Web Audio sound effects.

## Scoring & Hints
- **100-Point Star/Bolt Tiers**: `60` pts for solving + `20` pts On Par + `20` pts Bonus Star (`⚡⚡⚡` for `100` pts).
- **Hint Cooldown & Penalties**: Hints unlock after **20 seconds** (with a 20-second cooldown between hints), skip mine-tripping steps, deduct **−15 pts per hint**, and cap your maximum bolts (`1` hint → max `⚡⚡`, `2+` hints → max `⚡`).

## Quick Start

```bash
npm install
```

Run the backend API server and Vite frontend together in development:

```bash
# Terminal 1 — SQLite API server (port 3001)
npm run server

# Terminal 2 — Vite dev server (port 5173, proxies /api to 3001)
npm run dev
```

Or build and run the unified production server on port `3001`:

```bash
npm start
```

## Testing

```bash
npm test
```

Runs Vitest unit/generator tests (`src/game/engine.test.ts`) and Node SQLite API integration tests (`server/server.test.mjs`).
