declare module 'virtual:zterm-workspace-core' {
  export function workspaceDisplaySize(width: number, height: number): 0 | 1 | 2 | 3;
  export function stepWorkspaceNewTab(step: number, action: number): 0 | 1 | 2 | 3 | 4;
  export function canonicalizeWorkspaceProfile(input: string): string;
  export function resolveWorkspaceFocus(
    candidateCount: number,
    requestedIndex: number,
    restore: boolean,
  ): number;
}
