interface SRAlternative {
  transcript: string;
}

interface SRResult {
  0: SRAlternative;
  isFinal: boolean;
  length: number;
}

interface SRResultList {
  length: number;
  [i: number]: SRResult;
}

interface SREvent {
  resultIndex: number;
  results: SRResultList;
}

interface SRErrorEvent {
  error: string;
}

interface SRInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: SREvent) => void) | null;
  onerror: ((e: SRErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SRCtor = new () => SRInstance;

interface WindowWithSR extends Window {
  SpeechRecognition?: SRCtor;
  webkitSpeechRecognition?: SRCtor;
}

const STOP_WORDS = new Set(['стоп', 'stop', 'штоп', 'štop']);
const STOP_DEBOUNCE_MS = 350;
const RESTART_DELAY_MS = 150;

function getSpeechRecognitionCtor(): SRCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as WindowWithSR;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isVoiceStopSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function countStopTokens(transcript: string): number {
  if (!transcript) return 0;
  const tokens = transcript.toLowerCase().split(/[^\p{L}]+/u);
  let count = 0;
  for (const token of tokens) {
    if (token && STOP_WORDS.has(token)) {
      count++;
    }
  }
  return count;
}

export type VoiceStopState = 'idle' | 'listening' | 'denied' | 'error' | 'unsupported';

export function createVoiceStopListener(opts: {
  onStop: () => void;
  onStateChange: (s: VoiceStopState) => void;
}): { start(): void; stop(): void } {
  let shouldListen = false;
  let rec: SRInstance | null = null;
  let restartTimer: number | null = null;
  let handled: number[] = [];
  let lastStopTime = 0;
  let currentState: VoiceStopState = isVoiceStopSupported() ? 'idle' : 'unsupported';

  const emit = (next: VoiceStopState) => {
    currentState = next;
    opts.onStateChange(next);
  };

  const clearRestartTimer = () => {
    if (restartTimer !== null) {
      window.clearTimeout(restartTimer);
      restartTimer = null;
    }
  };

  const launchInstance = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      shouldListen = false;
      emit('unsupported');
      return;
    }
    if (rec) return;

    const instance = new Ctor();
    instance.lang = 'sr-RS';
    instance.continuous = true;
    instance.interimResults = true;
    instance.maxAlternatives = 1;
    handled = [];
    rec = instance;

    instance.onresult = (e: SREvent) => {
      if (!shouldListen) return;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        if (!result || result.length === 0) continue;
        const c = countStopTokens(result[0].transcript);
        const prev = handled[i] ?? 0;
        if (c > prev) {
          handled[i] = c;
          const delta = c - prev;
          for (let k = 0; k < delta; k++) {
            const now = performance.now();
            if (now - lastStopTime >= STOP_DEBOUNCE_MS) {
              lastStopTime = now;
              opts.onStop();
            }
          }
        }
      }
    };

    instance.onerror = (e: SRErrorEvent) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        shouldListen = false;
        clearRestartTimer();
        emit('denied');
      } else if (e.error === 'network' || e.error === 'audio-capture') {
        shouldListen = false;
        clearRestartTimer();
        emit('error');
      }
      // 'no-speech', 'aborted', and other transient errors are handled by onend restart
    };

    instance.onend = () => {
      if (rec === instance) {
        rec = null;
      }
      if (shouldListen) {
        clearRestartTimer();
        restartTimer = window.setTimeout(() => {
          restartTimer = null;
          if (shouldListen) {
            launchInstance();
          }
        }, RESTART_DELAY_MS);
      } else if (currentState !== 'denied' && currentState !== 'error') {
        emit('idle');
      }
    };

    try {
      instance.start();
      emit('listening');
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'InvalidStateError') {
        return;
      }
      rec = null;
      shouldListen = false;
      emit('error');
    }
  };

  return {
    start() {
      if (!isVoiceStopSupported()) {
        emit('unsupported');
        return;
      }
      shouldListen = true;
      clearRestartTimer();
      if (rec) return;
      launchInstance();
    },
    stop() {
      shouldListen = false;
      clearRestartTimer();
      if (rec) {
        const instance = rec;
        rec = null;
        try {
          instance.abort();
        } catch {
          // Ignore abort errors if already stopped
        }
      }
      if (currentState !== 'denied' && currentState !== 'error') {
        emit('idle');
      }
    },
  };
}
