import { join } from 'node:path';
import { SharedConfigStore } from '../../shared/src/node/shared-config.js';

export interface LocalDaemonConfig {
  readonly port: number;
  readonly authToken: string;
}

export async function readLocalDaemonConfig(ztermDir: string): Promise<LocalDaemonConfig> {
  const store = new SharedConfigStore({ configPath: join(ztermDir, 'config.json') });
  let port = 3333;
  let authToken = '';
  try {
    const snapshot = await store.read();
    if (snapshot.found) {
      const rawPort = snapshot.config.port;
      const rawToken = snapshot.config.authToken;
      if (typeof rawPort === 'number' && Number.isFinite(rawPort) && rawPort > 0) port = rawPort;
      if (typeof rawToken === 'string') authToken = rawToken.trim();
    }
  } catch {
    // Missing or unreadable config.json falls back to default port and empty token.
  }
  return { port, authToken };
}
