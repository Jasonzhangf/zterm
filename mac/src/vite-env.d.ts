/// <reference types="vite/client" />

import type { DesktopGatewayPreloadApi } from '@zterm/desktop-gateway';
import type { PanelScreenshotApi } from './app/MacPanelScreenshot';

declare global {
  interface Window {
    ztermMac: {
      platform: 'mac';
      panelScreenshot?: PanelScreenshotApi;
      windowManager?: {
        createWindow: () => Promise<{ ok: boolean; windowId?: string; error?: string }>;
      };
      fileSystem?: {
        readdir: (dirPath: string) => Promise<{ ok: boolean; path: string; entries: Array<{ name: string; type: 'file' | 'directory'; size: number; modified: number; modifiedMs?: number; path?: string }>; error?: string }>;
        saveFile: (dirPath: string, fileName: string, dataBase64: string) => Promise<{ ok: boolean; path?: string; error?: string }>;
        readFile: (filePath: string) => Promise<{ ok: boolean; dataBase64: string; size: number; error?: string }>;
        mkdir: (dirPath: string) => Promise<{ ok: boolean; error?: string }>;
        getDownloadDir: () => Promise<string>;
        selectDirectory: () => Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>;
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
          route?: 'auto' | 'direct' | 't2s';
          message?: string;
          agent?: string;
        }) => Promise<{
          ok: boolean;
          routePlan?: { route: string; label: string; usesT2sHub: boolean };
          item?: unknown;
          error?: string;
        }>;
        get: (payload: { itemId: string; outDir?: string }) => Promise<{ ok: boolean; localPath?: string; error?: string }>;
        rm: (payload: { itemId: string }) => Promise<{ ok: boolean; removedId?: string; error?: string }>;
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
