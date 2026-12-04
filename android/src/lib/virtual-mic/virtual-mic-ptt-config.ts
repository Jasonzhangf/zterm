import type { VirtualMicPttKey } from '@zterm/shared/protocol';

export const VIRTUAL_MIC_PTT_KEY_STORAGE = 'zterm:virtual-mic-ptt-key:v1';
export const VIRTUAL_MIC_PTT_KEY_CHANGE_EVENT = 'zterm-virtual-mic-ptt-key-change';

export const VIRTUAL_MIC_PTT_KEY_OPTIONS: ReadonlyArray<{
  id: VirtualMicPttKey;
  label: string;
  shortLabel: string;
}> = [
  { id: 'fn', label: 'Fn (地球/功能键)', shortLabel: 'Fn' },
  { id: 'right-ctrl', label: '右侧 Ctrl', shortLabel: '右Ctrl' },
  { id: 'right-option', label: '右侧 Option / Alt', shortLabel: '右Opt' },
  { id: 'right-command', label: '右侧 Command', shortLabel: '右Cmd' },
  { id: 'left-ctrl', label: '左侧 Ctrl', shortLabel: '左Ctrl' },
  { id: 'left-option', label: '左侧 Option / Alt', shortLabel: '左Opt' },
  { id: 'f5', label: 'F5', shortLabel: 'F5' },
  { id: 'space', label: 'Space (空格)', shortLabel: 'Space' },
];

export function readStoredVirtualMicPttKey(): VirtualMicPttKey {
  try {
    if (typeof window === 'undefined') {
      return 'fn';
    }
    const raw = window.localStorage.getItem(VIRTUAL_MIC_PTT_KEY_STORAGE);
    if (raw && VIRTUAL_MIC_PTT_KEY_OPTIONS.some((opt) => opt.id === raw)) {
      return raw as VirtualMicPttKey;
    }
  } catch {
    // Ignore storage access failures
  }
  return 'fn';
}

export function writeStoredVirtualMicPttKey(key: VirtualMicPttKey): void {
  try {
    if (typeof window === 'undefined') {
      return;
    }
    window.localStorage.setItem(VIRTUAL_MIC_PTT_KEY_STORAGE, key);
    window.dispatchEvent(new Event(VIRTUAL_MIC_PTT_KEY_CHANGE_EVENT));
  } catch {
    // Ignore storage write failures
  }
}

export function getVirtualMicPttKeyMeta(key: VirtualMicPttKey) {
  return VIRTUAL_MIC_PTT_KEY_OPTIONS.find((opt) => opt.id === key) ?? VIRTUAL_MIC_PTT_KEY_OPTIONS[0];
}
