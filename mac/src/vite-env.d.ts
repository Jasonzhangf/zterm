/// <reference types="vite/client" />

import type { DesktopGatewayPreloadApi } from '@zterm/desktop-gateway';
import type { PanelScreenshotApi } from './app/MacPanelScreenshot';
import type {
  MacDisplayPaneLayoutPreset,
  MacLocalDisplayInfo,
  MacWindowDisplayState,
} from './app/window/display-projection-operator';

export interface MacWindowPaneSummaryInfo {
  paneId: string;
  tabId: string;
  kind: 'tui' | 'remote-stream' | 'web' | 'empty';
  title: string;
  hostName?: string;
  hostEndpoint?: string;
  targetLabel?: string;
  streamActive?: boolean;
}

export interface MacWindowInstanceSummaryInfo {
  windowId: string;
  title: string;
  displayId: number | null;
  displayLabel: string;
  layoutPreset?: string;
  collapsed: boolean;
  fullScreen: boolean;
  alwaysOnTop?: boolean;
  floating?: boolean;
  floatingOrb?: boolean;
  focused: boolean;
  lastFocusedAt: number;
  panes: MacWindowPaneSummaryInfo[];
}

declare global {
  interface Window {
    ztermMac: {
      platform: 'mac';
      onSystemWake?: (listener: (payload: { reason: string }) => void) => () => void;
      panelScreenshot?: PanelScreenshotApi;
      windowManager?: {
        createWindow: () => Promise<{ ok: boolean; windowId?: string; error?: string }>;
        createWindowOnDisplay?: (
          displayId: number,
          layoutPreset?: MacDisplayPaneLayoutPreset,
        ) => Promise<{ ok: boolean; windowId?: string; displays?: MacLocalDisplayInfo[]; error?: string }>;
        listDisplays?: () => Promise<{ ok: boolean; displays?: MacLocalDisplayInfo[]; error?: string }>;
        projectDisplays?: (
          targets: Array<{ displayId: number; layoutPreset?: MacDisplayPaneLayoutPreset }>,
        ) => Promise<{ ok: boolean; projected?: Array<{ windowId: string; displayId: number; reused: boolean }>; displays?: MacLocalDisplayInfo[]; error?: string }>;
        closeProjectedDisplay?: (
          displayId: number,
        ) => Promise<{ ok: boolean; closed?: boolean; displays?: MacLocalDisplayInfo[]; error?: string }>;
        onDisplaysChanged?: (listener: (displays: MacLocalDisplayInfo[]) => void) => () => void;
        listInstances?: () => Promise<{
          ok: boolean;
          instances?: MacWindowInstanceSummaryInfo[];
          displays?: MacLocalDisplayInfo[];
          error?: string;
        }>;
        reportSummary?: (summary: {
          windowId: string;
          panes: MacWindowPaneSummaryInfo[];
          layoutPreset?: string;
          activeAppTabTitle?: string;
        }) => Promise<{ ok: boolean; instances?: MacWindowInstanceSummaryInfo[] }>;
        highlightWindow?: (windowId: string) => Promise<{ ok: boolean; instances?: MacWindowInstanceSummaryInfo[]; error?: string }>;
        applyLayoutPreset?: (windowId: string, layoutPreset: MacDisplayPaneLayoutPreset) => Promise<{ ok: boolean; instances?: MacWindowInstanceSummaryInfo[]; error?: string }>;
        onInstancesChanged?: (listener: (instances: MacWindowInstanceSummaryInfo[]) => void) => () => void;
        onHighlightFlash?: (listener: (payload: { windowId: string; at: number }) => void) => () => void;
        onApplyLayoutPreset?: (listener: (payload: { windowId: string; layoutPreset: MacDisplayPaneLayoutPreset }) => void) => () => void;
        getDisplayState?: () => Promise<{ ok: boolean; state?: MacWindowDisplayState; error?: string }>;
        toggleCollapse?: () => Promise<{ ok: boolean; state?: MacWindowDisplayState; error?: string }>;
        fitToDisplay?: () => Promise<{ ok: boolean; state?: MacWindowDisplayState; error?: string }>;
        snapHalf?: (side: 'left' | 'right') => Promise<{ ok: boolean; state?: MacWindowDisplayState; error?: string }>;
        autoFitTargets?: (payload: {
          targetCount: number;
          targetAspects: number[];
        }) => Promise<{ ok: boolean; state?: MacWindowDisplayState; error?: string }>;
        toggleFullScreen?: (
          fullScreen?: boolean,
        ) => Promise<{ ok: boolean; state?: MacWindowDisplayState; error?: string }>;
        toggleFloating?: (
          options?: {
            floating?: boolean;
            aspectRatio?: number;
            chromeHeight?: number;
            preferredContentWidth?: number;
            preferredContentHeight?: number;
          },
        ) => Promise<{ ok: boolean; state?: MacWindowDisplayState; error?: string }>;
        setFloatingAspectRatio?: (
          options: { aspectRatio: number; chromeHeight?: number },
        ) => Promise<{ ok: boolean; state?: MacWindowDisplayState; error?: string }>;
        setFloatingAlwaysOnTop?: (
          options: { alwaysOnTop: boolean },
        ) => Promise<{ ok: boolean; state?: MacWindowDisplayState; error?: string }>;
        setFloatingOrb?: (
          options: { orb: boolean },
        ) => Promise<{ ok: boolean; state?: MacWindowDisplayState; error?: string }>;
        detachPaneToFloatingWindow?: (payload: {
          tab: unknown;
          title: string;
          aspectRatio: number;
          chromeHeight?: number;
          preferredContentWidth?: number;
          preferredContentHeight?: number;
          layout?: unknown;
          initialOrb?: boolean;
        }) => Promise<{ ok: boolean; windowId?: string; error?: string }>;
        detachTabToWindow?: (payload: {
          title: string;
          tab?: unknown;
          layout?: unknown;
          displayId?: number;
        }) => Promise<{ ok: boolean; windowId?: string; error?: string }>;
        getFloatingPayload?: (
          windowId?: string,
        ) => Promise<{
          ok: boolean;
          payload?: {
            tab: unknown;
            title: string;
            aspectRatio: number;
            chromeHeight: number;
            sourceWindowId?: string;
            layout?: unknown;
          } | null;
          error?: string;
        }>;
        onDisplayStateChanged?: (listener: (state: MacWindowDisplayState) => void) => () => void;
      };
      fileSystem?: {
        readdir: (dirPath: string) => Promise<{ ok: boolean; path: string; entries: Array<{ name: string; type: 'file' | 'directory'; size: number; modified: number; modifiedMs?: number; path?: string }>; error?: string }>;
        saveFile: (dirPath: string, fileName: string, dataBase64: string, options?: { avoidOverwrite?: boolean }) => Promise<{ ok: boolean; path?: string; error?: string }>;
        readFile: (filePath: string) => Promise<{ ok: boolean; dataBase64: string; size: number; error?: string }>;
        readFileChunk?: (filePath: string, offset: number, length: number) => Promise<{ ok: boolean; data: ArrayBuffer; bytesRead: number; eof: boolean; error?: string }>;
        statFile?: (filePath: string) => Promise<{ ok: boolean; size: number; error?: string }>;
        openWriteFile?: (dirPath: string, fileName: string, options?: { append?: boolean; avoidOverwrite?: boolean }) => Promise<{ ok: boolean; streamId?: string; path?: string; error?: string }>;
        appendWriteFile?: (streamId: string, data: ArrayBuffer | Uint8Array) => Promise<{ ok: boolean; bytesWritten?: number; size?: number; error?: string }>;
        closeWriteFile?: (streamId: string) => Promise<{ ok: boolean; path?: string; size?: number; error?: string }>;
        abortWriteFile?: (streamId: string) => Promise<{ ok: boolean; error?: string }>;
        mkdir: (dirPath: string) => Promise<{ ok: boolean; error?: string }>;
        getDownloadDir: () => Promise<string>;
        selectDirectory: () => Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
        selectUploadEntries?: () => Promise<{ ok: boolean; entries: Array<{ localPath: string; relativePath: string; fileName: string; size: number }>; canceled?: boolean; error?: string }>;
        enumerateUploadEntries?: (paths: string[]) => Promise<{ ok: boolean; entries: Array<{ localPath: string; relativePath: string; fileName: string; size: number }>; error?: string }>;
      };
      localTmux: {
        listSessions: () => Promise<string[]>;
        connect: (payload: { clientId: string; sessionName: string; cols: number; rows: number; mode?: 'active' | 'idle' }) => Promise<void>;
        disconnect: (clientId: string) => Promise<void>;
        forceCloseForSmoke?: (clientId: string) => Promise<void>;
        sendInput: (clientId: string, data: string) => Promise<void>;
        setActivityMode: (clientId: string, mode: 'active' | 'idle') => Promise<void>;
        resize: (clientId: string, cols: number, rows: number) => Promise<void>;
        requestBufferHead: (clientId: string) => Promise<{ sessionId: string; revision: number; latestEndIndex: number; availableStartIndex?: number; availableEndIndex?: number } | null>;
        requestBufferSync: (clientId: string, request: { knownRevision: number; localStartIndex: number; localEndIndex: number; requestStartIndex: number; requestEndIndex: number; missingRanges?: Array<{ startIndex: number; endIndex: number }> }) => Promise<{ revision: number; startIndex: number; endIndex: number; availableStartIndex?: number; availableEndIndex?: number; cols: number; rows: number; cursorKeysApp: boolean; lines: Array<{ index: number; cells: Array<{ char: number; fg: number; bg: number; flags: number; width: number }> }> } | null>;
        subscribe: (
          listener: (payload: {
            clientId: string;
            message: unknown;
          }) => void,
        ) => () => void;
      };
      runtimeGateway: DesktopGatewayPreloadApi;
      fs?: {
        readdir: (dirPath: string) => Promise<{ ok: boolean; path: string; entries: Array<{ name: string; type: 'file' | 'directory'; size: number; modified: number; modifiedMs: number; path: string }>; error?: string }>;
        saveFile: (dirPath: string, fileName: string, dataBase64: string, options?: { avoidOverwrite?: boolean }) => Promise<{ ok: boolean; path?: string; error?: string }>;
        readFile: (filePath: string) => Promise<{ ok: boolean; dataBase64: string; size: number; error?: string }>;
        readFileChunk?: (filePath: string, offset: number, length: number) => Promise<{ ok: boolean; data: ArrayBuffer; bytesRead: number; eof: boolean; error?: string }>;
        statFile?: (filePath: string) => Promise<{ ok: boolean; size: number; error?: string }>;
        openWriteFile?: (dirPath: string, fileName: string, options?: { append?: boolean; avoidOverwrite?: boolean }) => Promise<{ ok: boolean; streamId?: string; path?: string; error?: string }>;
        appendWriteFile?: (streamId: string, data: ArrayBuffer | Uint8Array) => Promise<{ ok: boolean; bytesWritten?: number; size?: number; error?: string }>;
        closeWriteFile?: (streamId: string) => Promise<{ ok: boolean; path?: string; size?: number; error?: string }>;
        abortWriteFile?: (streamId: string) => Promise<{ ok: boolean; error?: string }>;
        mkdir: (dirPath: string) => Promise<{ ok: boolean; error?: string }>;
        getDownloadDir: () => Promise<string>;
        selectDirectory: () => Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
        selectUploadEntries?: () => Promise<{ ok: boolean; entries: Array<{ localPath: string; relativePath: string; fileName: string; size: number }>; canceled?: boolean; error?: string }>;
        enumerateUploadEntries?: (paths: string[]) => Promise<{ ok: boolean; entries: Array<{ localPath: string; relativePath: string; fileName: string; size: number }>; error?: string }>;
      };
      fileHub?: {
        selectFiles: () => Promise<{ ok: boolean; paths: string[]; canceled?: boolean; error?: string }>;
        list: () => Promise<{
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
        }>;
        put: (payload: {
          filePath: string;
          targets?: string[];
          route?: 'auto' | 'direct' | 'hub' | 't2s';
          device?: string;
          message?: string;
          agent?: string;
        }) => Promise<{
          ok: boolean;
          routePlan?: { route: string; label: string; usesT2sHub: boolean };
          item?: unknown;
          error?: string;
        }>;
        get: (payload: { itemId: string; outDir?: string }) => Promise<{ ok: boolean; localPath?: string; error?: string }>;
        fetchForDelivery?: (payload: { itemId: string; fileName?: string }) => Promise<{
          ok: boolean;
          fileName: string;
          mimeType: string;
          bytesBase64: string;
          localPath?: string;
          error?: string;
        }>;
        rm: (payload: { itemId: string }) => Promise<{ ok: boolean; removedId?: string; error?: string }>;
        revealPath?: (localPath: string) => Promise<{ ok: boolean; localPath?: string; error?: string }>;
        openPath?: (localPath: string) => Promise<{ ok: boolean; localPath?: string; error?: string }>;
        storageList?: () => Promise<{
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
        }>;
        storageRegister?: (payload: {
          device: string;
          rootPath: string;
          storageKind?: 'nas' | 'server' | 'custom';
          shareDirName?: string;
          localMountPath?: string;
          label?: string;
          setDefault?: boolean;
        }) => Promise<{
          ok: boolean;
          syncedToRelay?: boolean;
          device?: {
            deviceId: string;
            daemonHostId?: string;
            displayName: string;
            storageKind: 'nas' | 'server' | 'custom';
            defaultRootPath: string;
            shareDirName: string;
            localMountPath?: string;
            connected?: boolean;
            source: 'daemon-registered' | 'account-configured';
          };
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
          error?: string;
        }>;
        configGet?: () => Promise<{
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
        }>;
        configSet?: (payload: {
          deviceId?: string;
          rootPath?: string;
          shareDirName?: string;
          localMountRoot?: string;
        }) => Promise<{
          ok: boolean;
          syncedToRelay?: boolean;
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
          error?: string;
        }>;
        getPathForFile?: (file: File) => string;
        stageDrop?: (paths: string[]) => Promise<{ ok: boolean; count: number }>;
        recentInbox?: () => Promise<{ ok: boolean; items: Array<{ fileName: string; localPath: string; bytes: number; arrivedAtMs: number }> }>;
        toggleOrb?: () => Promise<{ ok: boolean; visible: boolean }>;
        clearBadge?: () => Promise<{ ok: boolean }>;
        onStagedDrop?: (listener: (payload: { paths: string[] }) => void) => () => void;
        onInboxArrived?: (listener: (payload: { items: Array<{ fileName: string; localPath: string; bytes: number; arrivedAtMs: number }> }) => void) => () => void;
      };
      clipboardHub?: {
        list: () => Promise<{
          ok: boolean;
          localItems: Array<{
            entryId: string;
            kind: 'text' | 'image';
            text?: string;
            imagePngBase64?: string;
            sourceDevice: string;
            createdAt: string;
            updatedAtMs: number;
            shared?: boolean;
          }>;
          sharedItems: Array<{
            entryId: string;
            kind: 'text' | 'image';
            text?: string;
            imagePngBase64?: string;
            sourceDevice: string;
            createdAt: string;
            updatedAtMs: number;
            shared?: boolean;
          }>;
          quickPhrases: Array<{
            phraseId: string;
            title: string;
            content: string;
            createdAt: string;
            updatedAt: string;
          }>;
          error?: string;
        }>;
        share: (item: unknown) => Promise<{ ok: boolean; sharedItems?: unknown[]; error?: string }>;
        savePhrase: (payload: { phraseId?: string; title: string; content: string }) => Promise<{ ok: boolean; quickPhrases?: unknown[]; error?: string }>;
        deletePhrase: (phraseId: string) => Promise<{ ok: boolean; quickPhrases?: unknown[]; error?: string }>;
        clearLocal: () => Promise<{ ok: boolean; localItems?: unknown[]; error?: string }>;
      };
    };
  }
}

export {};
