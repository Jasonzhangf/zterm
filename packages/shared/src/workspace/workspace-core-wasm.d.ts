declare module 'virtual:zterm-workspace-core' {
  export function resolveWorkspaceFocus(
    candidateCount: number,
    requestedIndex: number,
    restore: boolean,
  ): number;
}
