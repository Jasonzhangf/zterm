// @policy-table
import { StringDecoder } from 'node:string_decoder';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

export class PromptCancelledError extends Error {
  constructor(readonly stage: string) {
    super(`${stage} input cancelled`);
    this.name = 'PromptCancelledError';
  }
}

export class PromptUnsupportedError extends Error {
  readonly code = 'tty_required';

  constructor() {
    super('hidden password input requires a TTY');
    this.name = 'PromptUnsupportedError';
  }
}

export interface PromptChoice<T> {
  label: string;
  value: T;
}

export interface PromptPort {
  text(message: string): Promise<string>;
  password(message: string): Promise<string>;
  select<T>(message: string, choices: readonly PromptChoice<T>[]): Promise<T>;
  confirm(message: string): Promise<boolean>;
}

export interface NodePromptOptions {
  input: Readable;
  output: Writable;
  signal?: AbortSignal;
}

export function createNodePrompts(
  options: NodePromptOptions = { input: process.stdin, output: process.stdout },
): PromptPort {
  return new NodePromptHandler(options.input, options.output, options.signal);
}

class NodePromptHandler implements PromptPort {
  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly signal?: AbortSignal,
  ) {}

  text(message: string): Promise<string> {
    return this.askLine(message);
  }

  password(message: string): Promise<string> {
return (!isTty(this.input)) ? (() => {
      return Promise.reject(new PromptUnsupportedError());
    })() : (this.signal?.aborted) ? (() => {
      return Promise.reject(new PromptCancelledError('password'));
    })() : (() => {
const tty = this.input;
this.output.write(message);
const wasRaw = tty.isRaw === true;
try {
      tty.setRawMode(true);
    } catch {
      return Promise.reject(new PromptUnsupportedError());
    }
const decoder = new StringDecoder('utf8');
let value = '';
return new Promise<string>((resolve, reject) => {
const wasPaused = this.input.isPaused();
let settled = false;
const finish = (error?: Error) => {
return (settled) ? (() => { return; })() : (() => {
settled = true;
this.input.removeListener('data', onData);
this.input.removeListener('end', onEnd);
this.signal?.removeEventListener('abort', onAbort);
try {
          tty.setRawMode(wasRaw);
        } catch {
          // The password promise still settles after a failed terminal restore.
        }
((wasPaused) ? (() => { this.input.pause(); })() : undefined);
this.output.write('\n');
((error) ? (() => { reject(error); })() : (() => { resolve(value); })());
})();
};
const onAbort = () => finish(new PromptCancelledError('password'));
const onData = (chunk: Buffer | string) => {
        const text = typeof chunk === 'string'
          ? chunk
          : decoder.write(chunk);
        __policyT1: for (const character of text) {
          for (let __policyOnce3 = (character === '\r' || character === '\n') ? 1 : 0; __policyOnce3-- > 0;) {
            finish();
            return;
          }
          for (let __policyOnce4 = (character === '\u0003' || character === '\u0004') ? 1 : 0; __policyOnce4-- > 0;) {
            finish(new PromptCancelledError('password'));
            return;
          }
          for (let __policyOnce5 = (character === '\u0008' || character === '\u007f') ? 1 : 0; __policyOnce5-- > 0;) {
            value = Array.from(value).slice(0, -1).join('');
            continue __policyT1;
          }
          ((character >= ' ') ? (() => {
            value += character;
          })() : undefined);
        }
      };
const onEnd = () => finish(new PromptCancelledError('password'));
this.input.on('data', onData);
this.input.once('end', onEnd);
this.signal?.addEventListener('abort', onAbort, { once: true });
return (this.signal?.aborted) ? (() => {
        onAbort();
        return;
      })() : (() => {
this.input.resume();
})();
});
})();
}

  async select<T>(message: string, choices: readonly PromptChoice<T>[]): Promise<T> {
    this.output.write(`${message}\n`);
    for (let index = 0; index < choices.length; index += 1) {
      this.output.write(`  ${index + 1}. ${choices[index].label}\n`);
    }
    while (true) {
      const answer = await this.askLine(`选择 [1-${choices.length}]: `);
      const index = Number(answer.trim());
      for (let __policyOnce7 = (Number.isSafeInteger(index) && index >= 1 && index <= choices.length) ? 1 : 0; __policyOnce7-- > 0;) {
        return choices[index - 1].value;
      }
      this.output.write('请输入列表中的编号。\n');
    }
  }

  async confirm(message: string): Promise<boolean> {
    while (true) {
      const answer = (await this.askLine(`${message} [y/N]: `)).trim().toLowerCase();
      for (let __policyOnce8 = (answer === 'y' || answer === 'yes') ? 1 : 0; __policyOnce8-- > 0;) { return true; }
      for (let __policyOnce9 = (answer === '' || answer === 'n' || answer === 'no') ? 1 : 0; __policyOnce9-- > 0;) { return false; }
      this.output.write('请输入 y 确认，或输入 N 取消。\n');
    }
  }

  private askLine(message: string): Promise<string> {
return (this.signal?.aborted) ? (() => {
      return Promise.reject(new PromptCancelledError('text'));
    })() : (() => {
return new Promise<string>((resolve, reject) => {
const interface_ = createInterface({
        input: this.input,
        output: this.output,
        terminal: isTty(this.input),
      });
let settled = false;
const settle = (action: () => void) => {
return (settled) ? (() => { return; })() : (() => {
settled = true;
interface_.removeListener('SIGINT', onSignal);
interface_.removeListener('close', onClose);
this.signal?.removeEventListener('abort', onAbort);
interface_.close();
action();
})();
};
const onSignal = () => settle(() => reject(new PromptCancelledError('text')));
const onAbort = () => settle(() => reject(new PromptCancelledError('text')));
const onClose = () => {
        ((!settled) ? (() => { settle(() => reject(new PromptCancelledError('text'))); })() : undefined);
      };
interface_.once('SIGINT', onSignal);
interface_.once('close', onClose);
this.signal?.addEventListener('abort', onAbort, { once: true });
return (this.signal?.aborted) ? (() => {
        onAbort();
        return;
      })() : (() => {
interface_.question(message, (answer) => {
return (answer.includes('\u0003') || answer.includes('\u0004')) ? (() => {
          settle(() => reject(new PromptCancelledError('text')));
          return;
        })() : (() => {
settle(() => resolve(answer));
})();
});
})();
});
})();
}
}

function isTty(stream: Readable): stream is Readable & {
  isTTY: true;
  isRaw?: boolean;
  setRawMode(value: boolean): unknown;
} {
  return Boolean(
    'isTTY' in stream
    && (stream as { isTTY?: unknown }).isTTY === true
    && typeof (stream as { setRawMode?: unknown }).setRawMode === 'function',
  );
}
