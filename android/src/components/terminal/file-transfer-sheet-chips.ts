import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';
import type { FileEntry } from '../../lib/types';

// ---------------------------------------------------------------------------
// 1. File Browser Entry Open Disposition (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type FileEntryOpenIntent =
  | 'enter-directory'
  | 'preview-text'
  | 'unsupported-browser-preview'
  | 'toggle-select';

type FileEntryOpenDispositionRow = {
  readonly isDirectory: boolean;
  readonly canPreviewText: boolean | undefined;
  readonly browserMode: boolean | undefined;
  readonly intent: FileEntryOpenIntent;
};

// @table:decisions module=file_transfer_sheet_chips object=FileBrowserEntryOpenDisposition
export const FILE_BROWSER_ENTRY_OPEN_TABLE: readonly FileEntryOpenDispositionRow[] = [
  {
    isDirectory: true,
    canPreviewText: undefined,
    browserMode: undefined,
    intent: 'enter-directory',
  },
  {
    isDirectory: false,
    canPreviewText: true,
    browserMode: undefined,
    intent: 'preview-text',
  },
  {
    isDirectory: false,
    canPreviewText: false,
    browserMode: true,
    intent: 'unsupported-browser-preview',
  },
  {
    isDirectory: false,
    canPreviewText: false,
    browserMode: false,
    intent: 'toggle-select',
  },
];

export interface FileEntryOpenIntentInput {
  readonly isDirectory: boolean;
  readonly canPreviewText: boolean;
  readonly browserMode: boolean;
}

export interface FileEntryOpenIntentOutput {
  readonly intent: FileEntryOpenIntent;
}

export const FILE_ENTRY_OPEN_INTENT_CHIPS: CompositeChip<
  undefined,
  FileEntryOpenIntentInput,
  FileEntryOpenIntentOutput
> = bindTypedChips(
  'file_sheet.entry_open_intent.chips',
  'file_entry_open_context',
  'file_entry_open_disposition',
  [
    chip<
      undefined,
      FileEntryOpenIntentInput,
      FileEntryOpenIntentInput
    >(
      'normalize_file_entry_open_context',
      'file_entry_open_context',
      'normalized_file_entry_open_facts',
      'Pure',
      (_ctx, input) => input,
    ),
    chip<
      undefined,
      FileEntryOpenIntentInput,
      FileEntryOpenIntentOutput
    >(
      'decide_file_entry_open_disposition',
      'normalized_file_entry_open_facts',
      'file_entry_open_disposition',
      'Pure',
      (_ctx, facts) => ({
        intent: decideRow(
          FILE_BROWSER_ENTRY_OPEN_TABLE,
          (row) =>
            row.isDirectory === facts.isDirectory
            && (
              row.canPreviewText === undefined
              || row.canPreviewText === facts.canPreviewText
            )
            && (
              row.browserMode === undefined
              || row.browserMode === facts.browserMode
            ),
        ).intent,
      }),
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. File Verification Fast-Path Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type FileVerificationFastPathAction =
  | 'noop-inactive'
  | 'abort-missing-daemon-scope'
  | 'download-with-explicit-size'
  | 'navigate-target-remote-path'
  | 'schedule-remote-list-retry'
  | 'download-matched-remote-entry';

type FileVerificationFastPathRow = {
  readonly isActiveWithTarget: boolean;
  readonly hasDaemonScope: boolean | undefined;
  readonly hasExplicitByteSize: boolean | undefined;
  readonly remotePathAligned: boolean | undefined;
  readonly hasMatchingRemoteFile: boolean | undefined;
  readonly action: FileVerificationFastPathAction;
};

// @table:decisions module=file_transfer_sheet_chips object=FileVerificationFastPathPolicy
export const FILE_VERIFICATION_FAST_PATH_TABLE: readonly FileVerificationFastPathRow[] = [
  {
    isActiveWithTarget: false,
    hasDaemonScope: undefined,
    hasExplicitByteSize: undefined,
    remotePathAligned: undefined,
    hasMatchingRemoteFile: undefined,
    action: 'noop-inactive',
  },
  {
    isActiveWithTarget: true,
    hasDaemonScope: false,
    hasExplicitByteSize: undefined,
    remotePathAligned: undefined,
    hasMatchingRemoteFile: undefined,
    action: 'abort-missing-daemon-scope',
  },
  {
    isActiveWithTarget: true,
    hasDaemonScope: true,
    hasExplicitByteSize: true,
    remotePathAligned: undefined,
    hasMatchingRemoteFile: undefined,
    action: 'download-with-explicit-size',
  },
  {
    isActiveWithTarget: true,
    hasDaemonScope: true,
    hasExplicitByteSize: false,
    remotePathAligned: false,
    hasMatchingRemoteFile: undefined,
    action: 'navigate-target-remote-path',
  },
  {
    isActiveWithTarget: true,
    hasDaemonScope: true,
    hasExplicitByteSize: false,
    remotePathAligned: true,
    hasMatchingRemoteFile: false,
    action: 'schedule-remote-list-retry',
  },
  {
    isActiveWithTarget: true,
    hasDaemonScope: true,
    hasExplicitByteSize: false,
    remotePathAligned: true,
    hasMatchingRemoteFile: true,
    action: 'download-matched-remote-entry',
  },
];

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

export const FILE_VERIFICATION_FAST_PATH_CHIPS: CompositeChip<
  undefined,
  FileVerificationFastPathInput,
  FileVerificationFastPathOutput
> = bindTypedChips(
  'file_sheet.verification_fast_path.chips',
  'file_verification_fast_path_context',
  'file_verification_fast_path_plan',
  [
    chip<
      undefined,
      FileVerificationFastPathInput,
      {
        readonly input: FileVerificationFastPathInput;
        readonly matchedFileEntry: Pick<FileEntry, 'name' | 'type' | 'size'> | null;
        readonly isActiveWithTarget: boolean;
        readonly hasDaemonScope: boolean;
        readonly hasExplicitByteSize: boolean;
        readonly remotePathAligned: boolean;
        readonly hasMatchingRemoteFile: boolean;
      }
    >(
      'inspect_file_verification_fast_path_state',
      'file_verification_fast_path_context',
      'normalized_file_verification_fast_path_facts',
      'Pure',
      (_ctx, input) => {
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
      },
    ),
    chip<
      undefined,
      {
        readonly input: FileVerificationFastPathInput;
        readonly matchedFileEntry: Pick<FileEntry, 'name' | 'type' | 'size'> | null;
        readonly isActiveWithTarget: boolean;
        readonly hasDaemonScope: boolean;
        readonly hasExplicitByteSize: boolean;
        readonly remotePathAligned: boolean;
        readonly hasMatchingRemoteFile: boolean;
      },
      FileVerificationFastPathOutput
    >(
      'decide_file_verification_fast_path_plan',
      'normalized_file_verification_fast_path_facts',
      'file_verification_fast_path_plan',
      'Pure',
      (_ctx, facts) => {
        const row = decideRow(
          FILE_VERIFICATION_FAST_PATH_TABLE,
          (candidate) =>
            candidate.isActiveWithTarget === facts.isActiveWithTarget
            && (
              candidate.hasDaemonScope === undefined
              || candidate.hasDaemonScope === facts.hasDaemonScope
            )
            && (
              candidate.hasExplicitByteSize === undefined
              || candidate.hasExplicitByteSize === facts.hasExplicitByteSize
            )
            && (
              candidate.remotePathAligned === undefined
              || candidate.remotePathAligned === facts.remotePathAligned
            )
            && (
              candidate.hasMatchingRemoteFile === undefined
              || candidate.hasMatchingRemoteFile === facts.hasMatchingRemoteFile
            ),
        );
        const target = facts.input.fastPathTarget;
        let downloadSpec: FileVerificationFastPathDownloadSpec | null = null;
        if (
          row.action === 'download-with-explicit-size'
          && target
          && typeof target.size === 'number'
        ) {
          downloadSpec = {
            fileName: target.fileName,
            size: target.size,
            remoteDir: target.remotePath,
          };
        } else if (
          row.action === 'download-matched-remote-entry'
          && facts.matchedFileEntry
        ) {
          downloadSpec = {
            fileName: facts.matchedFileEntry.name,
            size: facts.matchedFileEntry.size,
            remoteDir: facts.input.currentRemotePath,
          };
        }
        return {
          action: row.action,
          downloadSpec,
          retryDelayMs: 350,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. File Remote Panel State Projection (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type FileRemotePanelViewState =
  | 'loading'
  | 'error'
  | 'empty'
  | 'entries';

type FileRemotePanelStateRow = {
  readonly remoteLoading: boolean;
  readonly hasRemoteError: boolean | undefined;
  readonly hasVisibleEntries: boolean | undefined;
  readonly viewState: FileRemotePanelViewState;
};

// @table:decisions module=file_transfer_sheet_chips object=FileRemotePanelStateProjection
export const FILE_REMOTE_PANEL_STATE_TABLE: readonly FileRemotePanelStateRow[] = [
  {
    remoteLoading: true,
    hasRemoteError: undefined,
    hasVisibleEntries: undefined,
    viewState: 'loading',
  },
  {
    remoteLoading: false,
    hasRemoteError: true,
    hasVisibleEntries: undefined,
    viewState: 'error',
  },
  {
    remoteLoading: false,
    hasRemoteError: false,
    hasVisibleEntries: false,
    viewState: 'empty',
  },
  {
    remoteLoading: false,
    hasRemoteError: false,
    hasVisibleEntries: true,
    viewState: 'entries',
  },
];

export interface FileRemotePanelStateInput {
  readonly remoteLoading: boolean;
  readonly remoteError: string | null | undefined;
  readonly visibleEntryCount: number;
}

export interface FileRemotePanelStateOutput {
  readonly viewState: FileRemotePanelViewState;
  readonly errorText: string;
}

export const FILE_REMOTE_PANEL_STATE_CHIPS: CompositeChip<
  undefined,
  FileRemotePanelStateInput,
  FileRemotePanelStateOutput
> = bindTypedChips(
  'file_sheet.remote_panel_state.chips',
  'file_remote_panel_inputs',
  'file_remote_panel_projection',
  [
    chip<
      undefined,
      FileRemotePanelStateInput,
      {
        readonly remoteLoading: boolean;
        readonly hasRemoteError: boolean;
        readonly hasVisibleEntries: boolean;
        readonly remoteError: string;
      }
    >(
      'normalize_file_remote_panel_inputs',
      'file_remote_panel_inputs',
      'normalized_file_remote_panel_facts',
      'Pure',
      (_ctx, input) => ({
        remoteLoading: input.remoteLoading,
        hasRemoteError: Boolean(input.remoteError),
        hasVisibleEntries: input.visibleEntryCount > 0,
        remoteError: input.remoteError || '',
      }),
    ),
    chip<
      undefined,
      {
        readonly remoteLoading: boolean;
        readonly hasRemoteError: boolean;
        readonly hasVisibleEntries: boolean;
        readonly remoteError: string;
      },
      FileRemotePanelStateOutput
    >(
      'decide_file_remote_panel_projection',
      'normalized_file_remote_panel_facts',
      'file_remote_panel_projection',
      'Pure',
      (_ctx, facts) => {
        const row = decideRow(
          FILE_REMOTE_PANEL_STATE_TABLE,
          (candidate) =>
            candidate.remoteLoading === facts.remoteLoading
            && (
              candidate.hasRemoteError === undefined
              || candidate.hasRemoteError === facts.hasRemoteError
            )
            && (
              candidate.hasVisibleEntries === undefined
              || candidate.hasVisibleEntries === facts.hasVisibleEntries
            ),
        );
        return {
          viewState: row.viewState,
          errorText: facts.remoteError
            ? `远程目录读取失败：${facts.remoteError}`
            : '',
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. File Local Panel State Projection (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type FileLocalPanelViewState =
  | 'loading'
  | 'permission-denied'
  | 'list-error'
  | 'empty'
  | 'entries';

type FileLocalPanelStateRow = {
  readonly localLoading: boolean;
  readonly permissionExplicitlyDenied: boolean | undefined;
  readonly hasLocalListError: boolean | undefined;
  readonly hasVisibleEntries: boolean | undefined;
  readonly viewState: FileLocalPanelViewState;
};

// @table:decisions module=file_transfer_sheet_chips object=FileLocalPanelStateProjection
export const FILE_LOCAL_PANEL_STATE_TABLE: readonly FileLocalPanelStateRow[] = [
  {
    localLoading: true,
    permissionExplicitlyDenied: undefined,
    hasLocalListError: undefined,
    hasVisibleEntries: undefined,
    viewState: 'loading',
  },
  {
    localLoading: false,
    permissionExplicitlyDenied: true,
    hasLocalListError: undefined,
    hasVisibleEntries: undefined,
    viewState: 'permission-denied',
  },
  {
    localLoading: false,
    permissionExplicitlyDenied: false,
    hasLocalListError: true,
    hasVisibleEntries: undefined,
    viewState: 'list-error',
  },
  {
    localLoading: false,
    permissionExplicitlyDenied: false,
    hasLocalListError: false,
    hasVisibleEntries: false,
    viewState: 'empty',
  },
  {
    localLoading: false,
    permissionExplicitlyDenied: false,
    hasLocalListError: false,
    hasVisibleEntries: true,
    viewState: 'entries',
  },
];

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

export const FILE_LOCAL_PANEL_STATE_CHIPS: CompositeChip<
  undefined,
  FileLocalPanelStateInput,
  FileLocalPanelStateOutput
> = bindTypedChips(
  'file_sheet.local_panel_state.chips',
  'file_local_panel_inputs',
  'file_local_panel_projection',
  [
    chip<
      undefined,
      FileLocalPanelStateInput,
      {
        readonly input: FileLocalPanelStateInput;
        readonly permissionExplicitlyDenied: boolean;
        readonly hasLocalListError: boolean;
        readonly hasVisibleEntries: boolean;
      }
    >(
      'normalize_file_local_panel_inputs',
      'file_local_panel_inputs',
      'normalized_file_local_panel_facts',
      'Pure',
      (_ctx, input) => ({
        input,
        permissionExplicitlyDenied: input.localPermissionGranted === false,
        hasLocalListError: Boolean(input.localListError),
        hasVisibleEntries: input.visibleEntryCount > 0,
      }),
    ),
    chip<
      undefined,
      {
        readonly input: FileLocalPanelStateInput;
        readonly permissionExplicitlyDenied: boolean;
        readonly hasLocalListError: boolean;
        readonly hasVisibleEntries: boolean;
      },
      FileLocalPanelStateOutput
    >(
      'decide_file_local_panel_projection',
      'normalized_file_local_panel_facts',
      'file_local_panel_projection',
      'Pure',
      (_ctx, facts) => {
        const row = decideRow(
          FILE_LOCAL_PANEL_STATE_TABLE,
          (candidate) =>
            candidate.localLoading === facts.input.localLoading
            && (
              candidate.permissionExplicitlyDenied === undefined
              || candidate.permissionExplicitlyDenied === facts.permissionExplicitlyDenied
            )
            && (
              candidate.hasLocalListError === undefined
              || candidate.hasLocalListError === facts.hasLocalListError
            )
            && (
              candidate.hasVisibleEntries === undefined
              || candidate.hasVisibleEntries === facts.hasVisibleEntries
            ),
        );
        let statusMessage = '';
        if (row.viewState === 'loading') {
          statusMessage = '加载中…';
        } else if (row.viewState === 'permission-denied') {
          statusMessage =
            facts.input.localPermissionError || '本地文件同步需要先授权存储权限。';
        } else if (row.viewState === 'list-error') {
          statusMessage = facts.input.localListError || '';
        } else if (row.viewState === 'empty') {
          statusMessage = '空目录';
        }
        return {
          viewState: row.viewState,
          statusMessage,
        };
      },
    ),
  ],
);
