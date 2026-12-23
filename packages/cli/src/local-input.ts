// @policy-table
const PREFIX_BYTE = 0x1d;
const ESCAPE_BYTE = 0x1b;
const PASTE_START_MARKER = Object.freeze([0x1b, 0x5b, 0x32, 0x30, 0x30, 0x7e]);
const PASTE_END_MARKER = Object.freeze([0x1b, 0x5b, 0x32, 0x30, 0x31, 0x7e]);
const PASTE_CANDIDATE_TIMEOUT_MS = 30;

export type LocalInputCommand =
  | 'close'
  | 'scroll-up'
  | 'scroll-down'
  | 'page-up'
  | 'page-down'
  | 'pan-left'
  | 'pan-right'
  | 'follow';

export type LocalInputIntent =
  | { kind: 'remote-input'; data: string }
  | { kind: 'local-command'; command: LocalInputCommand };

export interface LocalInputState {
  prefixPending: boolean;
  pasteActive: boolean;
  pasteIncomplete: boolean;
  stopped: boolean;
}

export interface LocalInputError {
  code: 'input_encoding_invalid' | 'input_closed';
  message: string;
}

export type LocalInputParseResult =
  | {
      kind: 'ok';
      intents: readonly LocalInputIntent[];
      state: LocalInputState;
    }
  | {
      kind: 'failed';
      stage: 'local-input';
      error: LocalInputError;
      intents: readonly LocalInputIntent[];
      state: LocalInputState;
    };

export interface LocalInputTimerOptions {
  setTimer?: (callback: () => void, delayMs: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  onIntents: (
    intents: readonly LocalInputIntent[],
    state: LocalInputState,
  ) => void;
}

export interface LocalInputParser {
  feed(chunk: Uint8Array): LocalInputParseResult;
  finish(): LocalInputParseResult;
  discardPending(): number;
  snapshot(): LocalInputState;
}

const COMMAND_BY_BYTE = new Map<number, LocalInputCommand>([
  [0x6b, 'scroll-up'],
  [0x6a, 'scroll-down'],
  [0x75, 'page-up'],
  [0x64, 'page-down'],
  [0x68, 'pan-left'],
  [0x6c, 'pan-right'],
  [0x66, 'follow'],
]);

function defaultSetTimer(callback: () => void, delayMs: number) {
  return setTimeout(callback, delayMs);
}

function defaultClearTimer(handle: unknown) {
  clearTimeout(handle as ReturnType<typeof setTimeout>);
}

export function createLocalInputParser(options: LocalInputTimerOptions): LocalInputParser {
  const setTimer = options.setTimer || defaultSetTimer;
  const clearTimer = options.clearTimer || defaultClearTimer;
  const decoder = new TextDecoder('utf-8', { fatal: true });

  let intents: LocalInputIntent[] = [];
  let prefixPending = false;
  let pasteActive = false;
  let pasteIncomplete = false;
  let stopped = false;
  let finished = false;
  let failure: LocalInputError | null = null;
  let candidate: number[] = [];
  let candidateMarker: readonly number[] = PASTE_START_MARKER;
  let candidateTimer: unknown = null;
  let candidateGeneration = 0;

  function snapshot(): LocalInputState {
    return {
      prefixPending,
      pasteActive,
      pasteIncomplete,
      stopped,
    };
  }

  function emit(intent: LocalInputIntent) {
return (intent.kind === 'remote-input' && intent.data.length === 0) ? (() => { return; })() : (() => {
const previous = intents[intents.length - 1];
return (intent.kind === 'remote-input' && previous?.kind === 'remote-input') ? (() => {
      intents[intents.length - 1] = {
        kind: 'remote-input',
        data: previous.data + intent.data,
      };
      return;
    })() : (() => {
intents.push(intent);
})();
})();
}

  function emitRemoteText(data: string) {
    ((data) ? (() => { emit({ kind: 'remote-input', data }); })() : undefined);
  }

  function emitRemoteBytes(bytes: readonly number[]) {
    for (const byte of bytes) emitRemoteBytesThroughDecoder(Uint8Array.of(byte));
  }

  function emitRemoteBytesThroughDecoder(bytes: Uint8Array) {
    const decoded = decoder.decode(bytes, { stream: true });
    emitRemoteText(decoded);
  }

  function clearCandidateTimer() {
return (candidateTimer === null) ? (() => { return; })() : (() => {
clearTimer(candidateTimer);
candidateTimer = null;
candidateGeneration += 1;
})();
}

  function clearCandidate(flush: boolean) {
    const pending = candidate;
    candidate = [];
    clearCandidateTimer();
    ((flush && pending.length > 0) ? (() => {
      emitRemoteBytes(pending);
    })() : undefined);
  }

  function beginCandidate(byte: number) {
    candidate = [byte];
    candidateMarker = pasteActive ? PASTE_END_MARKER : PASTE_START_MARKER;
    const generation = ++candidateGeneration;
    candidateTimer = setTimer(() => {
return (generation !== candidateGeneration || candidate.length === 0) ? (() => { return; })() : (() => {
const expiredHandle = candidateTimer;
candidateTimer = null;
candidateGeneration += 1;
((expiredHandle !== null) ? (() => { clearTimer(expiredHandle); })() : undefined);
const expired = candidate;
candidate = [];
emitRemoteBytes(expired);
options.onIntents([...intents], snapshot());
intents = [];
})();
}, PASTE_CANDIDATE_TIMEOUT_MS);
  }

  function enterMarkerState() {
    pasteActive = !pasteActive;
    candidate = [];
    clearCandidateTimer();
  }

  function flushMismatchedCandidate(nextByte: number) {
    const buffered = candidate;
    candidate = [];
    clearCandidateTimer();

    const allBytes = [...buffered, nextByte];
    emitRemoteBytesThroughDecoder(Uint8Array.of(allBytes[0] ?? 0));
    for (let index = 1; index < allBytes.length; index += 1) {
      consumeByte(allBytes[index] ?? 0);
    }
  }

  function consumePrefixSuccessor(byte: number) {
return (byte === 0x71) ? (() => {
      prefixPending = false;
      stopped = true;
      emit({ kind: 'local-command', command: 'close' });
      return;
    })() : (() => {
prefixPending = false;
return (byte === PREFIX_BYTE) ? (() => {
      emitRemoteBytesThroughDecoder(Uint8Array.of(PREFIX_BYTE));
      return;
    })() : (() => {
const command = COMMAND_BY_BYTE.get(byte);
return (command) ? (() => {
      emit({ kind: 'local-command', command });
      return;
    })() : (() => {
emitRemoteBytesThroughDecoder(Uint8Array.of(PREFIX_BYTE));
consumeByte(byte);
})();
})();
})();
}

  function consumeByte(byte: number) {
return (candidate.length > 0) ? (() => {
const expected = candidateMarker[candidate.length];
return (expected === byte) ? (() => {
        candidate.push(byte);
        ((candidate.length === candidateMarker.length) ? (() => {
          enterMarkerState();
        })() : undefined);
        return;
      })() : (() => {
flushMismatchedCandidate(byte);
return;
})();
})() : (prefixPending) ? (() => {
      consumePrefixSuccessor(byte);
      return;
    })() : (byte === ESCAPE_BYTE) ? (() => {
      beginCandidate(byte);
      return;
    })() : (!pasteActive && byte === PREFIX_BYTE) ? (() => {
      prefixPending = true;
      return;
    })() : (() => {
emitRemoteBytesThroughDecoder(Uint8Array.of(byte));
})();
}

  function fail(error: LocalInputError): LocalInputParseResult {
    failure = error;
    clearCandidateTimer();
    const result: LocalInputParseResult = {
      kind: 'failed',
      stage: 'local-input',
      error,
      intents: [...intents],
      state: snapshot(),
    };
    intents = [];
    return result;
  }

  function ok(): LocalInputParseResult {
    const result: LocalInputParseResult = {
      kind: 'ok',
      intents: [...intents],
      state: snapshot(),
    };
    intents = [];
    return result;
  }

  function feed(chunk: Uint8Array): LocalInputParseResult {
return (failure) ? (() => { return fail(failure); })() : (finished || stopped) ? (() => {
      return fail({
        code: 'input_closed',
        message: 'local input parser is already closed',
      });
    })() : (() => {
intents = [];
try {
      __policyT1: for (const byte of chunk) {
        consumeByte(byte);
        for (let __policyOnce5 = (stopped) ? 1 : 0; __policyOnce5-- > 0;) { break __policyT1; }
      }
    } catch (error) {
      for (let __policyOnce6 = (error instanceof TypeError) ? 1 : 0; __policyOnce6-- > 0;) {
        return fail({
          code: 'input_encoding_invalid',
          message: 'remote input is not valid UTF-8',
        });
      }
      throw error;
    }
return ok();
})();
}

  function finish(): LocalInputParseResult {
return (failure) ? (() => { return fail(failure); })() : (finished) ? (() => {
      return fail({
        code: 'input_closed',
        message: 'local input parser is already finished',
      });
    })() : (() => {
intents = [];
((candidate.length > 0) ? (() => {
      const pending = candidate;
      candidate = [];
      clearCandidateTimer();
      emitRemoteBytes(pending);
    })() : undefined);
((prefixPending) ? (() => {
      prefixPending = false;
      emitRemoteBytesThroughDecoder(Uint8Array.of(PREFIX_BYTE));
    })() : undefined);
((pasteActive) ? (() => {
      pasteIncomplete = true;
    })() : undefined);
try {
      const tail = decoder.decode();
      emitRemoteText(tail);
    } catch (error) {
      for (let __policyOnce10 = (error instanceof TypeError) ? 1 : 0; __policyOnce10-- > 0;) {
        finished = true;
        return fail({
          code: 'input_encoding_invalid',
          message: 'remote input ended with an incomplete UTF-8 sequence',
        });
      }
      throw error;
    }
finished = true;
return ok();
})();
}

  function discardPending() {
    let discarded = 0;
    ((prefixPending) ? (() => { discarded += 1; })() : undefined);
    discarded += candidate.length;
    prefixPending = false;
    candidate = [];
    pasteActive = false;
    pasteIncomplete = false;
    clearCandidateTimer();
    intents = [];
    return discarded;
  }

  return {
    feed,
    finish,
    discardPending,
    snapshot,
  };
}
