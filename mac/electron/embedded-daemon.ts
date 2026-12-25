import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const EMBEDDED_MAC_DAEMON_LABEL = 'com.zterm.android.zterm-daemon';
const CANONICAL_MAC_APP_PATH = '/Applications/ZTerm.app';

function buildLaunchAgentPlist(programArgs: readonly string[], home: string): string {
  const stdoutPath = path.join(home, '.zterm', 'logs', 'launchd-stdout.log');
  const stderrPath = path.join(home, '.zterm', 'logs', 'launchd-stderr.log');
  const envPath = `${home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`;
  const argsXml = programArgs.map((arg) => `    <string>${arg}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${EMBEDDED_MAC_DAEMON_LABEL}</string>
  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>com.zterm.mac</string>
  </array>
  <key>ProgramArguments</key>
  <array>
${argsXml}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${envPath}</string>
    <key>HOME</key>
    <string>${home}</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>${home}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${stdoutPath}</string>
  <key>StandardErrorPath</key>
  <string>${stderrPath}</string>
</dict>
</plist>
`;
}

async function isLaunchAgentRunning(domainTarget: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync('launchctl', ['print', domainTarget]);
    return stdout.includes('state = running');
  } catch {
    return false;
  }
}

async function isMediaTccHealthy(): Promise<boolean> {
  try {
    const res = await fetch('http://127.0.0.1:3334/api/health', { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return false;
    const data = await res.json() as { ok?: boolean; accessibilityTrusted?: boolean; screenCaptureTrusted?: boolean };
    return data.ok === true && data.accessibilityTrusted === true && data.screenCaptureTrusted === true;
  } catch {
    return false;
  }
}

export async function ensureEmbeddedMacDaemonInstalledAndRunning(
  options?: { readonly skip?: boolean },
): Promise<void> {
  if (
    process.platform !== 'darwin'
    || options?.skip
    || process.env.ZTERM_SKIP_EMBEDDED_DAEMON === '1'
  ) {
    return;
  }

  const macosDir = path.dirname(process.execPath);
  const daemonBin = path.join(macosDir, 'zterm-daemon-lite');
  if (!existsSync(daemonBin) || !macosDir.startsWith(`${CANONICAL_MAC_APP_PATH}/Contents/MacOS`)) {
    return;
  }

  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (uid === null) {
    return;
  }

  const home = homedir();
  const launchAgentsDir = path.join(home, 'Library', 'LaunchAgents');
  const logsDir = path.join(home, '.zterm', 'logs');
  mkdirSync(launchAgentsDir, { recursive: true });
  mkdirSync(logsDir, { recursive: true });

  const plistPath = path.join(launchAgentsDir, `${EMBEDDED_MAC_DAEMON_LABEL}.plist`);
  const domain = `gui/${uid}`;
  const serviceTarget = `${domain}/${EMBEDDED_MAC_DAEMON_LABEL}`;

  // Prefer keeping an already-running, TCC-healthy LaunchAgent untouched (handles either direct or --zterm-daemon-host mode).
  const currentPlist = existsSync(plistPath) ? readFileSync(plistPath, 'utf8') : null;
  if (
    currentPlist
    && currentPlist.includes(`${CANONICAL_MAC_APP_PATH}/Contents/MacOS/`)
    && await isLaunchAgentRunning(serviceTarget)
    && await isMediaTccHealthy()
  ) {
    return;
  }

  const appExec = path.join(macosDir, 'ZTerm');
  const hostProfileDir = path.join(home, '.zterm', 'daemon-host-profile');
  const candidates: string[][] = [
    [daemonBin, 'run'],
    [appExec, '--zterm-daemon-host', `--user-data-dir=${hostProfileDir}`],
  ];

  for (const args of candidates) {
    const desiredPlist = buildLaunchAgentPlist(args, home);
    const tmpPath = `${plistPath}.tmp.${process.pid}`;
    writeFileSync(tmpPath, desiredPlist, 'utf8');
    renameSync(tmpPath, plistPath);

    try {
      await execFileAsync('launchctl', ['bootout', serviceTarget]);
    } catch {
      // service may not be loaded yet
    }
    for (let i = 0; i < 15; i += 1) {
      try {
        await execFileAsync('launchctl', ['print', serviceTarget]);
        await new Promise((r) => setTimeout(r, 200));
      } catch {
        break;
      }
    }
    await execFileAsync('launchctl', ['bootstrap', domain, plistPath]);
    await execFileAsync('launchctl', ['kickstart', '-k', serviceTarget]);

    for (let i = 0; i < 16; i += 1) {
      if (await isMediaTccHealthy()) {
        return;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

export function launchEmbeddedMacDaemonHost(options: {
  readonly execPath: string;
  readonly hideDock?: () => void;
  readonly setActivationPolicy?: (policy: string) => void;
  readonly exit: (code: number) => void;
}): void {
  options.hideDock?.();
  options.setActivationPolicy?.('prohibited');
  const daemonBin = path.join(path.dirname(options.execPath), 'zterm-daemon-lite');
  const child = spawn(daemonBin, ['run'], { stdio: 'inherit' });
  const forward = (sig: NodeJS.Signals) => {
    if (!child.killed) child.kill(sig);
  };
  process.on('SIGTERM', () => forward('SIGTERM'));
  process.on('SIGINT', () => forward('SIGINT'));
  child.on('error', (err) => {
    console.error('[MAIN] daemon-host spawn failed:', err);
    options.exit(1);
  });
  child.on('close', (code) => {
    options.exit(code ?? 0);
  });
}
