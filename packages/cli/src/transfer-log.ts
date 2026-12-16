import { appendFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface TransferLogEntry {
  timestamp: string;
  op: 'cp-upload' | 'cp-download' | 'deliver' | 'sync-upload' | 'sync-download' | 'upload' | 'download';
  status: 'completed' | 'failed';
  target?: string;
  requestId?: string;
  localPath?: string;
  remotePath?: string;
  bytes?: number;
  resumedBytes?: number;
  transferredBytes?: number;
  sha256?: string;
  elapsedMs?: number;
  agent?: string;
  agentNotified?: boolean;
  error?: string;
}

export function transferLogPath(env: NodeJS.ProcessEnv = process.env): string {
  const ztermDir = env.ZTERM_HOME?.trim() || join(homedir(), '.zterm');
  return join(ztermDir, 'logs', 'transfer.jsonl');
}

export async function appendTransferLog(
  entry: Omit<TransferLogEntry, 'timestamp'> & { timestamp?: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const path = transferLogPath(env);
  const record: TransferLogEntry = {
    timestamp: entry.timestamp ?? new Date().toISOString(),
    ...entry,
  };
  try {
    await mkdir(join(path, '..'), { recursive: true, mode: 0o700 });
    await appendFile(path, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Transfer logging is best-effort and must not fail the transfer itself.
  }
}
