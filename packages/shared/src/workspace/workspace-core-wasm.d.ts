declare module 'virtual:zterm-workspace-core' {
  export function stepWorkspaceNewTab(step: number, action: number): 0 | 1 | 2 | 3 | 4;
  export function projectRemoteStreamAxis(origin: number, extent: number, normalized: number): number;
  export function canonicalizeWorkspaceProfile(input: string): string;
  export function resolveWorkspaceFocus(
    candidateCount: number,
    requestedIndex: number,
    restore: boolean,
  ): number;
}
