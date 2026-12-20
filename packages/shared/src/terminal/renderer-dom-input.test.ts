// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { createTerminalDomInputController } from './renderer';

describe('createTerminalDomInputController', () => {
  it('sends CR for mobile IME beforeinput insertText newline payloads', () => {
    const input = document.createElement('textarea');
    const onInput = vi.fn();
    const controller = createTerminalDomInputController({
      input,
      sessionIdRef: { current: 'session-1' },
      onInputRef: { current: onInput },
      focusTerminalRef: { current: vi.fn() },
      cursorKeysAppRef: { current: false },
      normalizeCommittedText: (text) => text.replace(/[\r\n]/g, ' '),
    });

    const event = new Event('beforeinput', { cancelable: true }) as InputEvent;
    Object.defineProperty(event, 'inputType', { value: 'insertText' });
    Object.defineProperty(event, 'data', { value: '\n' });
    controller.handleBeforeInput(event);

    expect(event.defaultPrevented).toBe(true);
    expect(onInput).toHaveBeenCalledWith('session-1', '\r');
  });

  it('sends CR for insertLineBreak and insertParagraph beforeinput events', () => {
    const input = document.createElement('textarea');
    const onInput = vi.fn();
    const controller = createTerminalDomInputController({
      input,
      sessionIdRef: { current: 'session-1' },
      onInputRef: { current: onInput },
      focusTerminalRef: { current: vi.fn() },
      cursorKeysAppRef: { current: false },
      normalizeCommittedText: (text) => text,
    });

    for (const inputType of ['insertLineBreak', 'insertParagraph'] as const) {
      const event = new Event('beforeinput', { cancelable: true }) as InputEvent;
      Object.defineProperty(event, 'inputType', { value: inputType });
      Object.defineProperty(event, 'data', { value: null });
      controller.handleBeforeInput(event);
      expect(event.defaultPrevented).toBe(true);
    }

    expect(onInput).toHaveBeenNthCalledWith(1, 'session-1', '\r');
    expect(onInput).toHaveBeenNthCalledWith(2, 'session-1', '\r');
  });
});
