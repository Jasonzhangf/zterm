import { contextBridge, ipcRenderer } from 'electron';
import { LOCAL_TMUX_EVENT } from './local-tmux.js';
import {
  createDesktopGatewayPreloadApi,
  DESKTOP_GATEWAY_COMMAND_CHANNEL,
  DESKTOP_GATEWAY_EVENT_CHANNEL,
} from '@zterm/desktop-gateway';

type LocalBufferSyncRequestPayload = { knownRevision: number; localStartIndex: number; localEndIndex: number; requestStartIndex: number; requestEndIndex: number; missingRanges?: Array<{ startIndex: number; endIndex: number }> };
type LocalTerminalBufferPayload = { revision: number; startIndex: number; endIndex: number; availableStartIndex?: number; availableEndIndex?: number; cols: number; rows: number; cursorKeysApp: boolean; lines: Array<{ index: number; cells: Array<{ char: number; fg: number; bg: number; flags: number; width: number }> }> };

contextBridge.exposeInMainWorld('ztermMac', {
  platform: 'mac',
  onSystemWake: (listener: (payload: { reason: string }) => void) => {
    const handler = (_event: unknown, payload: { reason: string }) => {
      listener(payload);
    };
    ipcRenderer.on('zterm:system-wake', handler);
    return () => {
      ipcRenderer.removeListener('zterm:system-wake', handler);
    };
  },
  windowManager: {
    createWindow: () =>
      ipcRenderer.invoke('zterm:window:create') as Promise<{ ok: boolean; windowId?: string; error?: string }>,
    createWindowOnDisplay: (displayId: number, layoutPreset?: string) =>
      ipcRenderer.invoke('zterm:window:create-on-display', { displayId, layoutPreset }) as Promise<{
        ok: boolean;
        windowId?: string;
        displays?: unknown[];
        error?: string;
      }>,
    listDisplays: () =>
      ipcRenderer.invoke('zterm:displays:list') as Promise<{ ok: boolean; displays?: unknown[]; error?: string }>,
    projectDisplays: (targets: Array<{ displayId: number; layoutPreset?: string }>) =>
      ipcRenderer.invoke('zterm:displays:project', { targets }) as Promise<{ ok: boolean; projected?: unknown[]; displays?: unknown[]; error?: string }>,
    closeProjectedDisplay: (displayId: number) =>
      ipcRenderer.invoke('zterm:displays:close', { displayId }) as Promise<{ ok: boolean; closed?: boolean; displays?: unknown[]; error?: string }>,
    onDisplaysChanged: (listener: (displays: unknown[]) => void) => {
      const handler = (_event: unknown, displays: unknown[]) => {
        listener(displays);
      };
      ipcRenderer.on('zterm:displays:changed', handler);
      return () => {
        ipcRenderer.removeListener('zterm:displays:changed', handler);
      };
    },
    listInstances: () =>
      ipcRenderer.invoke('zterm:window:list-instances') as Promise<{
        ok: boolean;
        instances?: unknown[];
        displays?: unknown[];
        error?: string;
      }>,
    reportSummary: (summary: {
      windowId: string;
      panes: unknown[];
      layoutPreset?: string;
      activeAppTabTitle?: string;
    }) => ipcRenderer.invoke('zterm:window:report-summary', summary) as Promise<{ ok: boolean; instances?: unknown[] }>,
    highlightWindow: (windowId: string) =>
      ipcRenderer.invoke('zterm:window:highlight', { windowId }) as Promise<{ ok: boolean; instances?: unknown[]; error?: string }>,
    applyLayoutPreset: (windowId: string, layoutPreset: string) =>
      ipcRenderer.invoke('zterm:window:apply-layout-preset', { windowId, layoutPreset }) as Promise<{ ok: boolean; instances?: unknown[]; error?: string }>,
    onInstancesChanged: (listener: (instances: unknown[]) => void) => {
      const handler = (_event: unknown, instances: unknown[]) => {
        listener(instances);
      };
      ipcRenderer.on('zterm:window:instances-changed', handler);
      return () => {
        ipcRenderer.removeListener('zterm:window:instances-changed', handler);
      };
    },
    onHighlightFlash: (listener: (payload: { windowId: string; at: number }) => void) => {
      const handler = (_event: unknown, payload: { windowId: string; at: number }) => {
        listener(payload);
      };
      ipcRenderer.on('zterm:window:highlight-flash', handler);
      return () => {
        ipcRenderer.removeListener('zterm:window:highlight-flash', handler);
      };
    },
    onApplyLayoutPreset: (listener: (payload: { windowId: string; layoutPreset: string }) => void) => {
      const handler = (_event: unknown, payload: { windowId: string; layoutPreset: string }) => {
        listener(payload);
      };
      ipcRenderer.on('zterm:window:apply-layout-preset', handler);
      return () => {
        ipcRenderer.removeListener('zterm:window:apply-layout-preset', handler);
      };
    },
    getDisplayState: () =>
      ipcRenderer.invoke('zterm:window:get-display-state') as Promise<{ ok: boolean; state?: unknown; error?: string }>,
    toggleCollapse: () =>
      ipcRenderer.invoke('zterm:window:toggle-collapse') as Promise<{ ok: boolean; state?: unknown; error?: string }>,
    fitToDisplay: () =>
      ipcRenderer.invoke('zterm:window:fit-display') as Promise<{ ok: boolean; state?: unknown; error?: string }>,
    snapHalf: (side: 'left' | 'right') =>
      ipcRenderer.invoke('zterm:window:snap-half', { side }) as Promise<{ ok: boolean; state?: unknown; error?: string }>,
    autoFitTargets: (payload: { targetCount: number; targetAspects: number[] }) =>
      ipcRenderer.invoke('zterm:window:auto-fit-targets', payload) as Promise<{ ok: boolean; state?: unknown; error?: string }>,
    toggleFullScreen: (fullScreen?: boolean) =>
      ipcRenderer.invoke(
        'zterm:window:toggle-fullscreen',
        typeof fullScreen === 'boolean' ? { fullScreen } : undefined,
      ) as Promise<{ ok: boolean; state?: unknown; error?: string }>,
    toggleFloating: (options?: {
      floating?: boolean;
      aspectRatio?: number;
      chromeHeight?: number;
      preferredContentWidth?: number;
      preferredContentHeight?: number;
    }) =>
      ipcRenderer.invoke('zterm:window:toggle-floating', options) as Promise<{ ok: boolean; state?: unknown; error?: string }>,
    setFloatingAspectRatio: (options: { aspectRatio: number; chromeHeight?: number }) =>
      ipcRenderer.invoke('zterm:window:set-floating-aspect', options) as Promise<{ ok: boolean; state?: unknown; error?: string }>,
    setFloatingAlwaysOnTop: (options: { alwaysOnTop: boolean }) =>
      ipcRenderer.invoke('zterm:window:set-floating-always-on-top', options) as Promise<{ ok: boolean; state?: unknown; error?: string }>,
    setFloatingOrb: (options: { orb: boolean }) =>
      ipcRenderer.invoke('zterm:window:set-floating-orb', options) as Promise<{ ok: boolean; state?: unknown; error?: string }>,
    detachPaneToFloatingWindow: (payload: {
      tab: unknown;
      title: string;
      aspectRatio: number;
      chromeHeight?: number;
      preferredContentWidth?: number;
      preferredContentHeight?: number;
      layout?: unknown;
      initialOrb?: boolean;
    }) => ipcRenderer.invoke('zterm:window:detach-pane-floating', payload) as Promise<{ ok: boolean; windowId?: string; error?: string }>,
    detachTabToWindow: (payload: {
      title: string;
      tab?: unknown;
      layout?: unknown;
      displayId?: number;
    }) => ipcRenderer.invoke('zterm:window:detach-tab-window', payload) as Promise<{ ok: boolean; windowId?: string; error?: string }>,
    getFloatingPayload: (windowId?: string) =>
      ipcRenderer.invoke('zterm:window:get-floating-payload', windowId ? { windowId } : undefined) as Promise<{ ok: boolean; payload?: unknown; error?: string }>,
    onDisplayStateChanged: (listener: (state: unknown) => void) => {
      const handler = (_event: unknown, state: unknown) => {
        listener(state);
      };
      ipcRenderer.on('zterm:window:display-state', handler);
      return () => {
        ipcRenderer.removeListener('zterm:window:display-state', handler);
      };
    },
  },
  panelScreenshot: {
    captureRect: (rect: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke('zterm:panel:capture-screenshot', { rect }) as Promise<{
        ok: boolean;
        pngBase64?: string;
        width?: number;
        height?: number;
        error?: string;
      }>,
    saveToDownloads: (pngBase64: string, fileName?: string) =>
      ipcRenderer.invoke('zterm:panel:save-screenshot', { pngBase64, fileName }) as Promise<{
        ok: boolean;
        filePath?: string;
        error?: string;
      }>,
  },
  fileSystem: {
    readdir: (dirPath: string) =>
      ipcRenderer.invoke('zterm:fs:readdir', { dirPath }) as Promise<{ ok: boolean; path: string; entries: Array<{ name: string; type: string; size: number; modified: number; modifiedMs?: number; path?: string }>; error?: string }>,
    saveFile: (dirPath: string, fileName: string, dataBase64: string, options?: { avoidOverwrite?: boolean }) =>
      ipcRenderer.invoke('zterm:fs:save-file', {
        dirPath,
        fileName,
        dataBase64,
        ...(options?.avoidOverwrite ? { avoidOverwrite: true } : {}),
      }) as Promise<{ ok: boolean; path?: string; error?: string }>,
    readFile: (filePath: string) =>
      ipcRenderer.invoke('zterm:fs:read-file', { filePath }) as Promise<{ ok: boolean; dataBase64: string; size: number; error?: string }>,
    readFileChunk: (filePath: string, offset: number, length: number) =>
      ipcRenderer.invoke('zterm:fs:read-file-chunk', { filePath, offset, length }) as Promise<{ ok: boolean; data: ArrayBuffer; bytesRead: number; eof: boolean; error?: string }>,
    statFile: (filePath: string) =>
      ipcRenderer.invoke('zterm:fs:stat-file', { filePath }) as Promise<{ ok: boolean; size: number; error?: string }>,
    openWriteFile: (dirPath: string, fileName: string, options?: { append?: boolean; avoidOverwrite?: boolean }) =>
      ipcRenderer.invoke('zterm:fs:open-write-file', {
        dirPath,
        fileName,
        append: options?.append,
        ...(options?.avoidOverwrite ? { avoidOverwrite: true } : {}),
      }) as Promise<{ ok: boolean; streamId?: string; path?: string; error?: string }>,
    appendWriteFile: (streamId: string, data: ArrayBuffer | Uint8Array) =>
      ipcRenderer.invoke('zterm:fs:append-write-file', { streamId, data }) as Promise<{ ok: boolean; bytesWritten?: number; size?: number; error?: string }>,
    closeWriteFile: (streamId: string) =>
      ipcRenderer.invoke('zterm:fs:close-write-file', { streamId }) as Promise<{ ok: boolean; path?: string; size?: number; error?: string }>,
    abortWriteFile: (streamId: string) =>
      ipcRenderer.invoke('zterm:fs:abort-write-file', { streamId }) as Promise<{ ok: boolean; error?: string }>,
    mkdir: (dirPath: string) =>
      ipcRenderer.invoke('zterm:fs:mkdir', { dirPath }) as Promise<{ ok: boolean; error?: string }>,
    getDownloadDir: () =>
      ipcRenderer.invoke('zterm:fs:get-download-dir') as Promise<string>,
    selectDirectory: () =>
      ipcRenderer.invoke('zterm:fs:select-directory') as Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>,
    selectUploadEntries: () =>
      ipcRenderer.invoke('zterm:file-system:select-upload-entries') as Promise<{ ok: boolean; entries: Array<{ localPath: string; relativePath: string; fileName: string; size: number }>; canceled?: boolean; error?: string }>,
    enumerateUploadEntries: (paths: string[]) =>
      ipcRenderer.invoke('zterm:file-system:enumerate-upload-entries', { paths }) as Promise<{ ok: boolean; entries: Array<{ localPath: string; relativePath: string; fileName: string; size: number }>; error?: string }>,
  },
  localTmux: {
    listSessions: () => ipcRenderer.invoke('zterm:local-tmux:list-sessions') as Promise<string[]>,
    connect: (payload: { clientId: string; sessionName: string; cols: number; rows: number; mode?: 'active' | 'idle' }) =>
      ipcRenderer.invoke('zterm:local-tmux:connect', payload) as Promise<void>,
    disconnect: (clientId: string) =>
      ipcRenderer.invoke('zterm:local-tmux:disconnect', { clientId }) as Promise<void>,
    forceCloseForSmoke: (clientId: string) =>
      ipcRenderer.invoke('zterm:local-tmux:force-close-for-smoke', { clientId }) as Promise<void>,
    sendInput: (clientId: string, data: string) =>
      ipcRenderer.invoke('zterm:local-tmux:input', { clientId, data }) as Promise<void>,
    setActivityMode: (clientId: string, mode: 'active' | 'idle') =>
      ipcRenderer.invoke('zterm:local-tmux:set-activity-mode', { clientId, mode }) as Promise<void>,
    resize: (clientId: string, cols: number, rows: number) =>
      ipcRenderer.invoke('zterm:local-tmux:resize', { clientId, cols, rows }) as Promise<void>,
    requestBufferHead: (clientId: string) =>
      ipcRenderer.invoke('zterm:local-tmux:buffer-head-request', { clientId }) as Promise<{ sessionId: string; revision: number; latestEndIndex: number; availableStartIndex?: number; availableEndIndex?: number } | null>,
    requestBufferSync: (clientId: string, request: LocalBufferSyncRequestPayload) =>
      ipcRenderer.invoke('zterm:local-tmux:buffer-sync-request', { clientId, request }) as Promise<LocalTerminalBufferPayload | null>,
    subscribe: (
      listener: (payload: {
        clientId: string;
        message: unknown;
      }) => void,
    ) => {
      const handler = (_event: unknown, payload: { clientId: string; message: unknown }) => {
        listener(payload);
      };
      ipcRenderer.on(LOCAL_TMUX_EVENT, handler);
      return () => {
        ipcRenderer.removeListener(LOCAL_TMUX_EVENT, handler);
      };
    },
  },
  runtimeGateway: createDesktopGatewayPreloadApi(
    (channel, wire) => ipcRenderer.invoke(channel, wire),
    (channel, listener) => ipcRenderer.on(channel, listener),
    (channel, listener) => ipcRenderer.removeListener(channel, listener),
  ),
  clipboard: {
    readText: () => ipcRenderer.invoke('zterm:clipboard:read-text') as Promise<string>,
    writeText: (text: string) => ipcRenderer.invoke('zterm:clipboard:write-text', text) as Promise<void>,
    readImagePngBase64: () => ipcRenderer.invoke('zterm:clipboard:read-image-png') as Promise<string | null>,
    writeImagePngBase64: (base64: string) => ipcRenderer.invoke('zterm:clipboard:write-image-png', base64) as Promise<void>,
  },
  media: {
    askMicrophoneAccess: () => ipcRenderer.invoke('zterm:media:ask-microphone') as Promise<boolean>,
  },
  permissions: {
    checkAll: () =>
      ipcRenderer.invoke('zterm:permissions:check-all') as Promise<
        Record<string, { status: 'granted' | 'missing' | 'denied' | 'unsupported'; detail?: string }>
      >,
    request: (id: 'screen-recording' | 'accessibility' | 'microphone') =>
      ipcRenderer.invoke('zterm:permissions:request', { id }) as Promise<{
        status: 'granted' | 'missing' | 'denied' | 'unsupported';
        detail?: string;
      }>,
  },
  network: {
    listInterfaces: () => ipcRenderer.invoke('zterm:network:list-interfaces') as Promise<Array<{ name: string; address: string; kind: 'wifi' | 'ethernet' | 'tailscale' | 'other' }>>,
  },
  appUpdate: {
    getInfo: () => ipcRenderer.invoke('zterm:app-update:get-info') as Promise<{
      versionName: string;
      buildNumber: number;
      versionCode: number;
      appBundlePath: string | null;
    }>,
    checkForUpdates: (options?: { manifestUrl?: string }) => ipcRenderer.invoke('zterm:app-update:check', options) as Promise<{
      status: 'up-to-date' | 'update-available' | 'error';
      currentVersionName: string;
      currentVersionCode: number;
      manifestUrl?: string;
      latest?: {
        platform: string;
        versionName: string;
        versionCode: number;
        packageUrl: string;
        resolvedPackageUrl: string;
        publishedAt?: string;
        releaseNotes?: string;
      };
      error?: string;
    }>,
    installUpdate: (packageUrl: string) => ipcRenderer.invoke('zterm:app-update:install', { packageUrl }) as Promise<{ ok: boolean; error?: string }>,
    getStagedUpdate: () => ipcRenderer.invoke('zterm:app-update:get-staged') as Promise<{
      versionName: string;
      versionCode: number;
      packageUrl: string;
      archivePath: string;
      releaseNotes?: string;
      stagedAt: number;
    } | null>,
    stageSilentUpdate: (manifest: {
      versionName: string;
      versionCode: number;
      resolvedPackageUrl: string;
      releaseNotes?: string;
    }) => ipcRenderer.invoke('zterm:app-update:stage-silent', manifest) as Promise<{
      versionName: string;
      versionCode: number;
      packageUrl: string;
      archivePath: string;
      releaseNotes?: string;
      stagedAt: number;
    } | null>,
    onProgress: (listener: (progress: { phase: 'downloading' | 'extracting' | 'installing'; receivedBytes?: number; totalBytes?: number; percent?: number }) => void) => {
      const handler = (_event: unknown, progress: { phase: 'downloading' | 'extracting' | 'installing'; receivedBytes?: number; totalBytes?: number; percent?: number }) => {
        listener(progress);
      };
      ipcRenderer.on('zterm:app-update:progress', handler);
      return () => {
        ipcRenderer.removeListener('zterm:app-update:progress', handler);
      };
    },
  },
  menu: {
    onNewTab: (listener: () => void) => {
      const handler = () => {
        listener();
      };
      ipcRenderer.on('zterm:mac-menu:new-tab', handler);
      return () => {
        ipcRenderer.removeListener('zterm:mac-menu:new-tab', handler);
      };
    },
  },
  diagnostics: {
    writeReport: (report: unknown) =>
      ipcRenderer.invoke('zterm:diagnostics:write-report', report) as Promise<{ ok: boolean; path?: string; error?: string }>,
  },
  fileHub: {
    selectFiles: () =>
      ipcRenderer.invoke('zterm:file-hub:select-files') as Promise<{ ok: boolean; paths: string[]; canceled?: boolean; error?: string }>,
    list: () =>
      ipcRenderer.invoke('zterm:file-hub:list') as Promise<{
        ok: boolean;
        backend?: string;
        rootDir?: string;
        manifest?: {
          schemaVersion: string;
          updatedAt: string;
          items: Array<{
            itemId: string;
            fileName: string;
            bytes: number;
            sha256: string;
            sourceDevice: string;
            targetDevices: string[];
            route: string;
            storageKind: string;
            hubRelPath?: string;
            message?: string;
            agent?: string;
            createdAt: string;
            expiresAt?: string;
          }>;
        };
        error?: string;
      }>,
    put: (payload: {
      filePath: string;
      targets?: string[];
      route?: 'auto' | 'direct' | 'hub' | 't2s';
      device?: string;
      message?: string;
      agent?: string;
    }) =>
      ipcRenderer.invoke('zterm:file-hub:put', payload) as Promise<{ ok: boolean; routePlan?: { route: string; label: string; usesT2sHub: boolean }; item?: unknown; error?: string }>,
    get: (payload: { itemId: string; outDir?: string }) =>
      ipcRenderer.invoke('zterm:file-hub:get', payload) as Promise<{ ok: boolean; localPath?: string; error?: string }>,
    fetchForDelivery: (payload: { itemId: string; fileName?: string }) =>
      ipcRenderer.invoke('zterm:file-hub:fetch-for-delivery', payload) as Promise<{
        ok: boolean;
        fileName: string;
        mimeType: string;
        bytesBase64: string;
        localPath?: string;
        error?: string;
      }>,
    rm: (payload: { itemId: string }) =>
      ipcRenderer.invoke('zterm:file-hub:rm', payload) as Promise<{ ok: boolean; removedId?: string; error?: string }>,
    revealPath: (localPath: string) =>
      ipcRenderer.invoke('zterm:file-hub:reveal-path', { localPath }) as Promise<{ ok: boolean; localPath?: string; error?: string }>,
    openPath: (localPath: string) =>
      ipcRenderer.invoke('zterm:file-hub:open-path', { localPath }) as Promise<{ ok: boolean; localPath?: string; error?: string }>,
    storageList: () =>
      ipcRenderer.invoke('zterm:file-hub:storage-list') as Promise<{
        ok: boolean;
        defaultStorageDeviceId?: string | null;
        defaultStorageRoot?: string | null;
        shareDirName?: string;
        devices?: Array<{
          deviceId: string;
          daemonHostId?: string;
          displayName: string;
          storageKind: 'nas' | 'server' | 'custom';
          defaultRootPath: string;
          shareDirName: string;
          localMountPath?: string;
          connected?: boolean;
          source: 'daemon-registered' | 'account-configured';
        }>;
        error?: string;
      }>,
    storageRegister: (payload: {
      device: string;
      rootPath: string;
      storageKind?: 'nas' | 'server' | 'custom';
      shareDirName?: string;
      localMountPath?: string;
      label?: string;
      setDefault?: boolean;
    }) =>
      ipcRenderer.invoke('zterm:file-hub:storage-register', payload) as Promise<{
        ok: boolean;
        syncedToRelay?: boolean;
        device?: unknown;
        config?: unknown;
        error?: string;
      }>,
    configGet: () =>
      ipcRenderer.invoke('zterm:file-hub:config-get') as Promise<{
        ok: boolean;
        config?: {
          schemaVersion: 1;
          defaultStorageDeviceId?: string;
          defaultStorageRoot?: string;
          shareDirName: string;
          localMountRoot?: string;
          registeredStorageDevices: Array<{
            deviceId: string;
            daemonHostId?: string;
            displayName: string;
            storageKind: 'nas' | 'server' | 'custom';
            defaultRootPath: string;
            shareDirName: string;
            localMountPath?: string;
            connected?: boolean;
            source: 'daemon-registered' | 'account-configured';
          }>;
          updatedAt: string;
        };
        storageDevices?: Array<{
          deviceId: string;
          daemonHostId?: string;
          displayName: string;
          storageKind: 'nas' | 'server' | 'custom';
          defaultRootPath: string;
          shareDirName: string;
          localMountPath?: string;
          connected?: boolean;
          source: 'daemon-registered' | 'account-configured';
        }>;
        error?: string;
      }>,
    configSet: (payload: {
      deviceId?: string;
      rootPath?: string;
      shareDirName?: string;
      localMountRoot?: string;
    }) =>
      ipcRenderer.invoke('zterm:file-hub:config-set', payload) as Promise<{
        ok: boolean;
        syncedToRelay?: boolean;
        config?: unknown;
        error?: string;
      }>,
  },
  clipboardHub: {
    list: () =>
      ipcRenderer.invoke('zterm:clipboard-hub:list') as Promise<{
        ok: boolean;
        localItems: unknown[];
        sharedItems: unknown[];
        quickPhrases: unknown[];
        syncedToStorage?: boolean;
        error?: string;
      }>,
    share: (item: unknown) =>
      ipcRenderer.invoke('zterm:clipboard-hub:share', { item }) as Promise<{
        ok: boolean;
        sharedItems?: unknown[];
        syncedToStorage?: boolean;
        storageError?: string;
        error?: string;
      }>,
    savePhrase: (payload: { phraseId?: string; title: string; content: string }) =>
      ipcRenderer.invoke('zterm:clipboard-hub:save-phrase', payload) as Promise<{ ok: boolean; quickPhrases?: unknown[]; error?: string }>,
    deletePhrase: (phraseId: string) =>
      ipcRenderer.invoke('zterm:clipboard-hub:delete-phrase', { phraseId }) as Promise<{ ok: boolean; quickPhrases?: unknown[]; error?: string }>,
    clearLocal: () =>
      ipcRenderer.invoke('zterm:clipboard-hub:clear-local') as Promise<{ ok: boolean; localItems?: unknown[]; error?: string }>,
  },
  remoteWindow: {
    setShortcutCapture: (active: boolean) => ipcRenderer.send('zterm:remote-window:capture-shortcuts', active),
    logInputDiag: (entry: {
      src: string;
      phase?: string;
      code?: string;
      metaKey?: boolean;
      inputType?: string;
      textLen?: number;
      isComposing?: boolean;
      action?: string;
      active?: boolean;
    }) => ipcRenderer.send('zterm:remote-window:input-diag', entry),
    onInterceptedKey: (listener: (payload: { phase: 'down' | 'up'; key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; clipboardText?: string }) => void) => {
      const handler = (_event: unknown, payload: { phase: 'down' | 'up'; key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; clipboardText?: string }) => {
        listener(payload);
      };
      ipcRenderer.on('zterm:remote-window:intercepted-key', handler);
      return () => {
        ipcRenderer.removeListener('zterm:remote-window:intercepted-key', handler);
      };
    },
  },
});
