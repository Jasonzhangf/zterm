import { describe, expect, it } from 'vitest';
import { resolveMacRemoteKeyDownAction } from './useMacRemoteWindowInputHandlers';

describe('resolveMacRemoteKeyDownAction', () => {
  it('passes composing events directly to native IME textarea and refocuses without preventing', () => {
    expect(resolveMacRemoteKeyDownAction({
      isComposing: true,
      isPlainPrintable: true,
      hardwarePassthrough: false,
      isImeInputFocused: true,
    })).toBe('pass-to-ime');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: true,
      isPlainPrintable: false,
      hardwarePassthrough: true,
      isImeInputFocused: false,
    })).toBe('refocus-ime-and-pass');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: true,
      isPlainPrintable: true,
      hardwarePassthrough: false,
      isImeInputFocused: false,
    })).toBe('refocus-ime-and-pass');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: true,
      isPlainPrintable: false,
      hardwarePassthrough: false,
      isImeInputFocused: false,
    })).toBe('refocus-ime-and-pass');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: true,
      isPlainPrintable: true,
      hardwarePassthrough: true,
      isImeInputFocused: false,
    })).toBe('refocus-ime-and-pass');
  });

  it('passes plain printable keys through when the hidden IME textarea holds focus', () => {
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: true,
      hardwarePassthrough: false,
      isImeInputFocused: true,
    })).toBe('pass-to-ime');
  });

  it('refocuses the hidden IME textarea and sends text when plain printable key lands on non-editable surface', () => {
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: true,
      hardwarePassthrough: false,
      isImeInputFocused: false,
    })).toBe('refocus-ime-and-send-text');
  });

  it('sends bare modifiers on focused IME textarea without preventing native IME switching', () => {
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: false,
      hardwarePassthrough: false,
      isImeInputFocused: true,
      isBareModifier: true,
    })).toBe('send-key-without-prevent');
  });

  it('ignores repeated bare modifier keydown events even in hardware mode', () => {
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: false,
      hardwarePassthrough: false,
      isImeInputFocused: true,
      isBareModifier: true,
      isRepeat: true,
    })).toBe('ignore');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: false,
      hardwarePassthrough: true,
      isImeInputFocused: true,
      isBareModifier: true,
      isRepeat: true,
    })).toBe('ignore');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: false,
      hardwarePassthrough: false,
      isImeInputFocused: true,
      isBareModifier: false,
      isRepeat: true,
    })).toBe('prevent-and-send-key');
  });

  it('prevents default AppKit handling and sends control/modifier/hardware keys', () => {
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: false,
      hardwarePassthrough: false,
      isImeInputFocused: true,
      isBareModifier: false,
    })).toBe('prevent-and-send-key');
    expect(resolveMacRemoteKeyDownAction({
      isComposing: false,
      isPlainPrintable: true,
      hardwarePassthrough: true,
      isImeInputFocused: false,
    })).toBe('prevent-and-send-key');
  });
});
