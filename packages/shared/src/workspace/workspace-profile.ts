/// <reference path="./workspace-core-wasm.d.ts" />

import { canonicalizeWorkspaceProfile } from 'virtual:zterm-workspace-core';

export type WorkspaceGridLayout = '1x1' | '1x2' | '2x1' | '1+2';

export type WorkspaceProfileTarget =
  | { type: 'empty' }
  | { type: 'local-tmux'; sessionName: string }
  | { type: 'remote-tui'; hostId: string; sessionName: string; backend?: 'tmux' | 'herdr' }
  | { type: 'remote-stream'; hostId: string; sessionName: string };

export type WorkspaceProfileLayout =
  | { type: 'pane'; paneId: string }
  | {
      type: 'split';
      direction: 'row' | 'column';
      ratio: number;
      first: WorkspaceProfileLayout;
      second: WorkspaceProfileLayout;
    };

export interface WorkspaceProfile {
  kind: 'zterm.workspace-profile';
  schemaVersion: 2;
  panes: Array<{
    id: string;
    activeTabId: string;
    tabs: Array<{ id: string; title: string; target: WorkspaceProfileTarget }>;
  }>;
  layout: WorkspaceProfileLayout;
  activePaneId: string;
  gridLayout?: WorkspaceGridLayout;
}

export const WORKSPACE_PROFILE_KEY = 'zterm:workspace-profile:v2';

export function saveWorkspaceProfile(storage: Pick<Storage, 'setItem'>, profile: WorkspaceProfile) {
  storage.setItem(WORKSPACE_PROFILE_KEY, canonicalizeWorkspaceProfile(JSON.stringify(profile)));
}

export function loadWorkspaceProfile(storage: Pick<Storage, 'getItem'>): WorkspaceProfile | null {
  const stored = storage.getItem(WORKSPACE_PROFILE_KEY);
  return stored === null ? null : JSON.parse(canonicalizeWorkspaceProfile(stored)) as WorkspaceProfile;
}
