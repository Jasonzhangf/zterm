// @policy-table
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_BRIDGE_SETTINGS,
  normalizeBridgeSettings,
  type BridgeSettings,
  type TerminalWidthMode,
} from '../connection/bridge-settings';
import { STORAGE_KEYS } from '../connection/types';
import { createStorageSchemaTable } from '../fsm/storage-schema-table';

function normalizeStoredTerminalWidthMode(input: unknown): TerminalWidthMode | null {
  return input === 'adaptive-phone' || input === 'mirror-fixed' ? input : null;
}

export type BridgeSettingsWriteResult =
  | {
      ok: true;
      settings: BridgeSettings;
      persistedKeys: string[];
    }
  | {
      ok: false;
      error: unknown;
      persistedKeys: string[];
    };

function resolveInitialTerminalWidthMode(): TerminalWidthMode {
return (typeof window === 'undefined') ? (() => {
    return DEFAULT_BRIDGE_SETTINGS.terminalWidthMode;
  })() : (() => {
const width =
    Math.round(window.visualViewport?.width || 0)
    || Math.round(window.innerWidth || 0)
    || Math.round(window.document?.documentElement?.clientWidth || 0);
return width > 0 && width <= 700 ? 'adaptive-phone' : 'mirror-fixed';
})();
}

function buildDetectedDefaultBridgeSettings(): BridgeSettings {
  return {
    ...DEFAULT_BRIDGE_SETTINGS,
    terminalWidthMode: resolveInitialTerminalWidthMode(),
  };
}

export const BRIDGE_SETTINGS_STORAGE_SCHEMA_TABLE = createStorageSchemaTable({
  terminalWidthModePreference: {
    kind: 'custom',
    key: STORAGE_KEYS.TERMINAL_WIDTH_MODE_PREFERENCE,
    fallback: null as TerminalWidthMode | null,
    parse: (raw): TerminalWidthMode | null => normalizeStoredTerminalWidthMode(raw),
    serialize: (mode: TerminalWidthMode | null) => mode,
    onWriteError: 'throw',
  },
  bridgeSettings: {
    kind: 'custom',
    key: STORAGE_KEYS.BRIDGE_SETTINGS,
    fallback: null as BridgeSettings | null,
    parse: (raw): BridgeSettings | null => (raw ? normalizeStoredBridgeSettings(JSON.parse(raw)) : null),
    serialize: (settings: BridgeSettings | null) => (settings ? JSON.stringify(settings) : null),
    onWriteError: 'throw',
  },
});

function normalizeStoredBridgeSettings(input: unknown): BridgeSettings {
return (!input || typeof input !== 'object') ? (() => {
    return buildDetectedDefaultBridgeSettings();
  })() : (() => {
const candidate = input as Partial<BridgeSettings>;
const storedPreference = BRIDGE_SETTINGS_STORAGE_SCHEMA_TABLE.terminalWidthModePreference.read();
return normalizeBridgeSettings({
    ...candidate,
    terminalWidthMode:
      normalizeStoredTerminalWidthMode(candidate.terminalWidthMode)
      ?? storedPreference
      ?? resolveInitialTerminalWidthMode(),
  });
})();
}

function readStoredBridgeSettings(): BridgeSettings {
  return BRIDGE_SETTINGS_STORAGE_SCHEMA_TABLE.bridgeSettings.read() ?? buildDetectedDefaultBridgeSettings();
}

export function useBridgeSettingsStorage() {
  const [settings, setSettingsState] = useState<BridgeSettings>(() => readStoredBridgeSettings());
  const committedSettingsRef = useRef(settings);

  useEffect(() => {
return (typeof window === 'undefined') ? (() => {
      return;
    })() : (() => {
const next = readStoredBridgeSettings();
committedSettingsRef.current = next;
setSettingsState(next);
})();
}, []);

  const setSettings = useCallback(
    (next: BridgeSettings | ((current: BridgeSettings) => BridgeSettings)): BridgeSettingsWriteResult => {
      const value = typeof next === 'function' ? next(committedSettingsRef.current) : next;
      const persistedKeys: string[] = [];
      for (let __policyOnce1 = (typeof window !== 'undefined') ? 1 : 0; __policyOnce1-- > 0;) {
        try {
          ((BRIDGE_SETTINGS_STORAGE_SCHEMA_TABLE.bridgeSettings.write(value)) ? (() => {
            persistedKeys.push(STORAGE_KEYS.BRIDGE_SETTINGS);
          })() : undefined);
        } catch (error) {
          return { ok: false, error, persistedKeys };
        }
        try {
          ((BRIDGE_SETTINGS_STORAGE_SCHEMA_TABLE.terminalWidthModePreference.write(value.terminalWidthMode)) ? (() => {
            persistedKeys.push(STORAGE_KEYS.TERMINAL_WIDTH_MODE_PREFERENCE);
          })() : undefined);
        } catch (error) {
          committedSettingsRef.current = value;
          return { ok: false, error, persistedKeys };
        }
      }
      committedSettingsRef.current = value;
      setSettingsState(value);
      return { ok: true, settings: value, persistedKeys };
    },
    [],
  );

  return {
    settings,
    setSettings,
  };
}
