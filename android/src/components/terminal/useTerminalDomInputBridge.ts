// @policy-table
import { useEffect, type MutableRefObject, type RefObject } from 'react';
import { createTerminalDomInputController } from '@zterm/shared';
import { normalizeTerminalCommittedText } from '../../lib/terminal-input-normalization';

export interface UseTerminalDomInputBridgeOptions {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  active: boolean;
  allowDomFocus: boolean;
  domInputOffscreen: boolean;
  focusNonce: number;
  sessionIdRef: MutableRefObject<string | null>;
  onInputRef: MutableRefObject<((sessionId: string, data: string) => void) | undefined>;
  focusTerminal: () => void;
  focusTerminalRef: MutableRefObject<() => void>;
  cursorKeysAppRef: MutableRefObject<boolean>;
}

/**
 * Single owner for the hidden DOM textarea focus/visibility styling,
 * IME/keyboard event controller attachment, and focusNonce activation.
 */
export function useTerminalDomInputBridge({
  inputRef,
  active,
  allowDomFocus,
  domInputOffscreen,
  focusNonce,
  sessionIdRef,
  onInputRef,
  focusTerminal,
  focusTerminalRef,
  cursorKeysAppRef,
}: UseTerminalDomInputBridgeOptions): void {
  useEffect(() => {
const input = inputRef.current;
return (!input) ? (() => {
      return;
    })() : (() => {
input.disabled = !allowDomFocus;
input.readOnly = !allowDomFocus;
input.tabIndex = allowDomFocus ? 0 : -1;
input.style.pointerEvents =
      allowDomFocus && !domInputOffscreen ? 'auto' : 'none';
input.style.opacity = domInputOffscreen ? '0' : '0.01';
input.style.width = domInputOffscreen ? '1px' : '140px';
input.style.height = domInputOffscreen ? '1px' : '36px';
input.style.left = domInputOffscreen ? '-9999px' : '50%';
input.style.bottom = domInputOffscreen ? 'auto' : '12px';
input.style.top = domInputOffscreen ? '0' : 'auto';
input.style.transform = domInputOffscreen ? 'none' : 'translateX(-50%)';
((!allowDomFocus) ? (() => {
      input.blur();
    })() : undefined);
})();
}, [allowDomFocus, domInputOffscreen, inputRef]);

  useEffect(() => {
const input = inputRef.current;
return (!input || !allowDomFocus) ? (() => {
      return;
    })() : (() => {
const domInputController = createTerminalDomInputController({
      input,
      sessionIdRef,
      onInputRef,
      focusTerminalRef,
      cursorKeysAppRef,
      normalizeCommittedText: normalizeTerminalCommittedText,
    });
input.addEventListener(
      'compositionstart',
      domInputController.handleCompositionStart,
    );
input.addEventListener(
      'compositionend',
      domInputController.handleCompositionEnd,
    );
input.addEventListener('beforeinput', domInputController.handleBeforeInput);
input.addEventListener('input', domInputController.handleInput);
input.addEventListener('change', domInputController.handleChange);
input.addEventListener('keydown', domInputController.handleKeyDown);
return () => {
      domInputController.clearScheduledFlush();
      input.removeEventListener(
        'compositionstart',
        domInputController.handleCompositionStart,
      );
      input.removeEventListener(
        'compositionend',
        domInputController.handleCompositionEnd,
      );
      input.removeEventListener(
        'beforeinput',
        domInputController.handleBeforeInput,
      );
      input.removeEventListener('input', domInputController.handleInput);
      input.removeEventListener('change', domInputController.handleChange);
      input.removeEventListener('keydown', domInputController.handleKeyDown);
    };
})();
}, [allowDomFocus, cursorKeysAppRef, focusTerminalRef, inputRef, onInputRef, sessionIdRef]);

  useEffect(() => {
return (!active || !allowDomFocus) ? (() => {
      return;
    })() : (() => {
focusTerminal();
})();
}, [active, allowDomFocus, focusNonce, focusTerminal]);
}
