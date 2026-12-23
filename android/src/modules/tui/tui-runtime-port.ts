// @policy-table
import type { ReactElement } from 'react';

export interface TuiLiveHostItem {
  readonly hostId: string;
  readonly name: string;
  readonly address: string;
  readonly source?: 'saved' | 'bridge' | 'relay';
}

export interface TuiQuickConnectInput {
  readonly name?: string;
  readonly host: string;
  readonly port: number;
  readonly authToken?: string;
  readonly sessionName?: string;
}

export interface TuiLiveSessionItem {
  readonly sessionId: string;
  readonly hostId: string;
  readonly hostName: string;
  readonly title: string;
  readonly status: 'connecting' | 'connected' | 'disconnected' | 'error';
}

export interface TuiQuickActionItem { readonly id: string; readonly label: string; readonly sequence: string; readonly order?: number; }
export interface TuiShortcutActionItem { readonly id: string; readonly label: string; readonly sequence: string; readonly order?: number; readonly row?: string; }

export interface TuiRuntimeSnapshot {
  readonly mode: 'live' | 'mock';
  readonly hosts: readonly TuiLiveHostItem[];
  readonly sessions: readonly TuiLiveSessionItem[];
  readonly activeSessionId: string | null;
  readonly activeHostName: string | null;
  readonly connectionState: 'disconnected' | 'connecting' | 'connected';
  readonly quickActions?: readonly TuiQuickActionItem[];
  readonly shortcutActions?: readonly TuiShortcutActionItem[];
}

export type TuiToolActionId =
  | 'scroll-up'
  | 'scroll-down'
  | 'file-transfer'
  | 'image-paste'
  | 'buffer-sync'
  | 'remote-screenshot'
  | 'schedule'
  | 'shortcut-editor'
  | 'quick-action-editor';

export interface TuiStageRenderInput {
  readonly windowId?: string;
  readonly sessionId: string;
  readonly focused: boolean;
  readonly showLineNumbers: boolean;
  readonly copyMode: boolean;
  readonly showDebugStatus?: boolean;
}

export interface TuiRuntimePort {
  getSnapshot(): TuiRuntimeSnapshot;
  subscribe(listener: () => void): () => void;
  connectHost(hostId: string): void;
  openSessionPicker?(hostId?: string): void;
  quickConnect?(input: TuiQuickConnectInput): void;
  selectSession(sessionId: string, windowId?: string): void;
  closeSession(sessionId: string): void;
  reconnectSession(sessionId: string): void;
  sendInput(sessionId: string, sequence: string): void;
  getDraft?(sessionId: string): string;
  setDraft?(sessionId: string, draft: string): void;
  executeTool?(sessionId: string, toolId: TuiToolActionId): void;
  setImeVisible?(sessionId: string, visible: boolean): void;
  setVisibleLiveSessionIds?(sessionIds: readonly string[]): void;
  readonly renderStage?: (input: TuiStageRenderInput) => ReactElement | null;
}

const STATIC_VT_KEY_MAP: Readonly<Record<string, string>> = Object.freeze({
  Esc: '\x1b',
  '⌫': '\x7f',
  Tab: '\t',
  '↵': '\r',
  '␣': ' ',
  '继续': '继续\r',
  '⇧Tab': '\x1b[Z',
  '⇧↵': '\x1b[13;2u',
  '↑': '\x1b[A',
  '↓': '\x1b[B',
  '→': '\x1b[C',
  '←': '\x1b[D',
  'Ctrl+C': '\x03',
  'Paste': '\x16',
});

export function resolveQuickKeyVtSequence(
  keyLabel: string,
  modifiers: readonly ('ctrl' | 'alt' | 'shift')[] = [],
): string {
const base = STATIC_VT_KEY_MAP[keyLabel] ?? keyLabel;
return (modifiers.length === 0) ? (() => {
    return base;
  })() : (() => {
let seq = base;
((modifiers.includes('ctrl') && seq.length === 1) ? (() => {
    const upper = seq.toUpperCase().charCodeAt(0);
    ((upper >= 65 && upper <= 90) ? (() => {
      seq = String.fromCharCode(upper - 64);
    })() : undefined);
  })() : undefined);
((modifiers.includes('alt') && !seq.startsWith('\x1b')) ? (() => {
    seq = `\x1b${seq}`;
  })() : undefined);
return seq;
})();
}
