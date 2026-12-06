/**
 * Single typed UI intent channel for TerminalPage shell surfaces (`client.app_shell`).
 * Replaces ad-hoc `window.dispatchEvent(new CustomEvent('zterm:...'))` DOM side-channels
 * with one explicit entry (`emitTerminalUiIntent`) and one exit (`subscribeTerminalUiIntent`).
 */

export type TerminalUiIntent =
  | {
      kind: 'open-attachment-drawer';
      previewAttachmentId?: string;
    }
  | {
      kind: 'open-file-transfer';
      mode: 'browser' | 'sync';
      remoteCwd: string;
    }
  | {
      kind: 'terminal-page-visibility';
      visible: boolean;
    };

type TerminalUiIntentListener = (intent: TerminalUiIntent) => void;

const listeners = new Set<TerminalUiIntentListener>();

export function emitTerminalUiIntent(intent: TerminalUiIntent): void {
  listeners.forEach((listener) => {
    listener(intent);
  });
}

export function subscribeTerminalUiIntent(listener: TerminalUiIntentListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
