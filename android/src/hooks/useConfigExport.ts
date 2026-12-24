// @policy-pep
import { useState, useCallback } from 'react';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { getBrowserStorage } from '../lib/browser-storage';
import { APP_VERSION } from '../lib/app-version';
import {
  isDagpipeNativeCapable,
  runDagpipePhase6ConfigExport,
  runDagpipePhase6ConfigImport,
} from '../lib/dagpipe-native-client';
import {
  buildConfigExportPayload,
  validateConfigExportPayload,
  applyConfigImportPayload,
} from '../lib/config-export';

const CONFIG_EXPORT_DIR = 'zterm-config-export';
const CONFIG_EXPORT_FILE = 'zterm-config.json';
const CONFIG_EXPORT_PATH = `${CONFIG_EXPORT_DIR}/${CONFIG_EXPORT_FILE}`;
const CONFIG_EXPORT_DIRECTORY = Directory.Data;

async function ensureConfigExportDirectory() {
  try {
    await Filesystem.mkdir({
      path: CONFIG_EXPORT_DIR,
      directory: CONFIG_EXPORT_DIRECTORY,
      recursive: true,
    });
  } catch (error) {
    if ((!(error instanceof Error) || error.message !== 'Directory exists')) {
      throw error;
    }
  }
}

type ConfigTransferResult =
  | { ok: true; path: string; uri?: string }
  | { ok: false; error: string };

export function useConfigExport() {
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [lastError, setLastError] = useState<string | null>(null);

  const exportConfig = useCallback(async () => {
    setExporting(true);
    setLastError(null);
    try {
      if ((isDagpipeNativeCapable())) {
        const exportGate = await runDagpipePhase6ConfigExport({
          execution_id: 'config-export',
          attempt_id: '1',
          inputs: {
            'arc.config_export_request': { configId: CONFIG_EXPORT_PATH },
          },
        });
        if ((!exportGate.ok)) {
          throw new Error(`DAGpipe config export gate rejected: ${exportGate.error}`);
        }
      }
      const storage = getBrowserStorage();
      if ((!storage)) {
        throw new Error('Storage not available');
      }
      const payload = buildConfigExportPayload({
        storage,
        exportedAt: Date.now(),
        appVersion: APP_VERSION,
      });
      const json = JSON.stringify(payload, null, 2);
      await ensureConfigExportDirectory();
      const result = await Filesystem.writeFile({
        path: CONFIG_EXPORT_PATH,
        data: json,
        directory: CONFIG_EXPORT_DIRECTORY,
        encoding: Encoding.UTF8,
      });
      return { ok: true, path: CONFIG_EXPORT_PATH, uri: result.uri } satisfies ConfigTransferResult;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Export failed';
      setLastError(message);
      return { ok: false, error: message } satisfies ConfigTransferResult;
    } finally {
      setExporting(false);
    }
  }, []);

  const importConfig = useCallback(async () => {
    setImporting(true);
    setLastError(null);
    try {
      if ((isDagpipeNativeCapable())) {
        const importGate = await runDagpipePhase6ConfigImport({
          execution_id: 'config-import',
          attempt_id: '1',
          inputs: {
            'arc.config_import_request': { configId: CONFIG_EXPORT_PATH },
          },
        });
        if ((!importGate.ok)) {
          throw new Error(`DAGpipe config import gate rejected: ${importGate.error}`);
        }
      }
      const storage = getBrowserStorage();
      if ((!storage)) {
        throw new Error('Storage not available');
      }
      const result = await Filesystem.readFile({
        path: CONFIG_EXPORT_PATH,
        directory: CONFIG_EXPORT_DIRECTORY,
        encoding: Encoding.UTF8,
      });
      const json = typeof result.data === 'string' ? result.data : '';
      const payload: unknown = JSON.parse(json);
      const validated = validateConfigExportPayload(payload);
      if ((!validated)) {
        throw new Error('Invalid config file format');
      }
      applyConfigImportPayload(storage, validated);
      return { ok: true, path: CONFIG_EXPORT_PATH } satisfies ConfigTransferResult;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Import failed';
      setLastError(message);
      return { ok: false, error: message } satisfies ConfigTransferResult;
    } finally {
      setImporting(false);
    }
  }, []);

  return {
    exporting,
    importing,
    lastError,
    exportConfig,
    importConfig,
  };
}
