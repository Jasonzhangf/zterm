import { createStorageSchemaTable } from '../fsm/storage-schema-table';
import type { RemoteWindowKeyboardMode } from '../connection/remote-window-protocol';

const REMOTE_WINDOW_KEYBOARD_MODE_STORAGE_TABLE = createStorageSchemaTable({
  mode: {
    kind: 'custom',
    key: 'zterm:remote-window-keyboard-mode:v1',
    fallback: 'auto' as RemoteWindowKeyboardMode,
    parse: (raw): RemoteWindowKeyboardMode => (raw === 'hardware' ? 'hardware' : 'auto'),
    serialize: (val) => (val === 'hardware' ? 'hardware' : 'auto'),
  },
});

export function readRemoteWindowKeyboardMode(): RemoteWindowKeyboardMode {
  return REMOTE_WINDOW_KEYBOARD_MODE_STORAGE_TABLE.mode.read();
}

export function writeRemoteWindowKeyboardMode(mode: RemoteWindowKeyboardMode): void {
  REMOTE_WINDOW_KEYBOARD_MODE_STORAGE_TABLE.mode.write(mode);
}
