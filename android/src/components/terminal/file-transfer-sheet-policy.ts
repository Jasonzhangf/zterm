import {
  FILE_BROWSER_ENTRY_OPEN_TABLE,
  FILE_VERIFICATION_FAST_PATH_TABLE,
  FILE_REMOTE_PANEL_STATE_TABLE,
  FILE_LOCAL_PANEL_STATE_TABLE,
} from './file-transfer-sheet-policy.tables.generated';
// @policy-table
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import type { FileEntry } from '../../lib/types';

export type FileEntryOpenIntent =
  | 'enter-directory'
  | 'preview-text'
  | 'unsupported-browser-preview'
  | 'toggle-select';

export type FileEntryOpenDispositionRow = {
  readonly isDirectory: boolean;
  readonly canPreviewText: boolean | undefined;
  readonly browserMode: boolean | undefined;
  readonly intent: FileEntryOpenIntent;
};

export interface FileEntryOpenIntentInput {
  readonly isDirectory: boolean;
  readonly canPreviewText: boolean;
  readonly browserMode: boolean;
}

export interface FileEntryOpenIntentOutput {
  readonly intent: FileEntryOpenIntent;
}

export type FileVerificationFastPathAction =
  | 'noop-inactive'
  | 'abort-missing-daemon-scope'
  | 'download-with-explicit-size'
  | 'navigate-target-remote-path'
  | 'schedule-remote-list-retry'
  | 'download-matched-remote-entry';

export type FileVerificationFastPathRow = {
  readonly isActiveWithTarget: boolean;
  readonly hasDaemonScope: boolean | undefined;
  readonly hasExplicitByteSize: boolean | undefined;
  readonly remotePathAligned: boolean | undefined;
  readonly hasMatchingRemoteFile: boolean | undefined;
  readonly action: FileVerificationFastPathAction;
};

export interface FileVerificationFastPathTarget {
  readonly remotePath: string;
  readonly fileName: string;
  readonly size?: number;
}

export interface FileVerificationFastPathInput {
  readonly open: boolean;
  readonly fastPathTarget: FileVerificationFastPathTarget | null;
  readonly daemonFileScopeId: string;
  readonly currentRemotePath: string;
  readonly remoteEntries: readonly Pick<FileEntry, 'name' | 'type' | 'size'>[];
}

export interface FileVerificationFastPathDownloadSpec {
  readonly fileName: string;
  readonly size: number;
  readonly remoteDir: string;
}

export interface FileVerificationFastPathOutput {
  readonly action: FileVerificationFastPathAction;
  readonly downloadSpec: FileVerificationFastPathDownloadSpec | null;
  readonly retryDelayMs: number;
}

export type FileRemotePanelViewState =
  | 'loading'
  | 'error'
  | 'empty'
  | 'entries';

export type FileRemotePanelStateRow = {
  readonly remoteLoading: boolean;
  readonly hasRemoteError: boolean | undefined;
  readonly hasVisibleEntries: boolean | undefined;
  readonly viewState: FileRemotePanelViewState;
};

export interface FileRemotePanelStateInput {
  readonly remoteLoading: boolean;
  readonly remoteError: string | null | undefined;
  readonly visibleEntryCount: number;
}

export interface FileRemotePanelStateOutput {
  readonly viewState: FileRemotePanelViewState;
  readonly errorText: string;
}

export type FileLocalPanelViewState =
  | 'loading'
  | 'permission-denied'
  | 'list-error'
  | 'empty'
  | 'entries';

export type FileLocalPanelStateRow = {
  readonly localLoading: boolean;
  readonly permissionExplicitlyDenied: boolean | undefined;
  readonly hasLocalListError: boolean | undefined;
  readonly hasVisibleEntries: boolean | undefined;
  readonly viewState: FileLocalPanelViewState;
};

export interface FileLocalPanelStateInput {
  readonly localLoading: boolean;
  readonly localPermissionGranted: boolean | null;
  readonly localPermissionError: string | null;
  readonly localListError: string | null;
  readonly visibleEntryCount: number;
}

export interface FileLocalPanelStateOutput {
  readonly viewState: FileLocalPanelViewState;
  readonly statusMessage: string;
}

interface RawDownloadSpec {
  readonly file_name: string;
  readonly size: number;
  readonly remote_dir: string;
}

function toWireTarget(target: FileVerificationFastPathTarget) {
  return { remote_path: target.remotePath, file_name: target.fileName, size: target.size ?? null };
}

function toWireEntry(entry: Pick<FileEntry, 'name' | 'type' | 'size'>) {
  return { name: entry.name, is_file: entry.type === 'file', size: entry.size };
}

function toDownloadSpec(raw: RawDownloadSpec | null | undefined): FileVerificationFastPathDownloadSpec | null {
  const hasSpec = raw !== null && raw !== undefined;
  const specMap: Record<'true' | 'false', FileVerificationFastPathDownloadSpec | null> = {
    true: { fileName: raw?.file_name ?? '', size: raw?.size ?? 0, remoteDir: raw?.remote_dir ?? '' },
    false: null,
  };
  return specMap[String(hasSpec) as 'true' | 'false'];
}

export const decideFileEntryOpenIntent = function decideFileEntryOpenIntentImpl(
  facts: FileEntryOpenIntentInput,
): FileEntryOpenIntentOutput {
  return evalV3ChipCold('file_entry_open_intent', {
    is_directory: facts.isDirectory,
    can_preview_text: facts.canPreviewText,
    browser_mode: facts.browserMode,
  });
};

export const decideFileVerificationFastPath = function decideFileVerificationFastPathImpl(
  input: FileVerificationFastPathInput,
): FileVerificationFastPathOutput {
  const targetMap: Record<'true' | 'false', ReturnType<typeof toWireTarget> | null> = {
    true: input.fastPathTarget && toWireTarget(input.fastPathTarget),
    false: null,
  };
  const r = evalV3ChipCold<Record<string, unknown>, {
    readonly action: FileVerificationFastPathAction;
    readonly download_spec: RawDownloadSpec | null;
    readonly retry_delay_ms: number;
  }>('file_verification_fast_path', {
    open: input.open,
    fast_path_target: targetMap[String(input.fastPathTarget !== null) as 'true' | 'false'],
    daemon_file_scope_id: input.daemonFileScopeId,
    current_remote_path: input.currentRemotePath,
    remote_entries: Array.from(input.remoteEntries, toWireEntry),
  });
  return { action: r.action, downloadSpec: toDownloadSpec(r.download_spec), retryDelayMs: r.retry_delay_ms };
};

function toRemotePanelReq(i: FileRemotePanelStateInput) {
  return {
    remote_loading: i.remoteLoading,
    remote_error: i.remoteError ?? null,
    visible_entry_count: i.visibleEntryCount,
  };
}

function toLocalPanelReq(i: FileLocalPanelStateInput) {
  return {
    local_loading: i.localLoading,
    local_permission_granted: i.localPermissionGranted,
    local_permission_error: i.localPermissionError,
    local_list_error: i.localListError,
    visible_entry_count: i.visibleEntryCount,
  };
}

function evalPanelView<TView extends string>(
  op: 'remote_panel_state' | 'local_panel_state',
  req: Record<string, unknown>,
  textField: 'error_text' | 'status_message',
): { readonly viewState: TView; readonly text: string } {
  const r = evalV3ChipCold<Record<string, unknown>, Record<string, string>>(op, req);
  return { viewState: r.view_state as TView, text: r[textField] };
}

export function decideFileRemotePanelState(
  input: FileRemotePanelStateInput,
): FileRemotePanelStateOutput {
  const out = evalPanelView<FileRemotePanelViewState>(
    'remote_panel_state',
    toRemotePanelReq(input),
    'error_text',
  );
  return { viewState: out.viewState, errorText: out.text };
}

export function decideFileLocalPanelState(
  input: FileLocalPanelStateInput,
): FileLocalPanelStateOutput {
  const out = evalPanelView<FileLocalPanelViewState>(
    'local_panel_state',
    toLocalPanelReq(input),
    'status_message',
  );
  return { viewState: out.viewState, statusMessage: out.text };
}

export {
  FILE_BROWSER_ENTRY_OPEN_TABLE,
  FILE_VERIFICATION_FAST_PATH_TABLE,
  FILE_REMOTE_PANEL_STATE_TABLE,
  FILE_LOCAL_PANEL_STATE_TABLE,
};
