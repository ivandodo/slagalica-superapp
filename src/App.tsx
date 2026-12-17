import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Cpu,
  Delete,
  Eye,
  EyeOff,
  FastForward,
  Mic,
  MicOff,
  Play,
  RotateCcw,
  Shuffle,
  Sparkles,
  Square,
  Trophy,
  User,
  Users,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import { KeyboardLayoutDialog } from './components/KeyboardLayoutDialog';
import { RulesDialog } from './components/RulesDialog';
import { AZBUKA, classifyLetterKey, CyrillicLetter } from './lib/cyrillic';
import { loadDictionary, SlagalicaDictionary } from './lib/dictionary';
import {
  evaluateSinglePlayerRound,
  evaluateTwoPlayerRound,
  GameMode,
  GeneratedBoard,
  generateGuaranteedBoard,
  WordEvaluation,
} from './lib/gameEngine';
import {
  isSoundMuted,
  playComputerReveal,
  playInvalidWord,
  playLetterStop,
  playTileRemove,
  playTileSelect,
  playTimerTick,
  playValidWord,
  toggleSoundMuted,
} from './lib/soundEffects';
import {
  createVoiceStopListener,
  isVoiceStopSupported,
  VoiceStopState,
} from './lib/voiceStop';

type Phase = 'drawing' | 'thinking' | 'declaring' | 'reveal';
type PlayerSide = 'blue' | 'red';
type PendingResetAction =
  | { type: 'new-match' }
  | { type: 'switch-mode'; nextMode: GameMode };

const ROUND_TIME_SECONDS = 60;

export function App() {
  const [dict, setDict] = useState<SlagalicaDictionary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [mode, setMode] = useState<GameMode>('single');
  const [roundNumber, setRoundNumber] = useState<number>(1);
  const [phase, setPhase] = useState<Phase>('drawing');

  const [board, setBoard] = useState<GeneratedBoard | null>(null);
  const [displayOrder, setDisplayOrder] = useState<number[]>(() =>
    Array.from({ length: 12 }, (_, i) => i)
  );
  const [stoppedCount, setStoppedCount] = useState<number>(0);
  const [autoStopping, setAutoStopping] = useState<boolean>(false);
  const [spinIndex, setSpinIndex] = useState<number>(0);

  const [secondsLeft, setSecondsLeft] = useState<number>(ROUND_TIME_SECONDS);

  // Active word selection (indices into board.letters: 0..11)
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);

  // Two-player declaration state
  const [activeDeclarer, setActiveDeclarer] = useState<PlayerSide>('blue');
  const [firstLockedWord, setFirstLockedWord] = useState<string | null>(null);
  const [secretInput, setSecretInput] = useState<boolean>(false);

  // Scores & evaluations
  const [blueScore, setBlueScore] = useState<number>(0);
  const [redScore, setRedScore] = useState<number>(0);
  const [computerScore, setComputerScore] = useState<number>(0);

  const [blueEval, setBlueEval] = useState<WordEvaluation | null>(null);
  const [redEval, setRedEval] = useState<WordEvaluation | null>(null);
  const [soundMuted, setSoundMuted] = useState<boolean>(() => isSoundMuted());
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('slagalica_voice_stop') !== '0';
    } catch {
      return true;
    }
  });
  const [voiceState, setVoiceState] = useState<VoiceStopState>(() =>
    isVoiceStopSupported() ? 'idle' : 'unsupported'
  );
  const [pendingReset, setPendingReset] = useState<PendingResetAction | null>(null);
  const [missingLetterWarning, setMissingLetterWarning] = useState<string | null>(null);
  const [shakeWordSlots, setShakeWordSlots] = useState<boolean>(false);

  const usedSeedsRef = useRef<Set<string>>(new Set());
  const selectedIndicesRef = useRef<number[]>([]);
  const lastRejectedKeyTimeRef = useRef<number>(0);
  const lastRejectedMessageRef = useRef<string>('');
  const warningTimerRef = useRef<number | null>(null);
  const shakeTimerRef = useRef<number | null>(null);
  const revealAudioTimerRef = useRef<number | null>(null);
  const confirmDialogRef = useRef<HTMLDialogElement>(null);
  const keyboardDialogRef = useRef<HTMLDialogElement>(null);
  const cancelResetBtnRef = useRef<HTMLButtonElement>(null);
  const voiceControllerRef = useRef<ReturnType<typeof createVoiceStopListener> | null>(null);
  const voiceStopRef = useRef<() => void>(() => {});
  const confirmTitleId = useId();

  const updateSelectedIndices = useCallback(
    (updater: number[] | ((prev: number[]) => number[])) => {
      const prev = selectedIndicesRef.current;
      const next = typeof updater === 'function' ? updater(prev) : updater;
      selectedIndicesRef.current = next;
      setSelectedIndices(next);
      return next;
    },
    []
  );

  const clearMissingLetterWarning = useCallback((resetRejectedTime = false) => {
    if (warningTimerRef.current !== null) {
      window.clearTimeout(warningTimerRef.current);
      warningTimerRef.current = null;
    }
    if (shakeTimerRef.current !== null) {
      window.clearTimeout(shakeTimerRef.current);
      shakeTimerRef.current = null;
    }
    if (resetRejectedTime) {
      lastRejectedKeyTimeRef.current = 0;
    }
    setMissingLetterWarning(null);
    setShakeWordSlots(false);
  }, []);

  const triggerMissingLetterWarning = useCallback(
    (message: string, recordRejectedTime = true) => {
      if (warningTimerRef.current !== null) {
        window.clearTimeout(warningTimerRef.current);
      }
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
      }
      if (recordRejectedTime) {
        lastRejectedKeyTimeRef.current = performance.now();
      }
      setMissingLetterWarning(message);
      setShakeWordSlots(false);
      window.requestAnimationFrame(() => {
        setShakeWordSlots(true);
      });
      shakeTimerRef.current = window.setTimeout(() => {
        shakeTimerRef.current = null;
        setShakeWordSlots(false);
      }, 360);
      warningTimerRef.current = window.setTimeout(() => {
        warningTimerRef.current = null;
        setMissingLetterWarning(null);
      }, 2500);
    },
    []
  );

  // In TV Slagalica, Blue stops letters & declares first in odd rounds, Red in even rounds
  const priorityPlayer: PlayerSide =
    mode === 'two-player' && roundNumber % 2 === 0 ? 'red' : 'blue';

  const startRound = useCallback(
    (targetDict: SlagalicaDictionary, nextRoundNum: number, resetScores: boolean) => {
      if (revealAudioTimerRef.current !== null) {
        window.clearTimeout(revealAudioTimerRef.current);
        revealAudioTimerRef.current = null;
      }
      const nextBoard = generateGuaranteedBoard(targetDict, usedSeedsRef.current);
      usedSeedsRef.current.add(nextBoard.seedWord);

      setBoard(nextBoard);
      setDisplayOrder(Array.from({ length: 12 }, (_, i) => i));
      setRoundNumber(nextRoundNum);
      setStoppedCount(0);
      setAutoStopping(false);
      setSecondsLeft(ROUND_TIME_SECONDS);
      clearMissingLetterWarning(true);
      updateSelectedIndices([]);
      setFirstLockedWord(null);
      setBlueEval(null);
      setRedEval(null);
      setPhase('drawing');

      if (resetScores) {
        setBlueScore(0);
        setRedScore(0);
        setComputerScore(0);
      }
    },
    [clearMissingLetterWarning, updateSelectedIndices]
  );

  // Load dictionary once on mount
  useEffect(() => {
    let cancelled = false;
    loadDictionary()
      .then((loaded) => {
        if (cancelled) return;
        setDict(loaded);
        startRound(loaded, 1, true);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : 'Неуспешно учитавање речника.');
      });
    return () => {
      cancelled = true;
      if (revealAudioTimerRef.current !== null) {
        window.clearTimeout(revealAudioTimerRef.current);
        revealAudioTimerRef.current = null;
      }
      if (warningTimerRef.current !== null) {
        window.clearTimeout(warningTimerRef.current);
        warningTimerRef.current = null;
      }
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
        shakeTimerRef.current = null;
      }
    };
  }, [startRound]);

  // Spin animation for active letter tile during 'drawing' phase
  useEffect(() => {
    if (phase !== 'drawing' || stoppedCount >= 12) return;
    const id = window.setInterval(() => {
      setSpinIndex((prev) => (prev + 7) % AZBUKA.length);
    }, 48);
    return () => window.clearInterval(id);
  }, [phase, stoppedCount]);

  // Auto-stop cascade when user clicks "Ауто-стоп"
  useEffect(() => {
    if (phase !== 'drawing' || !autoStopping) return;
    if (stoppedCount >= 12) {
      setAutoStopping(false);
      return;
    }
    const id = window.setTimeout(() => {
      playLetterStop();
      setStoppedCount((prev) => prev + 1);
    }, 75);
    return () => window.clearTimeout(id);
  }, [phase, autoStopping, stoppedCount]);

  // Transition from 'drawing' -> 'thinking' once all 12 letters are stopped
  useEffect(() => {
    if (phase === 'drawing' && stoppedCount >= 12) {
      setAutoStopping(false);
      setSecondsLeft(ROUND_TIME_SECONDS);
      setPhase('thinking');
    }
  }, [phase, stoppedCount]);

  const currentBuiltWord = useMemo(() => {
    if (!board) return '';
    return selectedIndices.map((idx) => board.letters[idx]).join('');
  }, [board, selectedIndices]);

  const finishSinglePlayerRound = useCallback(
    (submittedWord: string) => {
      if (!dict || !board) return;
      clearMissingLetterWarning(true);
      const evaluation = evaluateSinglePlayerRound(submittedWord, board, dict);
      setBlueEval(evaluation);
      setBlueScore((prev) => prev + evaluation.totalPoints);
      setComputerScore((prev) => prev + board.maxLength * 2);
      setPhase('reveal');

      if (evaluation.status === 'valid') {
        playValidWord(evaluation.maxWordBonus > 0);
      } else {
        playInvalidWord();
      }
      if (revealAudioTimerRef.current !== null) {
        window.clearTimeout(revealAudioTimerRef.current);
      }
      revealAudioTimerRef.current = window.setTimeout(() => {
        revealAudioTimerRef.current = null;
        playComputerReveal();
      }, 220);
    },
    [dict, board, clearMissingLetterWarning]
  );

  const beginTwoPlayerDeclaring = useCallback(() => {
    clearMissingLetterWarning(true);
    updateSelectedIndices([]);
    setFirstLockedWord(null);
    setActiveDeclarer(priorityPlayer);
    setPhase('declaring');
  }, [priorityPlayer, clearMissingLetterWarning, updateSelectedIndices]);

  // Keep latest finish handlers in ref so the 60s countdown interval stays clean
  const onTimerExpiredRef = useRef<() => void>(() => {});
  onTimerExpiredRef.current = () => {
    if (mode === 'single') {
      finishSinglePlayerRound(currentBuiltWord);
    } else {
      beginTwoPlayerDeclaring();
    }
  };

  // 60-second countdown during 'thinking' phase
  useEffect(() => {
    if (phase !== 'thinking') return;
    const id = window.setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          window.clearInterval(id);
          window.setTimeout(() => onTimerExpiredRef.current(), 0);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [phase]);

  // Studio clock ticks during the final 10 seconds of 'thinking'
  useEffect(() => {
    if (phase === 'thinking' && secondsLeft >= 1 && secondsLeft <= 10) {
      playTimerTick(secondsLeft <= 5);
    }
  }, [phase, secondsLeft]);

  const handleStopOneLetter = useCallback(() => {
    if (phase !== 'drawing' || stoppedCount >= 12) return;
    playLetterStop();
    setStoppedCount((prev) => Math.min(12, prev + 1));
  }, [phase, stoppedCount]);

  voiceStopRef.current = () => {
    if (document.querySelector('dialog[open]')) return;
    if (autoStopping) return;
    handleStopOneLetter();
  };

  const isDrawingActive = Boolean(dict && board) && phase === 'drawing' && stoppedCount < 12;

  useEffect(() => {
    if (!isVoiceStopSupported()) return;
    if (!voiceControllerRef.current) {
      voiceControllerRef.current = createVoiceStopListener({
        onStop: () => voiceStopRef.current(),
        onStateChange: (s) => setVoiceState(s),
      });
    }
    const controller = voiceControllerRef.current;
    if (isDrawingActive && voiceEnabled) {
      controller.start();
    } else {
      controller.stop();
    }
    return () => {
      controller.stop();
    };
  }, [isDrawingActive, voiceEnabled]);

  const handleToggleVoice = () => {
    setVoiceEnabled((prev) => {
      const next = !prev;
      if (next && (voiceState === 'denied' || voiceState === 'error')) {
        setVoiceState('idle');
      }
      try {
        window.localStorage.setItem('slagalica_voice_stop', next ? '1' : '0');
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const hasMatchProgress =
    blueScore > 0 ||
    redScore > 0 ||
    (phase === 'thinking' && selectedIndices.length > 0) ||
    phase === 'declaring';

  const openConfirmResetDialog = (action: PendingResetAction) => {
    setPendingReset(action);
    const dialog = confirmDialogRef.current;
    if (dialog) {
      dialog.returnValue = '';
      dialog.showModal();
      cancelResetBtnRef.current?.focus();
    }
  };

  const handleConfirmDialogClose = () => {
    const dialog = confirmDialogRef.current;
    const shouldConfirm = dialog?.returnValue === 'confirm';
    if (dialog) {
      dialog.returnValue = '';
    }
    if (shouldConfirm && pendingReset && dict) {
      if (pendingReset.type === 'switch-mode') {
        setMode(pendingReset.nextMode);
        setSecretInput(pendingReset.nextMode === 'two-player');
      }
      startRound(dict, 1, true);
    }
    setPendingReset(null);
  };

  const handleModeChange = (nextMode: GameMode) => {
    if (nextMode === mode || !dict) return;
    if (hasMatchProgress) {
      openConfirmResetDialog({ type: 'switch-mode', nextMode });
      return;
    }
    setMode(nextMode);
    setSecretInput(nextMode === 'two-player');
    startRound(dict, 1, true);
  };

  const handleNewMatch = () => {
    if (!dict) return;
    if (hasMatchProgress) {
      openConfirmResetDialog({ type: 'new-match' });
      return;
    }
    startRound(dict, 1, true);
  };

  const handleNextRound = () => {
    if (!dict) return;
    startRound(dict, roundNumber + 1, false);
  };

  const isWordEntryActive =
    (mode === 'single' && phase === 'thinking') ||
    (mode === 'two-player' && phase === 'declaring');

  const usedIndexSet = useMemo(() => new Set(selectedIndices), [selectedIndices]);

  const handleRackTileClick = (boardIndex: number) => {
    if (!isWordEntryActive) return;
    if (selectedIndicesRef.current.includes(boardIndex)) return;
    clearMissingLetterWarning(false);
    playTileSelect();
    updateSelectedIndices((prev) => (prev.includes(boardIndex) ? prev : [...prev, boardIndex]));
  };

  const handleRemoveSlotAt = (slotPosition: number) => {
    if (!isWordEntryActive) return;
    clearMissingLetterWarning(true);
    playTileRemove();
    updateSelectedIndices((prev) => prev.filter((_, idx) => idx !== slotPosition));
  };

  const handleBackspace = useCallback(() => {
    clearMissingLetterWarning(true);
    if (selectedIndicesRef.current.length === 0) return;
    playTileRemove();
    updateSelectedIndices((prev) => prev.slice(0, -1));
  }, [clearMissingLetterWarning, updateSelectedIndices]);

  const handleClearWord = useCallback(() => {
    clearMissingLetterWarning(true);
    if (selectedIndicesRef.current.length === 0) return;
    playTileRemove();
    updateSelectedIndices([]);
  }, [clearMissingLetterWarning, updateSelectedIndices]);

  const handleShuffleRack = () => {
    setDisplayOrder((prev) => {
      const copy = [...prev];
      for (let i = copy.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = copy[i];
        copy[i] = copy[j];
        copy[j] = tmp;
      }
      return copy;
    });
  };

  const handleLockTwoPlayerWord = useCallback(
    (wordToLock: string) => {
      if (!dict || !board) return;
      clearMissingLetterWarning(true);
      const secondPlayer: PlayerSide = priorityPlayer === 'blue' ? 'red' : 'blue';

      if (activeDeclarer === priorityPlayer && firstLockedWord === null) {
        setFirstLockedWord(wordToLock);
        updateSelectedIndices([]);
        setActiveDeclarer(secondPlayer);
        return;
      }

      const firstWord = firstLockedWord ?? '';
      const blueWord = priorityPlayer === 'blue' ? firstWord : wordToLock;
      const redWord = priorityPlayer === 'red' ? firstWord : wordToLock;

      const result = evaluateTwoPlayerRound(blueWord, redWord, board, dict, priorityPlayer);
      setBlueEval(result.blue);
      setRedEval(result.red);
      setBlueScore((prev) => prev + result.blue.totalPoints);
      setRedScore((prev) => prev + result.red.totalPoints);
      updateSelectedIndices([]);
      setPhase('reveal');

      if (result.blue.status === 'valid' || result.red.status === 'valid') {
        playValidWord(result.blue.maxWordBonus > 0 || result.red.maxWordBonus > 0);
      } else {
        playInvalidWord();
      }
      if (revealAudioTimerRef.current !== null) {
        window.clearTimeout(revealAudioTimerRef.current);
      }
      revealAudioTimerRef.current = window.setTimeout(() => {
        revealAudioTimerRef.current = null;
        playComputerReveal();
      }, 220);
    },
    [
      dict,
      board,
      priorityPlayer,
      activeDeclarer,
      firstLockedWord,
      clearMissingLetterWarning,
      updateSelectedIndices,
    ]
  );

  // Keyboard support for СТОП (Space/Enter) and Cyrillic-only word typing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const openDialog = document.querySelector('dialog[open]');
      if (openDialog) {
        if (
          openDialog.id === 'keyboard-layout-dialog' &&
          isWordEntryActive &&
          classifyLetterKey(e.key)?.kind === 'cyrillic'
        ) {
          (openDialog as HTMLDialogElement).close();
        } else {
          return;
        }
      }

      if (phase === 'drawing') {
        if (e.code === 'Space' || e.key === 'Enter') {
          e.preventDefault();
          handleStopOneLetter();
        }
        return;
      }

      if (!isWordEntryActive || !board) return;

      if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackspace();
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        handleClearWord();
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        if (
          lastRejectedKeyTimeRef.current > 0 &&
          performance.now() - lastRejectedKeyTimeRef.current < 900
        ) {
          lastRejectedKeyTimeRef.current = 0;
          triggerMissingLetterWarning(
            lastRejectedMessageRef.current || 'Нема слова',
            false
          );
          return;
        }
        clearMissingLetterWarning(true);
        const currentIndices = selectedIndicesRef.current;
        const builtWord = currentIndices.map((idx) => board.letters[idx]).join('');
        if (mode === 'single') {
          if (currentIndices.length > 0) {
            finishSinglePlayerRound(builtWord);
          }
        } else {
          handleLockTwoPlayerWord(builtWord);
        }
        return;
      }

      const cls = classifyLetterKey(e.key);
      if (!cls) return;

      if (cls.kind === 'non-cyrillic') {
        e.preventDefault();
        if (keyboardDialogRef.current && !keyboardDialogRef.current.open) {
          keyboardDialogRef.current.showModal();
        }
        return;
      }

      const letter = cls.letter;

      const findUnusedIndex = (target: CyrillicLetter): number => {
        const usedSet = new Set(selectedIndicesRef.current);
        for (const idx of displayOrder) {
          if (!usedSet.has(idx) && board.letters[idx] === target) {
            return idx;
          }
        }
        return -1;
      };

      const directIdx = findUnusedIndex(letter);
      if (directIdx !== -1) {
        e.preventDefault();
        clearMissingLetterWarning(false);
        playTileSelect();
        updateSelectedIndices((prev) => [...prev, directIdx]);
        return;
      }

      e.preventDefault();
      const shortMsg = `Нема слова „${letter}“`;
      lastRejectedMessageRef.current = shortMsg;
      triggerMissingLetterWarning(shortMsg);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    phase,
    isWordEntryActive,
    board,
    mode,
    displayOrder,
    handleStopOneLetter,
    handleBackspace,
    handleClearWord,
    finishSinglePlayerRound,
    handleLockTwoPlayerWord,
    updateSelectedIndices,
    clearMissingLetterWarning,
    triggerMissingLetterWarning,
  ]);

  if (loadError) {
    return (
      <main className="app-shell">
        <div className="loading-card">
          <h1>Грешка при покретању</h1>
          <p>{loadError}</p>
        </div>
      </main>
    );
  }

  if (!dict || !board) {
    return (
      <main className="app-shell">
        <div className="loading-card" role="status" aria-live="polite">
          <h1>Учитавање речника…</h1>
        </div>
      </main>
    );
  }

  const alternativeWords = board.topWords.filter((w) => w !== board.longestWord);
  const isMatchCheckpoint = phase === 'reveal' && roundNumber >= 2 && roundNumber % 2 === 0;

  return (
    <div className="app-shell">
      {/* Broadcast Top Bar */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-tiles" aria-hidden="true">
            <span className="brand-tile">С</span>
            <span className="brand-tile">Л</span>
            <span className="brand-tile">А</span>
          </div>
          <div className="brand-text">
            <span className="brand-title">ТВ СЛАГАЛИЦА</span>
            <span className="brand-subtitle">Игра речи • Српска ћирилица</span>
          </div>
        </div>

        <div className="topbar-controls">
          <div className="mode-switch" role="group" aria-label="Режим игре">
            <button
              type="button"
              className="mode-switch__btn"
              aria-pressed={mode === 'single'}
              onClick={() => handleModeChange('single')}
            >
              <User size={15} aria-hidden="true" />
              <span>1 Играч</span>
            </button>
            <button
              type="button"
              className="mode-switch__btn"
              aria-pressed={mode === 'two-player'}
              onClick={() => handleModeChange('two-player')}
            >
              <Users size={15} aria-hidden="true" />
              <span>2 Играча</span>
            </button>
          </div>

          <button
            type="button"
            className="btn btn-ghost sound-toggle"
            aria-pressed={!soundMuted}
            aria-label={soundMuted ? 'Укључи звук' : 'Искључи звук'}
            onClick={() => setSoundMuted(toggleSoundMuted())}
          >
            {soundMuted ? (
              <VolumeX size={16} aria-hidden="true" />
            ) : (
              <Volume2 size={16} aria-hidden="true" />
            )}
            <span>Звук</span>
          </button>

          <RulesDialog totalWords={dict.totalWords} />

          <button type="button" className="btn btn-ghost" onClick={handleNewMatch}>
            <RotateCcw size={16} aria-hidden="true" />
            <span>Нова партија</span>
          </button>
        </div>
      </header>

      {/* Scoreboard & Studio Clock */}
      <section className="scoreboard" aria-label="Резултат и време">
        <div
          className={`contestant-card contestant-card--blue ${
            (mode === 'two-player' &&
              ((phase === 'drawing' && priorityPlayer === 'blue') ||
                (phase === 'declaring' && activeDeclarer === 'blue')))
              ? 'contestant-card--active'
              : ''
          }`}
        >
          <div className="contestant-info">
            <span className="contestant-label">
              {mode === 'single' ? 'Такмичар' : 'Плави такмичар'}
            </span>
            <span className="contestant-name">{mode === 'single' ? 'Ви (Плави)' : 'Плави'}</span>
          </div>
          <div className="contestant-score" aria-label="Поени плавог такмичара">
            {blueScore}
          </div>
        </div>

        <div className="round-center-badge">
          <span className="round-label">Рунда {roundNumber}</span>
          <span
            className={`timer-value ${
              phase === 'thinking' && secondsLeft <= 5
                ? 'timer-value--urgent'
                : phase === 'thinking' && secondsLeft <= 15
                ? 'timer-value--warn'
                : ''
            }`}
            aria-live={phase === 'thinking' && secondsLeft <= 10 ? 'polite' : 'off'}
          >
            {phase === 'drawing'
              ? `${stoppedCount}/12`
              : phase === 'thinking'
              ? `${secondsLeft}с`
              : phase === 'declaring'
              ? 'УНОС'
              : 'КРАЈ'}
          </span>
        </div>

        {mode === 'two-player' ? (
          <div
            className={`contestant-card contestant-card--red ${
              (phase === 'drawing' && priorityPlayer === 'red') ||
              (phase === 'declaring' && activeDeclarer === 'red')
                ? 'contestant-card--active'
                : ''
            }`}
          >
            <div className="contestant-info">
              <span className="contestant-label">Црвени такмичар</span>
              <span className="contestant-name">Црвени</span>
            </div>
            <div className="contestant-score" aria-label="Поени црвеног такмичара">
              {redScore}
            </div>
          </div>
        ) : (
          <div className="contestant-card contestant-card--computer">
            <div className="contestant-info">
              <span className="contestant-name">Компјутер</span>
            </div>
            <div className="contestant-score" aria-label="Поени компјутера">
              {computerScore}
            </div>
          </div>
        )}
      </section>

      {/* Main Studio Board */}
      <main className="studio-board">
        {isWordEntryActive && (
          <div className="stage-banner">
            <button
              type="button"
              className="btn btn-ghost"
              onClick={handleShuffleRack}
            >
              <Shuffle size={15} aria-hidden="true" />
              <span>Промешај приказ</span>
            </button>
          </div>
        )}

        {/* 12 Cyrillic Letter Tiles */}
        <div className="letter-rack" role="group" aria-label="Понуђена ћирилична слова">
          {displayOrder.map((boardIdx, slotPos) => {
            if (phase === 'drawing') {
              if (slotPos < stoppedCount) {
                return (
                  <button
                    key={slotPos}
                    type="button"
                    className="letter-tile letter-tile--locked"
                    disabled
                  >
                    {board.letters[boardIdx]}
                  </button>
                );
              }
              if (slotPos === stoppedCount) {
                return (
                  <button
                    key={slotPos}
                    type="button"
                    className="letter-tile letter-tile--spinning"
                    onClick={handleStopOneLetter}
                    aria-label="Заустави тренутно слово"
                  >
                    {AZBUKA[spinIndex]}
                  </button>
                );
              }
              return (
                <button
                  key={slotPos}
                  type="button"
                  className="letter-tile letter-tile--empty"
                  disabled
                  aria-label={`Поље ${slotPos + 1} чека избор`}
                >
                  •
                </button>
              );
            }

            const isUsed = isWordEntryActive && usedIndexSet.has(boardIdx);
            const letter = board.letters[boardIdx];

            return (
              <button
                key={boardIdx}
                type="button"
                className={`letter-tile ${isUsed ? 'letter-tile--used' : ''} ${
                  !isWordEntryActive ? 'letter-tile--locked' : ''
                }`}
                onClick={() => handleRackTileClick(boardIdx)}
                disabled={!isWordEntryActive || isUsed}
                aria-label={`Слово ${letter}${isUsed ? ' (искоришћено)' : ''}`}
              >
                {letter}
              </button>
            );
          })}
        </div>

        {/* Countdown Progress Bar during Thinking */}
        {phase === 'thinking' && (
          <div className="timer-track" aria-hidden="true">
            <div
              className={`timer-fill ${secondsLeft <= 10 ? 'timer-fill--urgent' : ''}`}
              style={{ inlineSize: `${(secondsLeft / ROUND_TIME_SECONDS) * 100}%` }}
            />
          </div>
        )}

        {/* PHASE 1 CONTROLS: СТОП */}
        {phase === 'drawing' && (
          <div className="action-row">
            <button
              type="button"
              className="btn btn-gold btn-stop"
              onClick={handleStopOneLetter}
              disabled={autoStopping}
            >
              <Square size={18} fill="currentColor" aria-hidden="true" />
              <span>СТОП</span>
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setAutoStopping(true)}
              disabled={autoStopping}
            >
              <FastForward size={17} aria-hidden="true" />
              <span>Ауто-стоп</span>
            </button>
            {voiceState !== 'unsupported' && (
              <button
                type="button"
                className={`btn btn-ghost mic-toggle ${
                  voiceState === 'listening' ? 'mic-toggle--listening' : ''
                } ${
                  voiceState === 'denied' || voiceState === 'error' ? 'mic-toggle--off' : ''
                }`}
                aria-pressed={voiceEnabled}
                aria-label={
                  voiceState === 'denied' || voiceState === 'error'
                    ? 'Микрофон није доступан'
                    : voiceEnabled && voiceState === 'listening'
                    ? 'Гласовни СТОП укључен'
                    : 'Гласовни СТОП искључен'
                }
                onClick={handleToggleVoice}
              >
                {voiceEnabled && voiceState !== 'denied' && voiceState !== 'error' ? (
                  <Mic size={18} aria-hidden="true" />
                ) : (
                  <MicOff size={18} aria-hidden="true" />
                )}
              </button>
            )}
          </div>
        )}

        {/* PHASE 2A (2-Player Thinking Studio Mode) */}
        {mode === 'two-player' && phase === 'thinking' && (
          <div className="two-player-studio-box">
            <button
              type="button"
              className="btn btn-gold"
              onClick={beginTwoPlayerDeclaring}
            >
              <Play size={17} aria-hidden="true" />
              <span>Пријава речи</span>
            </button>
          </div>
        )}

        {/* WORD BUILDER (1-Player Thinking OR 2-Player Declaring) */}
        {isWordEntryActive && (
          <div
            className={`word-builder ${
              mode === 'two-player'
                ? activeDeclarer === 'blue'
                  ? 'word-builder--blue'
                  : 'word-builder--red'
                : 'word-builder--blue'
            }`}
          >
            <div className="word-builder__top">
              <div className="action-group">
                {mode === 'two-player' && (
                  <span className="word-builder__label">
                    {activeDeclarer === 'blue' ? 'Плави' : 'Црвени'}
                  </span>
                )}
                {mode === 'two-player' && firstLockedWord !== null && (
                  <span className="locked-pill">
                    <CheckCircle2 size={14} aria-hidden="true" />
                    <span>
                      {priorityPlayer === 'blue' ? 'Плави' : 'Црвени'} је закључао реч
                    </span>
                  </span>
                )}
              </div>

              <div className="action-group">
                {mode === 'two-player' && (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setSecretInput((s) => !s)}
                  >
                    {secretInput ? (
                      <>
                        <Eye size={15} aria-hidden="true" />
                        <span>Прикажи унос</span>
                      </>
                    ) : (
                      <>
                        <EyeOff size={15} aria-hidden="true" />
                        <span>Тајни унос</span>
                      </>
                    )}
                  </button>
                )}
                <span className="word-builder__counter">
                  {selectedIndices.length} слова • {selectedIndices.length * 2} поена
                </span>
              </div>
            </div>

            <div
              className={`word-slots ${shakeWordSlots ? 'word-slots--shake' : ''}`}
              role="group"
              aria-label="Састављена реч"
            >
              {selectedIndices.map((boardIdx, slotPos) => {
                const ch = board.letters[boardIdx];
                const shown = mode === 'two-player' && secretInput ? '•' : ch;
                return (
                  <button
                    key={`${boardIdx}-${slotPos}`}
                    type="button"
                    className="word-slot-tile"
                    onClick={() => handleRemoveSlotAt(slotPos)}
                    aria-label={
                      mode === 'two-player' && secretInput
                        ? `Скривено слово ${slotPos + 1}, уклони`
                        : `Уклони слово ${ch}`
                    }
                  >
                    {shown}
                  </button>
                );
              })}
            </div>

            {missingLetterWarning && (
              <div className="word-builder__warning" role="alert">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>{missingLetterWarning}</span>
              </div>
            )}

            <div className="action-row action-row--spread">
              <div className="action-group">
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={handleBackspace}
                  disabled={selectedIndices.length === 0}
                >
                  <Delete size={16} aria-hidden="true" />
                  <span>Обриши слово</span>
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={handleClearWord}
                  disabled={selectedIndices.length === 0}
                >
                  <span>Очисти све</span>
                </button>
              </div>

              {mode === 'single' ? (
                <button
                  type="button"
                  className="btn btn-gold"
                  onClick={() => finishSinglePlayerRound(currentBuiltWord)}
                >
                  <CheckCircle2 size={17} aria-hidden="true" />
                  <span>
                    {selectedIndices.length > 0 ? 'Потврди реч' : 'Заврши без речи'}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  className={`btn ${activeDeclarer === 'blue' ? 'btn-blue' : 'btn-red'}`}
                  onClick={() => handleLockTwoPlayerWord(currentBuiltWord)}
                >
                  <CheckCircle2 size={17} aria-hidden="true" />
                  <span>
                    {selectedIndices.length > 0
                      ? `Закључај реч (${activeDeclarer === 'blue' ? 'Плави' : 'Црвени'})`
                      : `Немам реч (${activeDeclarer === 'blue' ? 'Плави' : 'Црвени'})`}
                  </span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* PHASE 3: REVEAL & COMPUTER'S LONGEST WORD */}
        {phase === 'reveal' && (
          <section className="results-section" aria-label="Резултат рунде">
            <div className="eval-grid">
              {blueEval && (
                <EvaluationCard
                  label={mode === 'single' ? 'Ваша пријављена реч' : 'Плави такмичар'}
                  side="blue"
                  evaluation={blueEval}
                />
              )}
              {mode === 'two-player' && redEval && (
                <EvaluationCard
                  label="Црвени такмичар"
                  side="red"
                  evaluation={redEval}
                />
              )}
            </div>

            {/* Computer's Longest Possible Word (Guaranteed >= 10 letters) */}
            <div className="computer-reveal">
              <div className="computer-reveal__header">
                <span className="computer-reveal__title">
                  <Cpu size={18} aria-hidden="true" />
                  <span>Најдужа могућа реч компјутера ({board.longestWord.length} слова)</span>
                </span>
                <span className="status-badge status-badge--valid">
                  <Sparkles size={13} aria-hidden="true" />
                  <span>Максимум: {board.maxLength} слова</span>
                </span>
              </div>

              <div
                className="computer-word-tiles"
                aria-label={`Реч компјутера: ${board.longestWord}`}
              >
                {Array.from(board.longestWord).map((ch, idx) => (
                  <span
                    key={`${ch}-${idx}`}
                    className="computer-tile"
                    style={{ animationDelay: `${idx * 42}ms` }}
                  >
                    {ch}
                  </span>
                ))}
              </div>

              {alternativeWords.length > 0 && (
                <div className="alt-words-box">
                  <span className="alt-words-label">Остале речи</span>
                  <div className="alt-words-list">
                    {alternativeWords.map((w) => (
                      <span key={w} className="alt-word-chip">
                        <span>{w}</span>
                        <small>{w.length}</small>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* 2-Round TV Match Summary Banner */}
            {isMatchCheckpoint && (
              <div className="match-summary">
                <div>
                  <h2 className="match-summary__title">
                    <Trophy
                      size={19}
                      style={{ verticalAlign: 'text-bottom', marginInlineEnd: '0.4rem' }}
                      aria-hidden="true"
                    />
                    {mode === 'two-player'
                      ? blueScore > redScore
                        ? `Победник после ${roundNumber} рунде: Плави такмичар (${blueScore} : ${redScore})!`
                        : redScore > blueScore
                        ? `Победник после ${roundNumber} рунде: Црвени такмичар (${redScore} : ${blueScore})!`
                        : `Нерешено после ${roundNumber} рунде (${blueScore} : ${redScore})!`
                      : `Укупан учинак после ${roundNumber} рунде: ${blueScore} поена`}
                  </h2>
                </div>
                <button type="button" className="btn btn-ghost" onClick={handleNewMatch}>
                  <RotateCcw size={16} aria-hidden="true" />
                  <span>Нова партија (од почетка)</span>
                </button>
              </div>
            )}

            <div className="action-row">
              <button type="button" className="btn btn-gold" onClick={handleNextRound}>
                <Award size={18} aria-hidden="true" />
                <span>Следећа рунда (Рунда {roundNumber + 1})</span>
              </button>
            </div>
          </section>
        )}
      </main>

      <KeyboardLayoutDialog ref={keyboardDialogRef} />

      <dialog
        ref={confirmDialogRef}
        aria-labelledby={confirmTitleId}
        className="confirm-dialog"
        onClose={handleConfirmDialogClose}
      >
        <div className="confirm-dialog__inner">
          <h1 id={confirmTitleId} className="confirm-dialog__title">
            {pendingReset?.type === 'switch-mode'
              ? 'Промена режима игре?'
              : 'Почетак нове партије?'}
          </h1>
          <p className="confirm-dialog__body">
            {pendingReset?.type === 'switch-mode'
              ? 'Тренутна партија је у току. Ако промените режим игре, досадашњи резултат у овој партији биће ресетован.'
              : 'Тренутна партија је у току. Ако покренете нову партију, досадашњи резултат биће ресетован на 0.'}
          </p>
          <form method="dialog" className="confirm-dialog__actions">
            <button
              ref={cancelResetBtnRef}
              type="submit"
              value="cancel"
              className="btn btn-ghost"
              autoFocus
            >
              Настави партију
            </button>
            <button type="submit" value="confirm" className="btn btn-gold">
              Почни испочетка
            </button>
          </form>
        </div>
      </dialog>
    </div>
  );
}

function EvaluationCard({
  label,
  side,
  evaluation,
}: {
  label: string;
  side: PlayerSide;
  evaluation: WordEvaluation;
}) {
  const isValid = evaluation.status === 'valid';
  const bonusParts: string[] = [];
  if (isValid) {
    bonusParts.push(`${evaluation.word.length} × 2 = ${evaluation.basePoints}`);
    if (evaluation.lengthBonus > 0) {
      bonusParts.push(`+${evaluation.lengthBonus} бонус за дужину`);
    }
    if (evaluation.maxWordBonus > 0) {
      bonusParts.push(`+${evaluation.maxWordBonus} макс. дужина`);
    }
  }

  return (
    <article className={`eval-card eval-card--${side}`}>
      <div className="eval-card__header">
        <span className="eval-card__player">{label}</span>
        <div className="eval-card__badges">
          {isValid && evaluation.maxWordBonus > 0 && (
            <span className="status-badge status-badge--gold">
              <Trophy size={13} aria-hidden="true" />
              <span>Максимална дужина!</span>
            </span>
          )}
          <span
            className={`status-badge ${
              isValid ? 'status-badge--valid' : 'status-badge--invalid'
            }`}
          >
            {isValid ? (
              <>
                <CheckCircle2 size={13} aria-hidden="true" />
                <span>Признаје се</span>
              </>
            ) : (
              <>
                <XCircle size={13} aria-hidden="true" />
                <span>Не признаје се</span>
              </>
            )}
          </span>
        </div>
      </div>

      <div className="eval-card__word">
        {evaluation.word ? evaluation.word : '— без речи —'}
      </div>

      {!isValid && <p className="eval-card__msg">{evaluation.message}</p>}

      <div className="eval-card__points">
        <span className="points-breakdown">
          {isValid ? bonusParts.join(' • ') : '0 поена'}
        </span>
        <span className="points-total">+{evaluation.totalPoints} поена</span>
      </div>
    </article>
  );
}
