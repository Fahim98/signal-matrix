import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Calendar,
  Check,
  Copy,
  Eraser,
  Grid3x3,
  Hammer,
  HelpCircle,
  Lightbulb,
  Link2,
  Moon,
  Pause,
  Play,
  RotateCcw,
  Shuffle,
  Sparkles,
  Sun,
  Undo2,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import { DailyComparisonChart } from './components/DailyComparisonChart';
import { HowToPlayModal } from './components/HowToPlayModal';
import { LevelEditor } from './components/LevelEditor';
import { MatrixBoard } from './components/MatrixBoard';
import { StatsModal } from './components/StatsModal';
import {
  apiLoadCustomLevel,
  apiRecordCustomSolve,
  apiSaveCustomLevel,
  apiSaveDailyProgress,
  apiStartDaily,
  apiSubmitDailyWin,
  fetchDailyBootstrap,
  getPlayerId,
  setPlayerId,
} from './game/api';
import {
  buildShareText,
  calculatePuzzleScore,
  clearSavedProgress,
  defaultStats,
  formatDuration,
  getDailyPuzzle,
  getLocalDateKey,
  getPracticePuzzle,
  loadDailyBoard,
  loadStats,
  recordDailyWin,
  saveDailyBoard,
} from './game/daily';
import { pickSafeNextHint } from './game/hints';
import { simulateCircuit } from './game/raytrace';
import {
  buildCustomShareUrl,
  buildShortCustomShareUrl,
  decodeCustomLevel,
} from './game/shareCode';
import { sound } from './game/sound';
import {
  CommunityComparison,
  DailySessionState,
  DailyStats,
  Difficulty,
  PlacedNodes,
  Puzzle,
  ToolType,
  coordKey,
} from './game/types';

type Mode = 'daily' | 'practice' | 'mega' | 'custom' | 'editor';

const HINT_COOLDOWN_SEC = 20;

interface ModeBoardSnapshot {
  placed: PlacedNodes;
  undoStack: PlacedNodes[];
  elapsedSec: number;
  hintsUsed: number;
  hintCooldownSec: number;
  hintedKeys: Set<string>;
  timerRunning: boolean;
  solved: boolean;
}

/**
 * Root application component coordinating:
 * - Mode switching (Daily, Practice, Mega 9×9 Circuit, Shared Custom Level, Level Editor)
 * - Optical piece placement, cycling, undo/reset, and hints
 * - Live raytrace evaluation, sound cues, light/dark theme, and result sharing
 */
export function App() {
  const todayKey = useMemo(() => getLocalDateKey(), []);
  const dailyPuzzle = useMemo(() => getDailyPuzzle(), []);

  // Check URL on initial load for a shared `?level=<token>` or `?c=<shortId>` custom puzzle.
  const initialSharedPuzzle = useMemo(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const levelParam = params.get('level');
    return levelParam ? decodeCustomLevel(levelParam) : null;
  }, []);

  const initialShortCode = useMemo(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('c');
  }, []);

  const hasInitialSharedUrl = Boolean(initialSharedPuzzle || initialShortCode);

  const [mode, setMode] = useState<Mode>(() => (hasInitialSharedUrl ? 'custom' : 'daily'));
  const [practiceDifficulty, setPracticeDifficulty] = useState<Difficulty>('warmup');
  const [practiceIndex, setPracticeIndex] = useState<number>(1);
  const [megaIndex, setMegaIndex] = useState<number>(1);
  const [customPuzzle, setCustomPuzzle] = useState<Puzzle | null>(initialSharedPuzzle);

  const puzzle: Puzzle = useMemo(() => {
    if (mode === 'custom' && customPuzzle) return customPuzzle;
    if (mode === 'mega') return getPracticePuzzle('mega', megaIndex);
    if (mode === 'practice') return getPracticePuzzle(practiceDifficulty, practiceIndex);
    return dailyPuzzle;
  }, [mode, customPuzzle, megaIndex, practiceDifficulty, practiceIndex, dailyPuzzle]);

  const initialDaily = useMemo(() => loadDailyBoard(todayKey), [todayKey]);

  const [placed, setPlaced] = useState<PlacedNodes>(() =>
    hasInitialSharedUrl ? {} : initialDaily?.placed ?? {}
  );
  const [undoStack, setUndoStack] = useState<PlacedNodes[]>([]);
  const [activeTool, setActiveTool] = useState<ToolType | 'erase'>('slash');
  const [elapsedSec, setElapsedSec] = useState<number>(() =>
    hasInitialSharedUrl ? 0 : initialDaily?.elapsedSec ?? 0
  );
  const [hintsUsed, setHintsUsed] = useState<number>(() =>
    hasInitialSharedUrl ? 0 : initialDaily?.hintsUsed ?? 0
  );
  const [hintedKeys, setHintedKeys] = useState<Set<string>>(() => new Set());
  const [dailyCompleted, setDailyCompleted] = useState<boolean>(() => initialDaily?.completed ?? false);
  const [dailyStarted, setDailyStarted] = useState<boolean>(() =>
    Boolean(
      initialDaily?.started ||
        initialDaily?.completed ||
        Object.keys(initialDaily?.placed ?? {}).length > 0
    )
  );

  const [stats, setStats] = useState<DailyStats>(() => loadStats());
  const [community, setCommunity] = useState<CommunityComparison | null>(null);
  const [playerId, setPlayerIdState] = useState<string>(() => getPlayerId());
  const [timerRunning, setTimerRunning] = useState<boolean>(false);
  const [hintCooldownSec, setHintCooldownSec] = useState<number>(() => {
    if (hasInitialSharedUrl) return HINT_COOLDOWN_SEC;
    if ((initialDaily?.hintsUsed ?? 0) === 0 && (initialDaily?.elapsedSec ?? 0) > 0) {
      return Math.max(0, HINT_COOLDOWN_SEC - (initialDaily?.elapsedSec ?? 0));
    }
    return HINT_COOLDOWN_SEC;
  });

  const modeRef = useRef<Mode>(mode);
  modeRef.current = mode;
  const backendDailySessionRef = useRef<DailySessionState | null>(null);
  const practiceSnapshotRef = useRef<ModeBoardSnapshot | null>(null);
  const megaSnapshotRef = useRef<ModeBoardSnapshot | null>(null);
  const customSnapshotRef = useRef<ModeBoardSnapshot | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('signal-matrix-theme');
      if (saved === 'dark' || saved === 'light') return saved;
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [muted, setMuted] = useState<boolean>(false);
  const [showHelp, setShowHelp] = useState<boolean>(() => {
    try {
      return !localStorage.getItem('signal-matrix-seen-help');
    } catch {
      return false;
    }
  });
  const [showStats, setShowStats] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [toast, setToast] = useState<string | null>(null);

  // Recompute the full laser circuit whenever the board or pieces change.
  const sim = useMemo(() => simulateCircuit(puzzle, placed), [puzzle, placed]);
  const prevSolvedRef = useRef<boolean>(sim.solved);
  const prevHazardRef = useRef<boolean>(sim.shortCircuit);

  const nodesUsed = Object.keys(placed).length;
  const splittersUsed = Object.values(placed).filter((t) => t === 'splitter').length;
  const hasSolutionHints = Object.keys(puzzle.solutionNodes).length > 0;
  const isDailyLocked = mode === 'daily' && !dailyStarted && !sim.solved;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(id);
  }, [toast]);

  // Load shared `?c=<shortId>` puzzle once on mount.
  useEffect(() => {
    if (!initialShortCode) return;
    let cancelled = false;
    void apiLoadCustomLevel(initialShortCode).then((loaded) => {
      if (cancelled) return;
      if (loaded) {
        setCustomPuzzle(loaded);
        setMode('custom');
        setPlaced({});
        setUndoStack([]);
        setElapsedSec(0);
        setTimerRunning(false);
        setHintsUsed(0);
        setHintedKeys(new Set());
        prevSolvedRef.current = false;
        prevHazardRef.current = false;
      } else {
        showToast('Shared custom level not found — switched to Daily.');
        setMode('daily');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [initialShortCode, showToast]);

  // Hydrate daily stats & backend session whenever todayKey or Sync ID (playerId) changes.
  useEffect(() => {
    let cancelled = false;

    void fetchDailyBootstrap(todayKey, dailyPuzzle.parNodes).then((data) => {
      if (cancelled || !data) return;
      setStats(data.stats);
      setCommunity(data.community);
      backendDailySessionRef.current = data.session;

      if (data.session) {
        const s = data.session;
        const hasStarted = Boolean(
          s.started || s.completed || Object.keys(s.placed ?? {}).length > 0
        );
        // Keep localStorage mirrored to backend session so switching back to Daily stays synced.
        saveDailyBoard({
          dateKey: todayKey,
          placed: s.placed ?? {},
          elapsedSec: s.elapsedSec ?? 0,
          hintsUsed: s.hintsUsed ?? 0,
          completed: Boolean(s.completed),
          started: hasStarted,
        });

        // Only update active board UI if the user is currently viewing Daily mode.
        if (modeRef.current === 'daily') {
          setPlaced(s.placed ?? {});
          setElapsedSec(s.elapsedSec ?? 0);
          setHintsUsed(s.hintsUsed ?? 0);
          setHintCooldownSec(
            (s.hintsUsed ?? 0) === 0 ? Math.max(0, HINT_COOLDOWN_SEC - (s.elapsedSec ?? 0)) : HINT_COOLDOWN_SEC
          );
          setDailyCompleted(Boolean(s.completed));
          setDailyStarted(hasStarted);
          setTimerRunning(hasStarted && !s.completed);
          setUndoStack([]);
          setHintedKeys(new Set());
          prevSolvedRef.current = Boolean(s.completed);
          prevHazardRef.current = false;
        }
      } else {
        // Fresh backend profile for today: ensure Daily state doesn't retain an old Sync ID's board.
        saveDailyBoard({
          dateKey: todayKey,
          placed: {},
          elapsedSec: 0,
          hintsUsed: 0,
          completed: false,
          started: false,
        });
        if (modeRef.current === 'daily') {
          setPlaced({});
          setElapsedSec(0);
          setHintsUsed(0);
          setHintCooldownSec(HINT_COOLDOWN_SEC);
          setDailyCompleted(false);
          setDailyStarted(false);
          setTimerRunning(false);
          setUndoStack([]);
          setHintedKeys(new Set());
          prevSolvedRef.current = false;
          prevHazardRef.current = false;
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [todayKey, dailyPuzzle.parNodes, playerId]);

  // Increment solve timer once per second only after the player clicks Start Timer.
  useEffect(() => {
    if (!timerRunning || mode === 'editor' || sim.solved) return;
    const id = window.setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [timerRunning, mode, sim.solved, puzzle.id]);

  // Tick down the 20-second hint cooldown while playing an unlocked, unsolved board.
  useEffect(() => {
    if (mode === 'editor' || isDailyLocked || sim.solved || hintCooldownSec <= 0) return;
    const id = window.setInterval(() => {
      setHintCooldownSec((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [mode, isDailyLocked, sim.solved, hintCooldownSec, puzzle.id]);

  // Auto-save today's Daily Matrix board state locally + sync to backend SQLite.
  useEffect(() => {
    if (mode !== 'daily') return;
    saveDailyBoard({
      dateKey: todayKey,
      placed,
      elapsedSec,
      hintsUsed,
      completed: dailyCompleted || sim.solved,
      started: dailyStarted,
    });

    if (dailyStarted && !sim.solved && !dailyCompleted) {
      const id = window.setTimeout(() => {
        void apiSaveDailyProgress(todayKey, {
          placed,
          elapsedSec,
          hintsUsed,
          parNodes: dailyPuzzle.parNodes,
        });
      }, 600);
      return () => window.clearTimeout(id);
    }
  }, [
    mode,
    todayKey,
    placed,
    elapsedSec,
    hintsUsed,
    dailyCompleted,
    dailyStarted,
    sim.solved,
    dailyPuzzle.parNodes,
  ]);

  // Trigger audio cues and persist daily win streaks + community comparison on state transitions.
  useEffect(() => {
    if (mode === 'editor') return;

    if (sim.shortCircuit && !prevHazardRef.current) {
      sound.playHazard();
    }
    prevHazardRef.current = sim.shortCircuit;

    if (sim.solved && !prevSolvedRef.current) {
      setTimerRunning(false);
      const isOptimal = nodesUsed <= puzzle.parNodes && sim.bonusComplete;
      sound.playWin(isOptimal);
      if (mode === 'daily') {
        setDailyCompleted(true);
        setStats((prev) =>
          recordDailyWin(prev, todayKey, {
            nodesUsed,
            parNodes: puzzle.parNodes,
            elapsedSec,
            bonusComplete: sim.bonusComplete,
            hintsUsed,
          })
        );
        void apiSubmitDailyWin(todayKey, {
          placed,
          nodesUsed,
          parNodes: puzzle.parNodes,
          elapsedSec: Math.max(1, elapsedSec),
          bonusComplete: sim.bonusComplete,
          hintsUsed,
        }).then((res) => {
          if (res) {
            setStats(res.stats);
            setCommunity(res.community);
            backendDailySessionRef.current = res.session;
          }
        });
      } else if (mode === 'custom' && customPuzzle?.shortId) {
        void apiRecordCustomSolve(customPuzzle.shortId);
      }
    }
    prevSolvedRef.current = sim.solved;
  }, [
    mode,
    customPuzzle,
    sim.solved,
    sim.shortCircuit,
    sim.bonusComplete,
    placed,
    nodesUsed,
    puzzle.parNodes,
    todayKey,
    elapsedSec,
    hintsUsed,
  ]);

  /** Pushes current placements onto the undo stack before applying a board change. */
  const commitPlacement = useCallback(
    (next: PlacedNodes) => {
      setUndoStack((prev) => [...prev.slice(-30), placed]);
      setPlaced(next);
    },
    [placed]
  );

  /** Handles left-clicking an empty interactive square: places, cycles, or erases a piece. */
  const handleCellClick = useCallback(
    (r: number, c: number) => {
      if (isDailyLocked) return;
      const key = coordKey(r, c);
      const current = placed[key];

      if (activeTool === 'erase') {
        if (!current) return;
        const next = { ...placed };
        delete next[key];
        commitPlacement(next);
        sound.playRemove();
        return;
      }

      if (!current) {
        if (nodesUsed >= puzzle.maxNodes) {
          showToast(`Max pieces used (${puzzle.maxNodes}). Tap a piece to remove it.`);
          return;
        }
        if (activeTool === 'splitter' && splittersUsed >= puzzle.maxSplitters) {
          showToast(`No splitters left (${puzzle.maxSplitters} max).`);
          return;
        }
        commitPlacement({ ...placed, [key]: activeTool });
        sound.playPlace();
        return;
      }

      // Clicking an existing piece cycles: / -> \ -> splitter (if available) -> remove.
      const cycleOrder: Array<ToolType | null> =
        splittersUsed < puzzle.maxSplitters || current === 'splitter'
          ? ['slash', 'backslash', 'splitter', null]
          : ['slash', 'backslash', null];

      const idx = cycleOrder.indexOf(current);
      const nextTool = cycleOrder[(idx + 1) % cycleOrder.length];
      const next = { ...placed };
      if (nextTool === null) {
        delete next[key];
        sound.playRemove();
      } else {
        next[key] = nextTool;
        sound.playRotate();
      }
      commitPlacement(next);
    },
    [
      placed,
      activeTool,
      nodesUsed,
      puzzle.maxNodes,
      puzzle.maxSplitters,
      splittersUsed,
      commitPlacement,
      showToast,
      isDailyLocked,
    ]
  );

  /** Right-clicking any placed piece removes it immediately. */
  const handleCellRightClick = useCallback(
    (r: number, c: number) => {
      if (isDailyLocked) return;
      const key = coordKey(r, c);
      if (!placed[key]) return;
      const next = { ...placed };
      delete next[key];
      commitPlacement(next);
      sound.playRemove();
    },
    [placed, commitPlacement, isDailyLocked]
  );

  const handleUndo = useCallback(() => {
    if (isDailyLocked || undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setPlaced(prev);
    sound.playRemove();
  }, [undoStack, isDailyLocked]);

  /**
   * In Daily mode: clears placed pieces while keeping the daily timer running.
   * In Practice / Mega / Custom mode: resets the entire game AND resets the timer to 00:00.
   */
  const handleReset = useCallback(() => {
    if (isDailyLocked) return;
    if (mode === 'daily') {
      if (Object.keys(placed).length === 0 && hintedKeys.size === 0) return;
      commitPlacement({});
      setHintedKeys(new Set());
      sound.playRemove();
      return;
    }

    if (Object.keys(placed).length === 0 && elapsedSec === 0 && !timerRunning) return;
    setPlaced({});
    setUndoStack([]);
    setHintedKeys(new Set());
    setHintsUsed(0);
    setHintCooldownSec(HINT_COOLDOWN_SEC);
    setElapsedSec(0);
    setTimerRunning(false);
    prevSolvedRef.current = false;
    prevHazardRef.current = false;
    sound.playRemove();
  }, [isDailyLocked, mode, placed, hintedKeys.size, elapsedSec, timerRunning, commitPlacement]);

  /** Reveals one safe solution piece after the 20-second cooldown, skipping mine-tripping steps. */
  const handleHint = useCallback(() => {
    if (isDailyLocked) return;
    if (Object.keys(puzzle.solutionNodes).length === 0) {
      showToast('Hints are not saved for this custom puzzle.');
      return;
    }
    if (hintCooldownSec > 0) {
      showToast(`Wait ${hintCooldownSec}s before using the next hint.`);
      return;
    }

    const selection = pickSafeNextHint(puzzle, placed);
    if (!selection) {
      showToast('All answer pieces are already placed!');
      return;
    }

    commitPlacement(selection.nextPlaced);
    setHintsUsed((h) => h + 1);
    setHintCooldownSec(HINT_COOLDOWN_SEC);
    setHintedKeys((prev) => new Set(prev).add(selection.key));
    sound.playPlace();
  }, [puzzle, placed, commitPlacement, showToast, isDailyLocked, hintCooldownSec]);

  /** Unlocks today's Daily board and starts its timer (syncing start timestamp to backend). */
  const handleStartDaily = () => {
    setDailyStarted(true);
    setTimerRunning(true);
    setHintCooldownSec(HINT_COOLDOWN_SEC);
    sound.playPlace();
    void apiStartDaily(todayKey, dailyPuzzle.parNodes);
  };

  const resetBoardMeta = () => {
    setPlaced({});
    setUndoStack([]);
    setElapsedSec(0);
    setTimerRunning(false);
    setHintsUsed(0);
    setHintCooldownSec(HINT_COOLDOWN_SEC);
    setHintedKeys(new Set());
    prevSolvedRef.current = false;
    prevHazardRef.current = false;
  };

  const saveCurrentModeSnapshot = () => {
    const snap: ModeBoardSnapshot = {
      placed,
      undoStack,
      elapsedSec,
      hintsUsed,
      hintCooldownSec,
      hintedKeys: new Set(hintedKeys),
      timerRunning: false, // Pause background timer when switching away
      solved: sim.solved,
    };
    if (mode === 'practice') practiceSnapshotRef.current = snap;
    else if (mode === 'mega') megaSnapshotRef.current = snap;
    else if (mode === 'custom') customSnapshotRef.current = snap;
  };

  const restoreSnapshot = (snap: ModeBoardSnapshot) => {
    setPlaced(snap.placed);
    setUndoStack(snap.undoStack);
    setElapsedSec(snap.elapsedSec);
    setHintsUsed(snap.hintsUsed);
    setHintCooldownSec(snap.hintCooldownSec);
    setHintedKeys(new Set(snap.hintedKeys));
    setTimerRunning(snap.timerRunning);
    prevSolvedRef.current = snap.solved;
    prevHazardRef.current = false;
  };

  const switchToDaily = () => {
    if (mode === 'daily') return;
    saveCurrentModeSnapshot();

    const remote = backendDailySessionRef.current;
    const local = loadDailyBoard(todayKey);
    const source = remote ?? local;
    const savedSolved = Boolean(source?.completed);
    const savedStarted = Boolean(
      source?.started ||
        source?.completed ||
        Object.keys(source?.placed ?? {}).length > 0
    );

    setMode('daily');
    setPlaced(source?.placed ?? {});
    setElapsedSec(source?.elapsedSec ?? 0);
    setDailyStarted(savedStarted);
    setTimerRunning(savedStarted && !savedSolved);
    setHintsUsed(source?.hintsUsed ?? 0);
    setHintCooldownSec(
      (source?.hintsUsed ?? 0) === 0
        ? Math.max(0, HINT_COOLDOWN_SEC - (source?.elapsedSec ?? 0))
        : HINT_COOLDOWN_SEC
    );
    setDailyCompleted(savedSolved);
    setUndoStack([]);
    setHintedKeys(new Set());
    prevSolvedRef.current = savedSolved;
    prevHazardRef.current = false;
  };

  const startPractice = (diff: Difficulty, nextIdx?: number, preserveSnapshot = false) => {
    saveCurrentModeSnapshot();
    setMode('practice');
    setPracticeDifficulty(diff);
    if (nextIdx !== undefined) {
      setPracticeIndex(nextIdx);
    }
    if (preserveSnapshot && practiceSnapshotRef.current) {
      restoreSnapshot(practiceSnapshotRef.current);
      return;
    }
    resetBoardMeta();
    practiceSnapshotRef.current = null;
  };

  const startMega = (nextIdx?: number, preserveSnapshot = false) => {
    saveCurrentModeSnapshot();
    setMode('mega');
    if (nextIdx !== undefined) {
      setMegaIndex(nextIdx);
    }
    if (preserveSnapshot && megaSnapshotRef.current) {
      restoreSnapshot(megaSnapshotRef.current);
      return;
    }
    resetBoardMeta();
    megaSnapshotRef.current = null;
  };

  const playCustomLevel = (custom: Puzzle) => {
    saveCurrentModeSnapshot();
    setCustomPuzzle(custom);
    setMode('custom');
    resetBoardMeta();
    customSnapshotRef.current = null;
  };

  const handleShareResult = async () => {
    const text = buildShareText(puzzle, placed, sim, elapsedSec, hintsUsed);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      showToast('Score card copied!');
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      showToast('Clipboard unavailable — copy manually.');
    }
  };

  const handleCopyLevelLink = async () => {
    if (!customPuzzle) return;
    let url: string;
    if (customPuzzle.shortId) {
      url = buildShortCustomShareUrl(customPuzzle.shortId);
    } else {
      const saved = await apiSaveCustomLevel(customPuzzle);
      if (saved) {
        setCustomPuzzle({ ...customPuzzle, shortId: saved.shortId });
        url = buildShortCustomShareUrl(saved.shortId);
      } else {
        url = buildCustomShareUrl(customPuzzle);
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      showToast('Custom puzzle link copied!');
    } catch {
      showToast('Clipboard unavailable.');
    }
  };

  // Global keyboard shortcuts for fast desktop play
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (mode === 'editor' || isDailyLocked) return;
      if (showHelp || showStats) {
        if (e.key === 'Escape') {
          setShowHelp(false);
          setShowStats(false);
        }
        return;
      }
      if (e.key === '1') setActiveTool('slash');
      else if (e.key === '2') setActiveTool('backslash');
      else if (e.key === '3') setActiveTool('splitter');
      else if (e.key === '0' || e.key === 'e' || e.key === 'E') setActiveTool('erase');
      else if (e.key === 'z' || e.key === 'Z') handleUndo();
      else if (e.key === 'r' || e.key === 'R') handleReset();
      else if (e.key === 'h' || e.key === 'H') handleHint();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, isDailyLocked, showHelp, showStats, handleUndo, handleReset, handleHint]);

  const closeHelp = () => {
    setShowHelp(false);
    try {
      localStorage.setItem('signal-matrix-seen-help', '1');
    } catch {
      // ignore
    }
  };

  const handleClearProgress = () => {
    clearSavedProgress();
    const freshId = `p-${Date.now().toString(36).slice(-5)}-${Math.random().toString(36).slice(2, 6)}`;
    backendDailySessionRef.current = null;
    setPlayerIdState(setPlayerId(freshId));
    setStats(defaultStats());
    setDailyCompleted(false);
    setDailyStarted(false);
    setCommunity(null);
    resetBoardMeta();
    setShowStats(false);
    showToast('Saved progress cleared.');
  };

  const handleUpdatePlayerId = (nextId: string) => {
    const updated = setPlayerId(nextId);
    backendDailySessionRef.current = null;
    setPlayerIdState(updated);
    showToast(`Synced profile: ${updated}`);
  };

  const toggleMute = () => {
    sound.muted = !muted;
    setMuted(!muted);
  };

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('signal-matrix-theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  };

  const scoreInfo = calculatePuzzleScore({
    nodesUsed,
    parNodes: puzzle.parNodes,
    bonusComplete: sim.bonusComplete,
    hintsUsed,
  });
  const isOptimal = sim.solved && scoreInfo.bolts === 3;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">
            <Zap size={18} strokeWidth={2.5} />
          </div>
          <div>
            <h1>SIGNAL MATRIX</h1>
            <span className="brand-sub">Laser Logic Puzzle</span>
          </div>
        </div>

        <nav className="mode-switch" aria-label="Game Modes">
          <button
            type="button"
            className={`mode-pill ${mode === 'daily' ? 'active' : ''}`}
            onClick={switchToDaily}
          >
            <Calendar size={14} />
            Daily
          </button>
          <button
            type="button"
            className={`mode-pill ${mode === 'practice' ? 'active' : ''}`}
            onClick={() => {
              if (mode !== 'practice') startPractice(practiceDifficulty, undefined, true);
            }}
          >
            <Shuffle size={14} />
            Practice
          </button>
          <button
            type="button"
            className={`mode-pill ${mode === 'mega' ? 'active' : ''}`}
            onClick={() => {
              if (mode !== 'mega') startMega(undefined, true);
            }}
          >
            <Grid3x3 size={14} />
            Mega 9×9
          </button>
          <button
            type="button"
            className={`mode-pill mode-editor ${mode === 'editor' ? 'active' : ''}`}
            onClick={() => {
              saveCurrentModeSnapshot();
              setMode('editor');
            }}
          >
            <Hammer size={14} />
            Create
          </button>
        </nav>

        <div className="topbar-actions">
          <button
            type="button"
            className="icon-btn"
            onClick={toggleTheme}
            aria-label={theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode'}
            title={theme === 'light' ? 'Dark mode' : 'Light mode'}
          >
            {theme === 'light' ? <Moon size={18} /> : <Sun size={18} />}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={toggleMute}
            aria-label={muted ? 'Unmute audio' : 'Mute audio'}
            title={muted ? 'Unmute' : 'Mute'}
          >
            {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setShowStats(true)}
            aria-label="Daily stats"
            title="Stats"
          >
            <BarChart3 size={18} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setShowHelp(true)}
            aria-label="How to play"
            title="How to play"
          >
            <HelpCircle size={18} />
          </button>
        </div>
      </header>

      <main className="game-stage">
        {mode === 'editor' ? (
          <LevelEditor onPlayCustom={playCustomLevel} onToast={showToast} />
        ) : (
          <>
            {mode === 'practice' && (
              <div className="practice-bar">
                {(['warmup', 'daily', 'expert'] as Difficulty[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    className={`diff-chip ${practiceDifficulty === d ? 'active' : ''}`}
                    onClick={() => startPractice(d, practiceIndex + 1)}
                  >
                    {d === 'warmup' ? 'Easy 5×5' : d === 'daily' ? 'Medium 6×6' : 'Hard 7×7'}
                  </button>
                ))}
                <button
                  type="button"
                  className="new-seed-btn"
                  onClick={() => startPractice(practiceDifficulty, practiceIndex + 1)}
                >
                  <Shuffle size={14} /> New Puzzle
                </button>
              </div>
            )}

            {mode === 'mega' && (
              <div className="practice-bar">
                <span className="mega-badge">9×9 Mega Circuit • 5 Goals</span>
                <button
                  type="button"
                  className="new-seed-btn"
                  onClick={() => startMega(megaIndex + 1)}
                >
                  <Shuffle size={14} /> New Mega Circuit
                </button>
              </div>
            )}

            {mode === 'custom' && customPuzzle && (
              <div className="custom-banner">
                <div className="custom-banner-left">
                  <Link2 size={15} />
                  <span>Custom Level: {customPuzzle.label}</span>
                </div>
                <div className="victory-actions">
                  <button type="button" className="util-btn" onClick={handleCopyLevelLink}>
                    <Copy size={14} /> Copy Link
                  </button>
                  <button
                    type="button"
                    className="util-btn"
                    onClick={() => {
                      saveCurrentModeSnapshot();
                      setMode('editor');
                    }}
                  >
                    <Hammer size={14} /> Make Your Own
                  </button>
                </div>
              </div>
            )}

            {/* Clean 3-pill status bar */}
            <section className="hud-strip hud-simple">
              <div className="hud-pill">
                <span className="hud-label">Goals Lit</span>
                <span
                  className={`hud-value ${
                    sim.litTargets.size === puzzle.targets.length ? 'text-green' : ''
                  }`}
                >
                  {sim.litTargets.size} / {puzzle.targets.length}
                </span>
              </div>
              <div className="hud-pill">
                <span className="hud-label">Pieces Used (Goal ≤ {puzzle.parNodes})</span>
                <span className={`hud-value ${nodesUsed > puzzle.parNodes ? 'text-amber' : ''}`}>
                  {nodesUsed} / {puzzle.maxNodes}
                </span>
              </div>
              <div className="hud-pill">
                <span className="hud-label">Time</span>
                <div className="hud-time-row">
                  <span className="hud-value mono">{formatDuration(elapsedSec)}</span>
                  {!sim.solved && isDailyLocked && (
                    <button
                      type="button"
                      className="timer-toggle-btn"
                      onClick={handleStartDaily}
                      aria-label="Start daily challenge"
                    >
                      <Play size={12} /> Start
                    </button>
                  )}
                  {!sim.solved && mode !== 'daily' && (
                    <button
                      type="button"
                      className={`timer-toggle-btn ${timerRunning ? 'is-running' : ''}`}
                      onClick={() => setTimerRunning((r) => !r)}
                      aria-label={timerRunning ? 'Pause timer' : 'Start timer'}
                    >
                      {timerRunning ? <Pause size={12} /> : <Play size={12} />}
                      {timerRunning ? 'Pause' : elapsedSec > 0 ? 'Resume' : 'Start Timer'}
                    </button>
                  )}
                </div>
              </div>
            </section>

            {/* Simple 1-line guidance */}
            {!sim.shortCircuit && !sim.solved && (
              <p className="simple-hint-line">
                {isDailyLocked
                  ? 'Press Start to unlock today’s board and start the clock.'
                  : `Click empty squares to bounce the laser into every green goal.${
                      puzzle.bonuses.length > 0
                        ? ` Pass through ${
                            puzzle.bonuses.length > 1 ? 'the gold stars' : 'the gold star'
                          } for a bonus!`
                        : ''
                    }`}
              </p>
            )}

            {sim.shortCircuit && (
              <div className="alert-banner alert-danger">
                Trap hit! Move a mirror or splitter so the beam avoids the red flame.
              </div>
            )}

            {sim.solved && (
              <div className="victory-banner">
                <div className="victory-text">
                  <div className="victory-title">
                    <Sparkles size={18} />
                    {isOptimal
                      ? `PERFECT CIRCUIT! (${scoreInfo.boltEmoji} • ${scoreInfo.score}/100)`
                      : `PUZZLE SOLVED! (${scoreInfo.boltEmoji} • ${scoreInfo.score}/100)`}
                  </div>
                  <p>
                    {nodesUsed} {nodesUsed === 1 ? 'piece' : 'pieces'} used •{' '}
                    {puzzle.bonuses.length === 0
                      ? 'All goals lit'
                      : sim.bonusComplete
                        ? 'Bonus star collected'
                        : 'Missed optional star'}{' '}
                    • {formatDuration(elapsedSec)}
                    {hintsUsed > 0
                      ? ` • ${hintsUsed} hint${hintsUsed > 1 ? 's' : ''} (-${scoreInfo.hintPenalty} pts)`
                      : ''}
                  </p>
                </div>
                <div className="victory-actions">
                  <button type="button" className="primary-btn" onClick={handleShareResult}>
                    {copied ? <Check size={15} /> : <Copy size={15} />}
                    {copied ? 'Copied!' : 'Share Score'}
                  </button>
                  {(mode === 'practice' || mode === 'mega') && (
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() =>
                        mode === 'mega'
                          ? startMega(megaIndex + 1)
                          : startPractice(practiceDifficulty, practiceIndex + 1)
                      }
                    >
                      Next Puzzle
                    </button>
                  )}
                </div>
              </div>
            )}

            {sim.solved && mode === 'daily' && community && (
              <DailyComparisonChart community={community} />
            )}

            <MatrixBoard
              puzzle={puzzle}
              placed={placed}
              sim={sim}
              activeTool={activeTool}
              hintedKeys={hintedKeys}
              locked={isDailyLocked}
              onUnlockStart={handleStartDaily}
              onCellClick={handleCellClick}
              onCellRightClick={handleCellRightClick}
            />

            <section className="dock">
              <div className="tool-group" role="toolbar" aria-label="Puzzle Pieces">
                <button
                  type="button"
                  className={`tool-btn ${activeTool === 'slash' ? 'active' : ''}`}
                  onClick={() => setActiveTool('slash')}
                  disabled={isDailyLocked}
                >
                  <span className="tool-symbol">/</span>
                  <span className="tool-name">Mirror</span>
                  <kbd>1</kbd>
                </button>

                <button
                  type="button"
                  className={`tool-btn ${activeTool === 'backslash' ? 'active' : ''}`}
                  onClick={() => setActiveTool('backslash')}
                  disabled={isDailyLocked}
                >
                  <span className="tool-symbol">\</span>
                  <span className="tool-name">Mirror</span>
                  <kbd>2</kbd>
                </button>

                <button
                  type="button"
                  className={`tool-btn tool-btn-splitter ${
                    activeTool === 'splitter' ? 'active' : ''
                  }`}
                  onClick={() => setActiveTool('splitter')}
                  disabled={isDailyLocked}
                >
                  <span className="tool-symbol">❖</span>
                  <span className="tool-name">
                    Split ({Math.max(0, puzzle.maxSplitters - splittersUsed)})
                  </span>
                  <kbd>3</kbd>
                </button>

                <button
                  type="button"
                  className={`tool-btn ${activeTool === 'erase' ? 'active' : ''}`}
                  onClick={() => setActiveTool('erase')}
                  disabled={isDailyLocked}
                >
                  <Eraser size={16} />
                  <span className="tool-name">Erase</span>
                  <kbd>0</kbd>
                </button>
              </div>

              <div className="utility-group">
                <button
                  type="button"
                  className="util-btn"
                  onClick={handleUndo}
                  disabled={isDailyLocked || undoStack.length === 0}
                  title="Undo (Z)"
                >
                  <Undo2 size={16} /> Undo
                </button>
                <button
                  type="button"
                  className="util-btn"
                  onClick={handleReset}
                  disabled={
                    isDailyLocked ||
                    (mode === 'daily'
                      ? nodesUsed === 0 && hintedKeys.size === 0
                      : nodesUsed === 0 && elapsedSec === 0 && !timerRunning)
                  }
                  title={
                    mode === 'daily'
                      ? 'Clear placed pieces (R)'
                      : 'Reset game & timer (R)'
                  }
                >
                  <RotateCcw size={16} /> {mode === 'daily' ? 'Clear' : 'Reset'}
                </button>
                <button
                  type="button"
                  className="util-btn util-hint"
                  onClick={handleHint}
                  disabled={
                    isDailyLocked || sim.solved || !hasSolutionHints || hintCooldownSec > 0
                  }
                  title={
                    !hasSolutionHints
                      ? 'No hints stored for this custom puzzle'
                      : hintCooldownSec > 0
                        ? `Wait ${hintCooldownSec}s before using a hint`
                        : 'Place 1 safe piece (H)'
                  }
                >
                  <Lightbulb size={16} />{' '}
                  {hasSolutionHints && !sim.solved && !isDailyLocked && hintCooldownSec > 0
                    ? `Hint (${hintCooldownSec}s)`
                    : 'Hint'}
                </button>
              </div>
            </section>
          </>
        )}
      </main>

      {toast && <div className="toast-pill">{toast}</div>}

      <HowToPlayModal open={showHelp} onClose={closeHelp} />
      <StatsModal
        open={showStats}
        onClose={() => setShowStats(false)}
        stats={stats}
        community={community}
        dailySolved={dailyCompleted || (mode === 'daily' && sim.solved)}
        canShare={mode !== 'editor' && (sim.solved || dailyCompleted)}
        copied={copied}
        playerId={playerId}
        onUpdatePlayerId={handleUpdatePlayerId}
        onShare={handleShareResult}
        onClearProgress={handleClearProgress}
      />
    </div>
  );
}

export default App;
