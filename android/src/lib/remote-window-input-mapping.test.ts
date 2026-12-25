import { describe, expect, it } from 'vitest';
import {
  buildRemoteWindowBackspaceInputEvents,
  buildRemoteWindowKeyInputEventsFromSequence,
  buildRemoteWindowKeyboardInputEvents,
  buildRemoteWindowTextInputEvents,
} from './remote-window-input-mapping';

describe('remote-window-input-mapping', () => {
  it.each([
    ['maps terminal arrow sequences to remote key down/up events', () => buildRemoteWindowKeyInputEventsFromSequence('\x1b[A'), [ { kind: 'key', phase: 'down', key: 'ArrowUp', code: 'ArrowUp' }, { kind: 'key', phase: 'up', key: 'ArrowUp', code: 'ArrowUp' }, ]],
    ['maps terminal paste sequence to macOS command-v instead of ctrl-v text', () => buildRemoteWindowKeyInputEventsFromSequence('\x16'), [ { kind: 'key', phase: 'down', key: 'v', code: 'KeyV', metaKey: true }, { kind: 'key', phase: 'up', key: 'v', code: 'KeyV', metaKey: true }, ]],
    ['preserves text and follows it with enter when a quick action ends in carriage return', () => buildRemoteWindowKeyInputEventsFromSequence('继续执行\r'), [ { kind: 'key', phase: 'down', key: '继续执行', code: '', text: '继续执行' }, { kind: 'key', phase: 'down', key: 'Enter', code: 'Enter' }, { kind: 'key', phase: 'up', key: 'Enter', code: 'Enter' }, ]],
    ['maps ctrl encoded terminal bytes back to remote modifier key strokes', () => buildRemoteWindowKeyInputEventsFromSequence('\x03'), [ { kind: 'key', phase: 'down', key: 'c', code: 'KeyC', ctrlKey: true }, { kind: 'key', phase: 'up', key: 'c', code: 'KeyC', ctrlKey: true }, ]],
    ['keeps IME committed text as one unicode text event', () => buildRemoteWindowTextInputEvents('中文 input'), [ { kind: 'key', phase: 'down', key: '中文 input', code: '', text: '中文 input' }, ]],
    ['builds repeated backspace strokes for native IME delete events', () => buildRemoteWindowBackspaceInputEvents(2), [ { kind: 'key', phase: 'down', key: 'Backspace', code: 'Backspace' }, { kind: 'key', phase: 'up', key: 'Backspace', code: 'Backspace' }, { kind: 'key', phase: 'down', key: 'Backspace', code: 'Backspace' }, { kind: 'key', phase: 'up', key: 'Backspace', code: 'Backspace' }, ]],
  ])('%s', (_label, actual, expected) => {
    expect(actual()).toEqual(expected);
  });












  it.each(['c', 'v', 'a'])('preserves the remote selection by dispatching command-%s without committed text', key => {
    const code = 'Key' + key.toUpperCase();
    expect(buildRemoteWindowKeyboardInputEvents({
      key,
      code,
      metaKey: true,
    })).toEqual([
      { kind: 'key', phase: 'down', key, code, metaKey: true, altKey: false, ctrlKey: false, shiftKey: false },
      { kind: 'key', phase: 'up', key, code, metaKey: true, altKey: false, ctrlKey: false, shiftKey: false },
    ]);
  });
});
