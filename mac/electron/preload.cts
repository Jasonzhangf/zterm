const { contextBridge, ipcRenderer, webUtils } = require('electron');
const LOCAL_TMUX_EVENT = 'zterm:local-tmux-event';
type LocalTmuxPayload = { clientId: string; message: unknown };
type LocalTmuxConnectPayload = { clientId: string; sessionName: string; cols: number; rows: number; mode?: 'active' | 'idle' };
type LocalTmuxRequestPayload = { knownRevision: number; localStartIndex: number; localEndIndex: number; requestStartIndex: number; requestEndIndex: number; missingRanges?: Array<{ startIndex: number; endIndex: number }> };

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
    createWindow: () => ipcRenderer.invoke('zterm:window:create'),
    createWindowOnDisplay: (displayId: number, layoutPreset?: string) =>
      ipcRenderer.invoke('zterm:window:create-on-display', { displayId, layoutPreset }),
    listDisplays: () => ipcRenderer.invoke('zterm:displays:list'),
    projectDisplays: (targets: Array<{ displayId: number; layoutPreset?: string }>) =>
      ipcRenderer.invoke('zterm:displays:project', { targets }),
    closeProjectedDisplay: (displayId: number) =>
      ipcRenderer.invoke('zterm:displays:close', { displayId }),
    onDisplaysChanged: (listener: (displays: unknown[]) => void) => {
      const handler = (_event: unknown, displays: unknown[]) => {
        listener(displays);
      };
      ipcRenderer.on('zterm:displays:changed', handler);
      return () => {
        ipcRenderer.removeListener('zterm:displays:changed', handler);
      };
    },
    listInstances: () => ipcRenderer.invoke('zterm:window:list-instances'),
    reportSummary: (summary: {
      windowId: string;
      panes: unknown[];
      layoutPreset?: string;
      activeAppTabTitle?: string;
    }) => ipcRenderer.invoke('zterm:window:report-summary', summary),
    highlightWindow: (windowId: string) => ipcRenderer.invoke('zterm:window:highlight', { windowId }),
    applyLayoutPreset: (windowId: string, layoutPreset: string) =>
      ipcRenderer.invoke('zterm:window:apply-layout-preset', { windowId, layoutPreset }),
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
    getDisplayState: () => ipcRenderer.invoke('zterm:window:get-display-state'),
    toggleCollapse: () => ipcRenderer.invoke('zterm:window:toggle-collapse'),
    fitToDisplay: () => ipcRenderer.invoke('zterm:window:fit-display'),
    snapHalf: (side: 'left' | 'right') => ipcRenderer.invoke('zterm:window:snap-half', { side }),
    autoFitTargets: (payload: { targetCount: number; targetAspects: number[] }) =>
      ipcRenderer.invoke('zterm:window:auto-fit-targets', payload),
    toggleFullScreen: (fullScreen?: boolean) =>
      ipcRenderer.invoke('zterm:window:toggle-fullscreen', typeof fullScreen === 'boolean' ? { fullScreen } : undefined),
    toggleFloating: (options?: {
      floating?: boolean;
      aspectRatio?: number;
      chromeHeight?: number;
      preferredContentWidth?: number;
      preferredContentHeight?: number;
    }) =>
      ipcRenderer.invoke('zterm:window:toggle-floating', options),
    setFloatingAspectRatio: (options: { aspectRatio: number; chromeHeight?: number }) =>
      ipcRenderer.invoke('zterm:window:set-floating-aspect', options),
    setFloatingAlwaysOnTop: (options: { alwaysOnTop: boolean }) =>
      ipcRenderer.invoke('zterm:window:set-floating-always-on-top', options),
    setFloatingOrb: (options: { orb: boolean }) =>
      ipcRenderer.invoke('zterm:window:set-floating-orb', options),
    detachPaneToFloatingWindow: (payload: {
      tab: unknown;
      title: string;
      aspectRatio: number;
      chromeHeight?: number;
      preferredContentWidth?: number;
      preferredContentHeight?: number;
      layout?: unknown;
      initialOrb?: boolean;
    }) => ipcRenderer.invoke('zterm:window:detach-pane-floating', payload),
    detachTabToWindow: (payload: {
      title: string;
      tab?: unknown;
      layout?: unknown;
      displayId?: number;
    }) => ipcRenderer.invoke('zterm:window:detach-tab-window', payload),
    getFloatingPayload: (windowId?: string) =>
      ipcRenderer.invoke('zterm:window:get-floating-payload', windowId ? { windowId } : undefined),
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
      ipcRenderer.invoke('zterm:panel:capture-screenshot', { rect }),
    saveToDownloads: (pngBase64: string, fileName?: string) =>
      ipcRenderer.invoke('zterm:panel:save-screenshot', { pngBase64, fileName }),
  },
  clipboard: {
    readText: () => ipcRenderer.invoke('zterm:clipboard:read-text'),
    writeText: (text: string) => ipcRenderer.invoke('zterm:clipboard:write-text', text),
    readImagePngBase64: () => ipcRenderer.invoke('zterm:clipboard:read-image-png'),
    writeImagePngBase64: (base64: string) => ipcRenderer.invoke('zterm:clipboard:write-image-png', base64),
  },
  media: {
    askMicrophoneAccess: () => ipcRenderer.invoke('zterm:media:ask-microphone'),
  },
  permissions: {
    checkAll: () => ipcRenderer.invoke('zterm:permissions:check-all'),
    request: (id: 'screen-recording' | 'accessibility' | 'microphone') =>
      ipcRenderer.invoke('zterm:permissions:request', { id }),
  },
  appUpdate: {
    getInfo: () => ipcRenderer.invoke('zterm:app-update:get-info'),
    checkForUpdates: (options?: { manifestUrl?: string }) => ipcRenderer.invoke('zterm:app-update:check', options),
    installUpdate: (packageUrl: string) => ipcRenderer.invoke('zterm:app-update:install', { packageUrl }),
    getStagedUpdate: () => ipcRenderer.invoke('zterm:app-update:get-staged'),
    stageSilentUpdate: (manifest: { versionName: string; versionCode: number; resolvedPackageUrl: string; releaseNotes?: string }) =>
      ipcRenderer.invoke('zterm:app-update:stage-silent', manifest),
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
  fileSystem: {
    readdir: (dirPath: string) => ipcRenderer.invoke('zterm:fs:readdir', { dirPath }),
    saveFile: (dirPath: string, fileName: string, dataBase64: string, options?: { avoidOverwrite?: boolean }) =>
      ipcRenderer.invoke('zterm:fs:save-file', {
        dirPath,
        fileName,
        dataBase64,
        ...(options?.avoidOverwrite ? { avoidOverwrite: true } : {}),
      }),
    readFile: (filePath: string) => ipcRenderer.invoke('zterm:fs:read-file', { filePath }),
    readFileChunk: (filePath: string, offset: number, length: number) =>
      ipcRenderer.invoke('zterm:fs:read-file-chunk', { filePath, offset, length }),
    statFile: (filePath: string) =>
      ipcRenderer.invoke('zterm:fs:stat-file', { filePath }),
    openWriteFile: (dirPath: string, fileName: string, options?: { append?: boolean; avoidOverwrite?: boolean }) =>
      ipcRenderer.invoke('zterm:fs:open-write-file', {
        dirPath,
        fileName,
        append: options?.append,
        ...(options?.avoidOverwrite ? { avoidOverwrite: true } : {}),
      }),
    appendWriteFile: (streamId: string, data: ArrayBuffer | Uint8Array) =>
      ipcRenderer.invoke('zterm:fs:append-write-file', { streamId, data }),
    closeWriteFile: (streamId: string) =>
      ipcRenderer.invoke('zterm:fs:close-write-file', { streamId }),
    abortWriteFile: (streamId: string) =>
      ipcRenderer.invoke('zterm:fs:abort-write-file', { streamId }),
    mkdir: (dirPath: string) => ipcRenderer.invoke('zterm:fs:mkdir', { dirPath }),
    getDownloadDir: () => ipcRenderer.invoke('zterm:fs:get-download-dir'),
    selectDirectory: () => ipcRenderer.invoke('zterm:fs:select-directory'),
    selectUploadEntries: () => ipcRenderer.invoke('zterm:file-system:select-upload-entries'),
    enumerateUploadEntries: (paths: string[]) =>
      ipcRenderer.invoke('zterm:file-system:enumerate-upload-entries', { paths }),
  },
  localTmux: {
    listSessions: () => ipcRenderer.invoke('zterm:local-tmux:list-sessions'),
    connect: (payload: LocalTmuxConnectPayload) => ipcRenderer.invoke('zterm:local-tmux:connect', payload),
    disconnect: (clientId: string) => ipcRenderer.invoke('zterm:local-tmux:disconnect', { clientId }),
    forceCloseForSmoke: (clientId: string) => ipcRenderer.invoke('zterm:local-tmux:force-close-for-smoke', { clientId }),
    sendInput: (clientId: string, data: string) => ipcRenderer.invoke('zterm:local-tmux:input', { clientId, data }),
    setActivityMode: (clientId: string, mode: 'active' | 'idle') => ipcRenderer.invoke('zterm:local-tmux:set-activity-mode', { clientId, mode }),
    resize: (clientId: string, cols: number, rows: number) => ipcRenderer.invoke('zterm:local-tmux:resize', { clientId, cols, rows }),
    requestBufferHead: (clientId: string) => ipcRenderer.invoke('zterm:local-tmux:buffer-head-request', { clientId }),
    requestBufferSync: (clientId: string, request: LocalTmuxRequestPayload) => ipcRenderer.invoke('zterm:local-tmux:buffer-sync-request', { clientId, request }),
    subscribe: (listener: (payload: LocalTmuxPayload) => void) => {
      const handler = (_event: unknown, payload: LocalTmuxPayload) => {
        listener(payload);
      };
      ipcRenderer.on(LOCAL_TMUX_EVENT, handler);
      return () => {
        ipcRenderer.removeListener(LOCAL_TMUX_EVENT, handler);
      };
    },
  },
  diagnostics: {
    writeReport: (report: unknown) => ipcRenderer.invoke('zterm:diagnostics:write-report', report),
  },
  fileHub: {
    selectFiles: () => ipcRenderer.invoke('zterm:file-hub:select-files'),
    list: () => ipcRenderer.invoke('zterm:file-hub:list'),
    put: (payload: { filePath: string; targets?: string[]; route?: 'auto' | 'direct' | 'hub' | 't2s'; device?: string; message?: string; agent?: string }) =>
      ipcRenderer.invoke('zterm:file-hub:put', payload),
    get: (payload: { itemId: string; outDir?: string }) =>
      ipcRenderer.invoke('zterm:file-hub:get', payload),
    fetchForDelivery: (payload: { itemId: string; fileName?: string }) =>
      ipcRenderer.invoke('zterm:file-hub:fetch-for-delivery', payload),
    rm: (payload: { itemId: string }) => ipcRenderer.invoke('zterm:file-hub:rm', payload),
    revealPath: (localPath: string) => ipcRenderer.invoke('zterm:file-hub:reveal-path', { localPath }),
    openPath: (localPath: string) => ipcRenderer.invoke('zterm:file-hub:open-path', { localPath }),
    storageList: () => ipcRenderer.invoke('zterm:file-hub:storage-list'),
    storageRegister: (payload: {
      device: string;
      rootPath: string;
      storageKind?: 'nas' | 'server' | 'custom';
      shareDirName?: string;
      localMountPath?: string;
      label?: string;
      setDefault?: boolean;
    }) => ipcRenderer.invoke('zterm:file-hub:storage-register', payload),
    configGet: () => ipcRenderer.invoke('zterm:file-hub:config-get'),
    configSet: (payload: { deviceId?: string; rootPath?: string; shareDirName?: string; localMountRoot?: string }) =>
      ipcRenderer.invoke('zterm:file-hub:config-set', payload),
    getPathForFile: (file: File) => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return '';
      }
    },
    stageDrop: (paths: string[]) => ipcRenderer.invoke('zterm:file-hub:stage-drop', { paths }),
    recentInbox: () => ipcRenderer.invoke('zterm:file-hub:recent-inbox'),
    toggleOrb: () => ipcRenderer.invoke('zterm:file-hub:toggle-orb'),
    clearBadge: () => ipcRenderer.invoke('zterm:file-hub:clear-badge'),
    onStagedDrop: (listener: (payload: { paths: string[] }) => void) => {
      const handler = (_event: unknown, payload: { paths: string[] }) => listener(payload);
      ipcRenderer.on('zterm:file-hub:staged-drop', handler);
      return () => ipcRenderer.removeListener('zterm:file-hub:staged-drop', handler);
    },
    onInboxArrived: (listener: (payload: { items: Array<{ fileName: string; localPath: string; bytes: number; arrivedAtMs: number }> }) => void) => {
      const handler = (_event: unknown, payload: { items: Array<{ fileName: string; localPath: string; bytes: number; arrivedAtMs: number }> }) => listener(payload);
      ipcRenderer.on('zterm:file-hub:inbox-arrived', handler);
      return () => ipcRenderer.removeListener('zterm:file-hub:inbox-arrived', handler);
    },
  },
  clipboardHub: {
    list: () => ipcRenderer.invoke('zterm:clipboard-hub:list'),
    share: (item: unknown) => ipcRenderer.invoke('zterm:clipboard-hub:share', { item }),
    savePhrase: (payload: { phraseId?: string; title: string; content: string }) =>
      ipcRenderer.invoke('zterm:clipboard-hub:save-phrase', payload),
    deletePhrase: (phraseId: string) => ipcRenderer.invoke('zterm:clipboard-hub:delete-phrase', { phraseId }),
    clearLocal: () => ipcRenderer.invoke('zterm:clipboard-hub:clear-local'),
  },
});
