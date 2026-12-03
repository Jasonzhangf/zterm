declare module 'virtual:zterm-workspace-core' {
  export function canonicalizeWorkspaceProfile(input: string): string;
  export function resolveWorkspaceFocus(
    candidateCount: number,
    requestedIndex: number,
    restore: boolean,
  ): number;
}
