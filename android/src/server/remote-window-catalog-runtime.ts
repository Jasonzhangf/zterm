import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  RemoteWindowBrowserUserAgentRequestPayload,
  RemoteWindowBrowserUserAgentResultPayload,
  RemoteWindowCloseStatus,
  RemoteWindowStreamErrorPayload,
  RemoteWindowStreamRequestPayload,
  RemoteWindowStreamTargetManifest,
  RemoteWindowStreamTargetsResponsePayload,
} from '@zterm/shared/protocol';
import {
  buildMacosAppWindowTargets,
  buildRemoteWindowStreamTargets,
  parseIterm2Catalog,
  parseMacosAppWindowCatalog,
  parseTmuxClientTargets,
  setChromeWindowUserAgent,
  type Iterm2RawCatalog,
  type MacosAppWindowCatalog,
  type TmuxClientTarget,
} from './remote-window-catalog';
import { ITERM2_CATALOG_PYTHON } from './remote-window-iterm2-catalog-script';
import { MACOS_APP_WINDOW_CATALOG_SWIFT } from './remote-window-app-window-catalog-script';
import { remoteWindowError, summarizeRemoteWindowCatalogError } from './remote-window-support';

function cloneRemoteWindowTargetCatalogResponse(
  response: RemoteWindowStreamTargetsResponsePayload,
  requestId: string,
): RemoteWindowStreamTargetsResponsePayload {
  return {
    requestId,
    targets: response.targets.slice(),
    ...(response.errors
      ? {
          errors: response.errors.map((error) => ({
            ...error,
            requestId,
          })),
        }
      : {}),
  };
}

function cloneRemoteWindowTargetCatalogResult(
  result: RemoteWindowStreamTargetsResponsePayload | RemoteWindowStreamErrorPayload,
  requestId: string,
) {
  if ('targets' in result) {
    return cloneRemoteWindowTargetCatalogResponse(result, requestId);
  }
  return {
    ...result,
    requestId,
  };
}

interface RemoteWindowTargetCatalogCacheEntry {
  response: RemoteWindowStreamTargetsResponsePayload;
}

/**
 * App-window projection of a resident catalog snapshot. The composite
 * auto-add/remove poll needs the same manifests the client sees, so it reads the
 * daemon-owned snapshot instead of paying for a second live enumeration.
 */
function appWindowTargetsFromCatalogPayload(
  response: RemoteWindowStreamTargetsResponsePayload,
): RemoteWindowStreamTargetManifest[] {
  return response.targets.filter((target) => target.videoTarget.kind === 'app-window');
}

const DEFAULT_REMOTE_WINDOW_TARGET_CATALOG_REFRESH_INTERVAL_MS = 5_000;

export interface RemoteWindowCatalogRuntimeDeps {
  platform: NodeJS.Platform;
  pythonBinary: string;
  swiftBinary: string;
  iterm2PythonTimeoutMs: number;
  appWindowCatalogTimeoutMs: number;
  /** Daemon-owned self-refresh cadence for the resident catalog snapshot. */
  targetCatalogRefreshIntervalMs?: number;
  now: () => string;
  nowMs: () => number;
  runIterm2Python: (script: string, options: { pythonBinary: string; timeoutMs: number }) => Promise<string>;
  runMacosAppWindowCatalog: (script: string, options: { swiftBinary: string; timeoutMs: number }) => Promise<string>;
  runTmux: (args: string[]) => { ok: true; stdout: string };
}

export interface RemoteWindowCatalogRuntime {
  listTargets: (
    payload: RemoteWindowStreamRequestPayload,
  ) => Promise<RemoteWindowStreamTargetsResponsePayload | RemoteWindowStreamErrorPayload>;
  warm: () => void;
  listAppWindowTargets: () => Promise<RemoteWindowStreamTargetManifest[]>;
  /**
   * Internal destructive-close observation. It consumes the existing
   * self-refresh loop; it never starts a second scan or snapshot.
   */
  awaitAppWindowCloseObservation: (
    request: RemoteWindowAppWindowCloseObservationRequest,
  ) => Promise<RemoteWindowAppWindowCloseObservationResult>;
  setBrowserUserAgent: (
    payload: RemoteWindowBrowserUserAgentRequestPayload,
  ) => Promise<RemoteWindowBrowserUserAgentResultPayload>;
  dispose: () => void;
}

export interface RemoteWindowAppWindowCloseObservationRequest {
  windowId: string;
  pid?: number;
  /**
   * Marker of the close-injection completion. Only an app-window enumeration
   * that actually STARTED after this marker may settle the waiter.
   */
  injectedAtMs: number;
}

export interface RemoteWindowAppWindowCloseObservationResult {
  status: Extract<RemoteWindowCloseStatus, 'closed' | 'not_closed' | 'unverified' | 'failed'>;
  error?: string;
}

interface RemoteWindowAppWindowRefreshObservation {
  startedAtMs: number;
  ok: boolean;
  /**
   * Canonical app-window identities observed by the app-window enumeration,
   * keyed by `pid:windowId` to match the stream's canonical app-window target.
   */
  windowKeys: Set<string>;
  errorMessage?: string;
}

const appWindowIdentityKey = (pid: number | undefined, windowId: string): string => (
  `${typeof pid === 'number' ? pid : ''}:${windowId}`
);

interface RemoteWindowAppWindowCloseWaiter {
  request: RemoteWindowAppWindowCloseObservationRequest;
  deadlineTimer: ReturnType<typeof setTimeout>;
  settle: (result: RemoteWindowAppWindowCloseObservationResult) => void;
}

export function createRemoteWindowCatalogRuntime(
  deps: RemoteWindowCatalogRuntimeDeps,
): RemoteWindowCatalogRuntime {
  // The daemon owns one canonical full catalog snapshot; source-set selection is a read-time projection.
  let snapshot: RemoteWindowTargetCatalogCacheEntry | null = null;
  let refreshFailure: RemoteWindowStreamTargetsResponsePayload | RemoteWindowStreamErrorPayload | null = null;
  let hasSuccessfulSnapshot = false;
  let refresh: Promise<RemoteWindowStreamTargetsResponsePayload | RemoteWindowStreamErrorPayload> | null = null;
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;
  let generation = 0;
  const closeWaiters = new Set<RemoteWindowAppWindowCloseWaiter>();
  const refreshIntervalMs = Math.max(
    1_000,
    Math.floor(deps.targetCatalogRefreshIntervalMs ?? DEFAULT_REMOTE_WINDOW_TARGET_CATALOG_REFRESH_INTERVAL_MS),
  );
  const closeObservationDeadlineMs = refreshIntervalMs + deps.appWindowCatalogTimeoutMs;

  const settleAppWindowCloseWaiters = (observation: RemoteWindowAppWindowRefreshObservation) => {
    for (const waiter of Array.from(closeWaiters)) {
      if (observation.startedAtMs <= waiter.request.injectedAtMs) {
        continue;
      }
      clearTimeout(waiter.deadlineTimer);
      closeWaiters.delete(waiter);
      if (!observation.ok) {
        waiter.settle({
          status: 'failed',
          error: observation.errorMessage ?? 'app window catalog refresh failed after close injection',
        });
        continue;
      }
      waiter.settle(observation.windowKeys.has(appWindowIdentityKey(waiter.request.pid, waiter.request.windowId))
        ? { status: 'not_closed' }
        : { status: 'closed' });
    }
  };

  const rejectAppWindowCloseWaiters = (error: string) => {
    for (const waiter of Array.from(closeWaiters)) {
      clearTimeout(waiter.deadlineTimer);
      closeWaiters.delete(waiter);
      waiter.settle({ status: 'failed', error });
    }
  };

  const buildFullCatalogPayload = (requestId: string): RemoteWindowStreamRequestPayload => ({
    requestId,
    includeAppWindows: true,
    includeIterm2: true,
  });

  // Error codes owned by a source that the request explicitly excluded. A read
  // must never surface the failure of a source it did not ask for.
  const excludedSourceErrorCodes = (payload: RemoteWindowStreamRequestPayload): Set<string> => {
    const includeAppWindows = payload.includeAppWindows !== false;
    const includeIterm2 = payload.includeIterm2 !== false;
    return new Set<string>([
      ...(includeAppWindows ? [] : ['app_window_catalog_unavailable']),
      ...(includeIterm2
        ? []
        : [
            'iterm2_api_unavailable',
            'tmux_client_catalog_unavailable',
            'iterm2_capture_window_unavailable',
            'remote_window_pane_geometry_invalid',
            'remote_window_manifest_invalid',
          ]),
    ]);
  };

  const projectSnapshot = (
    response: RemoteWindowStreamTargetsResponsePayload,
    payload: RemoteWindowStreamRequestPayload,
  ): RemoteWindowStreamTargetsResponsePayload => {
    const includeAppWindows = payload.includeAppWindows !== false;
    const includeIterm2 = payload.includeIterm2 !== false;
    if (includeAppWindows && includeIterm2) {
      return cloneRemoteWindowTargetCatalogResponse(response, payload.requestId);
    }
    const excludedCodes = excludedSourceErrorCodes(payload);
    const errors = (response.errors ?? [])
      .filter((error) => !excludedCodes.has(error.code))
      .map((error) => ({ ...error, requestId: payload.requestId }));
    return {
      requestId: payload.requestId,
      targets: response.targets.filter((target) => (
        target.videoTarget.kind === 'app-window' ? includeAppWindows : includeIterm2
      )),
      ...(errors.length > 0 ? { errors } : {}),
    };
  };

  const queryIterm2Catalog = async () => parseIterm2Catalog(await deps.runIterm2Python(
    ITERM2_CATALOG_PYTHON,
    { pythonBinary: deps.pythonBinary, timeoutMs: deps.iterm2PythonTimeoutMs },
  ));
  const queryMacosAppWindowCatalog = async () => parseMacosAppWindowCatalog(
    await deps.runMacosAppWindowCatalog(
      MACOS_APP_WINDOW_CATALOG_SWIFT,
      { swiftBinary: deps.swiftBinary, timeoutMs: deps.appWindowCatalogTimeoutMs },
    ),
  );

  const listTargetsLive = async (
    payload: RemoteWindowStreamRequestPayload,
    onAppWindowSource?: (outcome: {
      startedAtMs: number;
      ok: boolean;
      windowKeys: Set<string>;
      errorMessage?: string;
    }) => void,
  ): Promise<RemoteWindowStreamTargetsResponsePayload | RemoteWindowStreamErrorPayload> => {
    const createdAt = deps.now();
    const includeAppWindows = payload.includeAppWindows !== false;
    const includeIterm2 = payload.includeIterm2 !== false;
    const targets: RemoteWindowStreamTargetManifest[] = [];
    const errors: RemoteWindowStreamErrorPayload[] = [];

    let macosAppWindowCatalogOk = false;
    let macosAppWindowCatalog: MacosAppWindowCatalog | null = null;
    let appWindowStartedAtMs = 0;
    let appWindowWindowKeys = new Set<string>();
    let appWindowErrorMessage: string | undefined;
    if (includeAppWindows) {
      try {
        appWindowStartedAtMs = deps.nowMs();
        macosAppWindowCatalog = await queryMacosAppWindowCatalog();
        const appWindowTargets = buildMacosAppWindowTargets(macosAppWindowCatalog, createdAt);
        targets.push(...appWindowTargets);
        appWindowWindowKeys = new Set(appWindowTargets.map((item) => (
          appWindowIdentityKey(item.videoTarget.pid, item.videoTarget.windowId)
        )));
        macosAppWindowCatalogOk = true;
      } catch (error) {
        const message = summarizeRemoteWindowCatalogError(error, 'macOS app window catalog unavailable');
        appWindowErrorMessage = message || 'macOS app window catalog unavailable';
        errors.push(remoteWindowError(payload, 'app_window_catalog_unavailable', message || 'macOS app window catalog unavailable'));
      }
    }

    let catalog: Iterm2RawCatalog | null = null;
    if (includeIterm2) {
      try {
        catalog = await queryIterm2Catalog();
      } catch (error) {
        const message = summarizeRemoteWindowCatalogError(error, 'iTerm2 Python API unavailable');
        errors.push(remoteWindowError(payload, 'iterm2_api_unavailable', message || 'iTerm2 Python API unavailable'));
      }
    }

    let tmuxTargets = new Map<string, TmuxClientTarget>();
    if (catalog) {
      if (!macosAppWindowCatalogOk) {
        try {
          appWindowStartedAtMs = deps.nowMs();
          macosAppWindowCatalog = await queryMacosAppWindowCatalog();
          const appWindowTargets = buildMacosAppWindowTargets(macosAppWindowCatalog, createdAt);
          appWindowWindowKeys = new Set(appWindowTargets.map((item) => (
            appWindowIdentityKey(item.videoTarget.pid, item.videoTarget.windowId)
          )));
          macosAppWindowCatalogOk = true;
          appWindowErrorMessage = undefined;
        } catch (error) {
          const message = summarizeRemoteWindowCatalogError(error, 'macOS app window catalog unavailable');
          appWindowErrorMessage = message || 'macOS app window catalog unavailable';
          errors.push(remoteWindowError(payload, 'app_window_catalog_unavailable', message || 'macOS app window catalog unavailable'));
        }
      }
      try {
        tmuxTargets = parseTmuxClientTargets(deps.runTmux([
          'list-clients',
          '-F',
          '#{client_tty}\t#{session_name}\t#{window_id}\t#{pane_id}',
        ]).stdout);
      } catch (error) {
        const message = summarizeRemoteWindowCatalogError(error, 'tmux client catalog unavailable');
        errors.push(remoteWindowError(payload, 'tmux_client_catalog_unavailable', message || 'tmux client catalog unavailable'));
      }
    }

    if (catalog) {
      try {
        const iterm2Build = buildRemoteWindowStreamTargets(catalog, tmuxTargets, createdAt, {
          includeAppWindowTargets: false,
          macosAppWindowCatalog,
          requireCaptureWindowForPanes: true,
        });
        targets.push(...iterm2Build.targets);
        for (const degradation of iterm2Build.degradations) {
          errors.push(remoteWindowError(payload, degradation.code, degradation.message));
        }
      } catch (error) {
        const message = summarizeRemoteWindowCatalogError(error, 'remote window target manifest invalid');
        errors.push(remoteWindowError(payload, 'remote_window_manifest_invalid', message || 'remote window target manifest invalid'));
      }
    }

    onAppWindowSource?.({
      startedAtMs: appWindowStartedAtMs || deps.nowMs(),
      ok: macosAppWindowCatalogOk,
      windowKeys: appWindowWindowKeys,
      ...(macosAppWindowCatalogOk ? {} : { errorMessage: appWindowErrorMessage }),
    });

    // Always answer with the structured catalog shape. Collapsing to
    // `errors[0]` would drop every other failure reason and would make one
    // degraded source indistinguishable from a total failure.
    return {
      requestId: payload.requestId,
      targets,
      ...(errors.length > 0 ? { errors } : {}),
    };
  };

  const startRefresh = (requestId: string) => {
    if (disposed || refresh) {
      return refresh;
    }
    const refreshPayload = buildFullCatalogPayload(requestId || `rw-catalog-refresh-${deps.nowMs()}`);
    const startedGeneration = generation;
    const started = listTargetsLive(refreshPayload, (outcome) => {
      settleAppWindowCloseWaiters(outcome);
    })
      .catch((error: unknown) => remoteWindowError(
        refreshPayload,
        'remote_window_catalog_failed',
        error instanceof Error ? error.message : 'remote window catalog failed',
      ))
      .then((result) => {
        if (!disposed && startedGeneration === generation) {
          // A refresh that produced targets is fresh and usable even when one
          // optional source degraded: commit it together with its per-source
          // errors and let the read-time projection filter by the requested
          // source set. Only a refresh that produced no target *and* reported
          // errors invalidates the resident snapshot.
          const hasTargets = 'targets' in result && result.targets.length > 0;
          const hasErrors = 'targets' in result ? Boolean(result.errors?.length) : true;
          if ('targets' in result && (hasTargets || !hasErrors)) {
            snapshot = {
              response: cloneRemoteWindowTargetCatalogResponse(result, result.requestId),
            };
            hasSuccessfulSnapshot = true;
            refreshFailure = null;
          } else {
            snapshot = null;
            refreshFailure = hasSuccessfulSnapshot ? cloneRemoteWindowTargetCatalogResult(result, result.requestId) : null;
          }
        }
        return result;
      })
      .finally(() => {
        if (refresh === started) {
          refresh = null;
        }
      });
    refresh = started;
    return started;
  };

  const isSupportedPlatform = () => (
    deps.platform === 'darwin' || deps.platform === 'linux' || deps.platform === 'win32'
  );

  const startRefreshTimer = () => {
    if (refreshTimer || disposed || !isSupportedPlatform()) {
      return;
    }
    refreshTimer = setInterval(() => {
      void startRefresh(`rw-catalog-refresh-${deps.nowMs()}`);
    }, refreshIntervalMs);
    refreshTimer.unref?.();
  };

  // Client requests only read the daemon-owned snapshot. The daemon keeps the
  // snapshot warm through its own self-refresh loop, so a request never forces
  // a live enumeration.
  const listTargets = async (
    payload: RemoteWindowStreamRequestPayload,
  ): Promise<RemoteWindowStreamTargetsResponsePayload | RemoteWindowStreamErrorPayload> => {
    if (!payload.requestId) {
      return remoteWindowError(payload, 'remote_window_request_invalid', 'remote window target request requires requestId');
    }
    if (!isSupportedPlatform()) {
      return remoteWindowError(payload, 'remote_window_platform_unsupported', 'remote window stream catalog is only available on macOS, Linux, and Windows daemon hosts');
    }
    if (disposed) {
      return remoteWindowError(
        payload,
        'remote_window_catalog_not_ready',
        'remote window target catalog runtime is disposed',
      );
    }
    const ready = snapshot;
    if (ready) {
      return projectSnapshot(ready.response, payload);
    }
    if (refreshFailure) {
      return 'targets' in refreshFailure
        ? projectSnapshot(refreshFailure, payload)
        : excludedSourceErrorCodes(payload).has(refreshFailure.code)
          ? remoteWindowError(payload, 'remote_window_catalog_not_ready', 'remote window target catalog is not ready')
          : { ...refreshFailure, requestId: payload.requestId };
    }
    const activeRefresh = refresh ?? startRefresh(payload.requestId);
    if (activeRefresh) {
      const pending = await activeRefresh;
      const refreshed = snapshot;
      if (pending && 'targets' in pending && refreshed) {
        return projectSnapshot(refreshed.response, payload);
      }
      if (!hasSuccessfulSnapshot) {
        return remoteWindowError(
          payload,
          'remote_window_catalog_not_ready',
          'remote window target catalog is not ready',
        );
      }
      if (pending) {
        return 'targets' in pending
          ? projectSnapshot(pending, payload)
          : cloneRemoteWindowTargetCatalogResult(pending, payload.requestId);
      }
    }
    return remoteWindowError(
      payload,
      'remote_window_catalog_not_ready',
      'remote window target catalog is not ready',
    );
  };

  const warm = () => {
    if (!isSupportedPlatform()) {
      return;
    }
    const payload: RemoteWindowStreamRequestPayload = {
      requestId: `rw-catalog-warm-${deps.nowMs()}`,
      includeAppWindows: true,
      includeIterm2: true,
    };
    void startRefresh(payload.requestId);
    startRefreshTimer();
  };

  // The composite auto-add/remove poll reads the daemon-owned snapshot. It must
  // not start its own enumeration: one live app-window query costs a full
  // `swift -e` compile+run (about 1s), and running that every 3s starved the
  // capture read path of a composite stream.
  // The composite auto-add/remove poll reads the daemon-owned snapshot. It must
  // not start its own enumeration: one live app-window query costs a full
  // `swift -e` compile+run (about 1s), and running that every 3s starved the
  // capture read path of a composite stream.
  const listAppWindowTargets = async () => {
    const ready = snapshot;
    if (ready) {
      return appWindowTargetsFromCatalogPayload(ready.response);
    }
    if (!refresh) {
      void startRefresh(`rw-catalog-refresh-${deps.nowMs()}`);
      startRefreshTimer();
    }
    const pending = refresh;
    const settled = pending ? await pending : null;
    const refreshed = snapshot;
    if (refreshed) {
      return appWindowTargetsFromCatalogPayload(refreshed.response);
    }
    if (settled && 'targets' in settled) {
      return appWindowTargetsFromCatalogPayload(settled);
    }
    return [];
  };

  const awaitAppWindowCloseObservation = (
    request: RemoteWindowAppWindowCloseObservationRequest,
  ): Promise<RemoteWindowAppWindowCloseObservationResult> => {
    if (!isSupportedPlatform()) {
      return Promise.resolve({ status: 'failed', error: 'remote window close observation is only available on macOS, Linux, and Windows daemon hosts' });
    }
    if (disposed) {
      return Promise.resolve({ status: 'failed', error: 'remote window catalog runtime is disposed' });
    }
    return new Promise((resolve) => {
      let waiter: RemoteWindowAppWindowCloseWaiter;
      const settle = (result: RemoteWindowAppWindowCloseObservationResult) => {
        clearTimeout(waiter.deadlineTimer);
        resolve(result);
      };
      waiter = {
        request,
        settle,
        deadlineTimer: setTimeout(() => {
          closeWaiters.delete(waiter);
          resolve({ status: 'unverified', error: 'no qualifying app window refresh completed before the observation deadline' });
        }, closeObservationDeadlineMs),
      };
      // The existing self-refresh loop reports every app-window enumeration
      // start; a refresh that completed before the injection marker must not
      // settle the waiter, so it stays registered until a later one lands.
      closeWaiters.add(waiter);
    });
  };

  const dispose = () => {
    disposed = true;
    generation += 1;
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
    rejectAppWindowCloseWaiters('remote window catalog runtime is disposed');
    snapshot = null;
    refreshFailure = null;
    hasSuccessfulSnapshot = false;
    refresh = null;
  };

  const setBrowserUserAgent = async (
    payload: RemoteWindowBrowserUserAgentRequestPayload,
  ): Promise<RemoteWindowBrowserUserAgentResultPayload> => {
    try {
      const result = await setChromeWindowUserAgent(payload.target, payload.userAgent);
      return {
        requestId: payload.requestId,
        targetId: payload.target.streamTargetId,
        userAgent: payload.userAgent,
        status: 'applied',
        cdpTargetId: result.cdpTargetId,
      };
    } catch (error) {
      return {
        requestId: payload.requestId,
        targetId: payload.target.streamTargetId,
        userAgent: payload.userAgent,
        status: 'rejected',
        error: {
          code: 'remote_window_browser_cdp_failed',
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  };

  return { listTargets, warm, listAppWindowTargets, awaitAppWindowCloseObservation, setBrowserUserAgent, dispose };
}

const execFileAsync = promisify(execFile);

const LINUX_X11_WINDOW_CATALOG_PYTHON = `
import json, os, re, subprocess

env = dict(os.environ)
env.setdefault('DISPLAY', ':99')

def run(cmd):
    return subprocess.check_output(cmd, env=env, stderr=subprocess.DEVNULL, text=True)

display_bounds = {'x': 0, 'y': 0, 'width': 1920, 'height': 1080}
try:
    xr = run(['xrandr', '--current'])
    m = re.search(r'current\\s+(\\d+)\\s+x\\s+(\\d+)', xr)
    if m:
        display_bounds = {'x': 0, 'y': 0, 'width': int(m.group(1)), 'height': int(m.group(2))}
except Exception:
    pass

windows = []
try:
    wids = [w.strip() for w in run(['xdotool', 'search', '--onlyvisible', '--name', '']).splitlines() if w.strip()]
except Exception:
    wids = []

for wid in wids:
    try:
        title = run(['xdotool', 'getwindowname', wid]).strip()
        if not title:
            continue
        geom = run(['xdotool', 'getwindowgeometry', '--shell', wid])
        vals = dict(line.split('=', 1) for line in geom.splitlines() if '=' in line)
        x, y, w, h = int(vals.get('X', 0)), int(vals.get('Y', 0)), int(vals.get('WIDTH', 0)), int(vals.get('HEIGHT', 0))
        if w < 100 or h < 100:
            continue
        pid = int(run(['xdotool', 'getwindowpid', wid]).strip() or 0)
        comm = ''
        try:
            with open(f'/proc/{pid}/comm') as f:
                comm = f.read().strip()
        except Exception:
            pass
        is_chrome = comm in ('chrome', 'google-chrome', 'chromium', 'chromium-browser')
        windows.append({
            'windowId': wid,
            'ownerName': 'Google Chrome' if is_chrome else (comm or 'X11'),
            'appBundleId': 'com.google.Chrome' if is_chrome else f'linux.{comm or "x11"}',
            'pid': pid,
            'title': title,
            'frame': {'x': x, 'y': y, 'width': w, 'height': h},
            'displayId': env['DISPLAY'],
            'displayBoundsTopLeftPx': display_bounds,
        })
    except Exception:
        continue

print(json.dumps({'windows': windows}))
`;

const WINDOWS_WINDOW_CATALOG_POWERSHELL = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public class ZTermWinEnum {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

  public static List<Dictionary<string, object>> ListWindows() {
    int sw = Math.Max(640, GetSystemMetrics(0));
    int sh = Math.Max(480, GetSystemMetrics(1));
    var displayBounds = new Dictionary<string, object> {
      { "x", 0 }, { "y", 0 }, { "width", sw }, { "height", sh }
    };
    var list = new List<Dictionary<string, object>>();
    EnumWindows((hWnd, lParam) => {
      if (!IsWindowVisible(hWnd) || IsIconic(hWnd)) return true;
      int exStyle = GetWindowLong(hWnd, -20);
      if ((exStyle & 0x00000080) != 0) return true; // WS_EX_TOOLWINDOW
      int len = GetWindowTextLength(hWnd);
      if (len <= 0) return true;
      var sb = new StringBuilder(len + 1);
      GetWindowText(hWnd, sb, sb.Capacity);
      string title = sb.ToString().Trim();
      if (string.IsNullOrEmpty(title)) return true;
      RECT r;
      if (!GetWindowRect(hWnd, out r)) return true;
      int w = r.Right - r.Left;
      int h = r.Bottom - r.Top;
      if (w < 100 || h < 100) return true;
      uint pid = 0;
      GetWindowThreadProcessId(hWnd, out pid);
      string procName = "Windows";
      try { procName = Process.GetProcessById((int)pid).ProcessName; } catch {}
      string lower = procName.ToLowerInvariant();
      bool isBrowser = lower == "chrome" || lower == "msedge" || lower == "chromium";
      list.Add(new Dictionary<string, object> {
        { "windowId", hWnd.ToInt64().ToString() },
        { "ownerName", isBrowser ? (lower == "msedge" ? "Microsoft Edge" : "Google Chrome") : procName },
        { "appBundleId", isBrowser ? "com.google.Chrome" : ("win." + lower) },
        { "pid", (int)pid },
        { "title", title },
        { "frame", new Dictionary<string, object> { { "x", r.Left }, { "y", r.Top }, { "width", w }, { "height", h } } },
        { "displayId", "0" },
        { "displayBoundsTopLeftPx", displayBounds }
      });
      return true;
    }, IntPtr.Zero);
    return list;
  }
}
"@
$result = @{ windows = [ZTermWinEnum]::ListWindows() }
$result | ConvertTo-Json -Depth 6 -Compress
`;

export function createDefaultRemoteWindowCatalogRuntime(options: {
  platform: NodeJS.Platform;
  warmTargetCatalogOnStart?: boolean;
  runTmux: (args: string[]) => { ok: true; stdout: string };
}): RemoteWindowCatalogRuntime {
  const pythonBinary = process.env.ZTERM_ITERM2_PYTHON || 'python3';
  const runtime = createRemoteWindowCatalogRuntime({
    platform: options.platform,
    pythonBinary,
    swiftBinary: '/usr/bin/swift',
    iterm2PythonTimeoutMs: 4_000,
    appWindowCatalogTimeoutMs: 6_000,
    now: () => new Date().toISOString(),
    nowMs: () => Date.now(),
    runIterm2Python: async (script, opts) => {
      if (options.platform === 'linux' || options.platform === 'win32') {
        return JSON.stringify({ windows: [] });
      }
      const { stdout } = await execFileAsync(opts.pythonBinary, ['-c', script], {
        timeout: opts.timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
      });
      return String(stdout ?? '');
    },
    runMacosAppWindowCatalog: (script, opts) => {
      if (options.platform === 'linux') {
        return execFileAsync(pythonBinary, ['-c', LINUX_X11_WINDOW_CATALOG_PYTHON], {
          timeout: opts.timeoutMs,
          maxBuffer: 8 * 1024 * 1024,
        }).then(({ stdout }) => String(stdout ?? ''));
      }
      if (options.platform === 'win32') {
        return execFileAsync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_WINDOW_CATALOG_POWERSHELL],
          {
            timeout: opts.timeoutMs,
            maxBuffer: 8 * 1024 * 1024,
            windowsHide: true,
          },
        ).then(({ stdout }) => String(stdout ?? ''));
      }
      return new Promise((resolve, reject) => {
      const child = spawn(opts.swiftBinary, ['-'], { stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        reject(new Error(`swift catalog timed out after ${opts.timeoutMs}ms`));
      }, opts.timeoutMs);
      child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
      child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
      const emitter = child as unknown as NodeJS.EventEmitter;
      emitter.on('error', (err: Error) => { clearTimeout(timer); reject(err); });
      emitter.on('close', (code: number | null) => {
        clearTimeout(timer);
        if (code === 0) resolve(stdout);
        else reject(new Error(stderr.trim() || `swift catalog exited with code ${code}`));
      });
      child.stdin.end(script, 'utf8');
      });
    },
    runTmux: options.runTmux,
  });
  if (options.warmTargetCatalogOnStart) {
    runtime.warm();
  }
  return runtime;
}
