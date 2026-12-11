import { useState, type Dispatch, type SetStateAction } from 'react';
import { createInitialWorkspaceUiShellMemory, type WorkspaceUiShellMemory } from '@zterm/shared';

/** Single runtime owner of per-surface WorkspaceUiShell FSM memory; views only dispatch events. */
export function useWorkspaceUiShellMemory(): [WorkspaceUiShellMemory, Dispatch<SetStateAction<WorkspaceUiShellMemory>>] {
  return useState<WorkspaceUiShellMemory>(() => createInitialWorkspaceUiShellMemory());
}
