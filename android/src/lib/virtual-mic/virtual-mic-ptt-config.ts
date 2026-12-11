import { createStorageSchemaTable } from '@zterm/shared';
import type { VirtualMicPttKey } from '@zterm/shared/protocol';

export const VIRTUAL_MIC_PTT_KEY_STORAGE = 'zterm:virtual-mic-ptt-key:v1';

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

const VIRTUAL_MIC_STORAGE_SCHEMA = createStorageSchemaTable({
  pttKey: {
    kind: 'enum',
    key: VIRTUAL_MIC_PTT_KEY_STORAGE,
    fallback: 'fn' as VirtualMicPttKey,
    allowed: VIRTUAL_MIC_PTT_KEY_OPTIONS.map((o) => o.id),
  },
});

export const readStoredVirtualMicPttKey = (): VirtualMicPttKey => VIRTUAL_MIC_STORAGE_SCHEMA.pttKey.read();
export const writeStoredVirtualMicPttKey = (key: VirtualMicPttKey): void => { VIRTUAL_MIC_STORAGE_SCHEMA.pttKey.write(key); };
export const subscribeVirtualMicPttKey = (listener: (next: VirtualMicPttKey) => void): (() => void) =>
  VIRTUAL_MIC_STORAGE_SCHEMA.pttKey.subscribe(listener);

export function getVirtualMicPttKeyMeta(key: VirtualMicPttKey) {
  return VIRTUAL_MIC_PTT_KEY_OPTIONS.find((opt) => opt.id === key) ?? VIRTUAL_MIC_PTT_KEY_OPTIONS[0];
}
