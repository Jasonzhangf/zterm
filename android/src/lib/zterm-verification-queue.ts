// @policy-table
export interface ZtermVerificationDownloadTarget {
  remotePath: string;
  fileName: string;
  size?: number;
}

let pendingDownloadTarget: ZtermVerificationDownloadTarget | null = null;
const downloadListeners = new Set<(target: ZtermVerificationDownloadTarget) => void>();

export function setZtermVerificationDownload(target: ZtermVerificationDownloadTarget | null): void {
  pendingDownloadTarget = target;
  ((target?.fileName) ? (() => {
    for (const listener of downloadListeners) {
      listener(target);
    }
  })() : undefined);
}

export function onZtermVerificationDownload(listener: (target: ZtermVerificationDownloadTarget) => void): () => void {
  downloadListeners.add(listener);
  return () => {
    downloadListeners.delete(listener);
  };
}

export function peekZtermVerificationDownload(): ZtermVerificationDownloadTarget | null {
  return pendingDownloadTarget;
}

export function claimZtermVerificationDownload(): ZtermVerificationDownloadTarget | null {
  const target = pendingDownloadTarget;
  pendingDownloadTarget = null;
  return target;
}
