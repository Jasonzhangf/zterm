import { FILE_BROWSER_ENTRY_OPEN_TABLE, FILE_VERIFICATION_FAST_PATH_TABLE, FILE_REMOTE_PANEL_STATE_TABLE, FILE_LOCAL_PANEL_STATE_TABLE } from './file-transfer-sheet-policy.tables.generated';
// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { FileEntry } from '../../lib/types';

// ---------------------------------------------------------------------------
// 1. File Browser Entry Open Disposition (@table:decisions + decideWorkspaceExact)
// ---------------------------------------------------------------------------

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

export function decideFileEntryOpenIntent(
  facts: FileEntryOpenIntentInput,
): FileEntryOpenIntentOutput {
  return {
        intent: decideWorkspaceExact(FILE_BROWSER_ENTRY_OPEN_TABLE, {
          isDirectory: facts.isDirectory,
          canPreviewText: facts.canPreviewText,
          browserMode: facts.browserMode,
        }).intent,
      };
}

// ---------------------------------------------------------------------------
// 2. File Verification Fast-Path Policy (@table:decisions + decideWorkspaceExact)
// ---------------------------------------------------------------------------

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

export function decideFileVerificationFastPath(
  input: FileVerificationFastPathInput,
): FileVerificationFastPathOutput {
  const stage0: {
        readonly input: FileVerificationFastPathInput;
        readonly matchedFileEntry: Pick<FileEntry, 'name' | 'type' | 'size'> | null;
        readonly isActiveWithTarget: boolean;
        readonly hasDaemonScope: boolean;
        readonly hasExplicitByteSize: boolean;
        readonly remotePathAligned: boolean;
        readonly hasMatchingRemoteFile: boolean;
      } = ((input: FileVerificationFastPathInput): {
        readonly input: FileVerificationFastPathInput;
        readonly matchedFileEntry: Pick<FileEntry, 'name' | 'type' | 'size'> | null;
        readonly isActiveWithTarget: boolean;
        readonly hasDaemonScope: boolean;
        readonly hasExplicitByteSize: boolean;
        readonly remotePathAligned: boolean;
        readonly hasMatchingRemoteFile: boolean;
      } => {
        const target = input.fastPathTarget;
        const matchedCandidate = target
          ? input.remoteEntries.find((entry) => entry.name === target.fileName)
          : undefined;
        const matchedFileEntry =
          matchedCandidate && matchedCandidate.type === 'file'
            ? matchedCandidate
            : null;
        return {
          input,
          matchedFileEntry,
          isActiveWithTarget: input.open && target !== null,
          hasDaemonScope: input.daemonFileScopeId.length > 0,
          hasExplicitByteSize: typeof target?.size === 'number',
          remotePathAligned: target ? target.remotePath === input.currentRemotePath : false,
          hasMatchingRemoteFile: matchedFileEntry !== null,
        };
      })(input);
  return ((facts: {
        readonly input: FileVerificationFastPathInput;
        readonly matchedFileEntry: Pick<FileEntry, 'name' | 'type' | 'size'> | null;
        readonly isActiveWithTarget: boolean;
        readonly hasDaemonScope: boolean;
        readonly hasExplicitByteSize: boolean;
        readonly remotePathAligned: boolean;
        readonly hasMatchingRemoteFile: boolean;
      }): FileVerificationFastPathOutput => {
        const row = decideWorkspaceExact(FILE_VERIFICATION_FAST_PATH_TABLE, {
          isActiveWithTarget: facts.isActiveWithTarget,
          hasDaemonScope: facts.hasDaemonScope,
          hasExplicitByteSize: facts.hasExplicitByteSize,
          remotePathAligned: facts.remotePathAligned,
          hasMatchingRemoteFile: facts.hasMatchingRemoteFile,
        });
        const target = facts.input.fastPathTarget;
        const downloadSpec: FileVerificationFastPathDownloadSpec | null = (
          row.action === 'download-with-explicit-size'
          && target
          && typeof target.size === 'number'
        ) ? {
            fileName: target.fileName,
            size: target.size,
            remoteDir: target.remotePath,
          } : (
            row.action === 'download-matched-remote-entry'
            && facts.matchedFileEntry
          ) ? {
              fileName: facts.matchedFileEntry.name,
              size: facts.matchedFileEntry.size,
              remoteDir: facts.input.currentRemotePath,
            } : null;
        return {
          action: row.action,
          downloadSpec,
          retryDelayMs: 350,
        };
      })(stage0);
}

// ---------------------------------------------------------------------------
// 3. File Remote Panel State Projection (@table:decisions + decideWorkspaceExact)
// ---------------------------------------------------------------------------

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

export function decideFileRemotePanelState(
  input: FileRemotePanelStateInput,
): FileRemotePanelStateOutput {
  const stage0: {
        readonly remoteLoading: boolean;
        readonly hasRemoteError: boolean;
        readonly hasVisibleEntries: boolean;
        readonly remoteError: string;
      } = ((input: FileRemotePanelStateInput): {
        readonly remoteLoading: boolean;
        readonly hasRemoteError: boolean;
        readonly hasVisibleEntries: boolean;
        readonly remoteError: string;
      } => ({
        remoteLoading: input.remoteLoading,
        hasRemoteError: Boolean(input.remoteError),
        hasVisibleEntries: input.visibleEntryCount > 0,
        remoteError: input.remoteError || '',
      }))(input);
  return ((facts: {
        readonly remoteLoading: boolean;
        readonly hasRemoteError: boolean;
        readonly hasVisibleEntries: boolean;
        readonly remoteError: string;
      }): FileRemotePanelStateOutput => {
        const row = decideWorkspaceExact(FILE_REMOTE_PANEL_STATE_TABLE, {
          remoteLoading: facts.remoteLoading,
          hasRemoteError: facts.hasRemoteError,
          hasVisibleEntries: facts.hasVisibleEntries,
        });
        return {
          viewState: row.viewState,
          errorText: facts.remoteError
            ? `远程目录读取失败：${facts.remoteError}`
            : '',
        };
      })(stage0);
}

// ---------------------------------------------------------------------------
// 4. File Local Panel State Projection (@table:decisions + decideWorkspaceExact)
// ---------------------------------------------------------------------------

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

export function decideFileLocalPanelState(
  input: FileLocalPanelStateInput,
): FileLocalPanelStateOutput {
  const stage0: {
        readonly input: FileLocalPanelStateInput;
        readonly permissionExplicitlyDenied: boolean;
        readonly hasLocalListError: boolean;
        readonly hasVisibleEntries: boolean;
      } = ((input: FileLocalPanelStateInput): {
        readonly input: FileLocalPanelStateInput;
        readonly permissionExplicitlyDenied: boolean;
        readonly hasLocalListError: boolean;
        readonly hasVisibleEntries: boolean;
      } => ({
        input,
        permissionExplicitlyDenied: input.localPermissionGranted === false,
        hasLocalListError: Boolean(input.localListError),
        hasVisibleEntries: input.visibleEntryCount > 0,
      }))(input);
  return ((facts: {
        readonly input: FileLocalPanelStateInput;
        readonly permissionExplicitlyDenied: boolean;
        readonly hasLocalListError: boolean;
        readonly hasVisibleEntries: boolean;
      }): FileLocalPanelStateOutput => {
        const row = decideWorkspaceExact(FILE_LOCAL_PANEL_STATE_TABLE, {
          localLoading: facts.input.localLoading,
          permissionExplicitlyDenied: facts.permissionExplicitlyDenied,
          hasLocalListError: facts.hasLocalListError,
          hasVisibleEntries: facts.hasVisibleEntries,
        });
        const statusMessageByState: Record<string, string> = {
          loading: '加载中…',
          'permission-denied': facts.input.localPermissionError || '本地文件同步需要先授权存储权限。',
          'list-error': facts.input.localListError || '',
          empty: '空目录',
        };
        const statusMessage = statusMessageByState[row.viewState] ?? '';
        return {
          viewState: row.viewState,
          statusMessage,
        };
      })(stage0);
}

export { FILE_BROWSER_ENTRY_OPEN_TABLE, FILE_VERIFICATION_FAST_PATH_TABLE, FILE_REMOTE_PANEL_STATE_TABLE, FILE_LOCAL_PANEL_STATE_TABLE };
