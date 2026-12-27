import { fileIo, fileUri } from '@kit.CoreFileKit';
import { common, Want, wantConstant } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { uniformTypeDescriptor } from '@kit.ArkData';
import { systemShare } from '@kit.ShareKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  decideOpenOrShareAction,
  decideSaveFileInputAction,
  decideUtdLookupPlan,
  resolveCollisionFreeName,
  sanitizeBaseName,
  type OpenOrShareAction,
  type SaveFileInputAction,
  type UtdLookupPlan,
} from '../policy/HarmonyFileAndShellPolicy';

interface SaveFileResult {
  ok: boolean;
  path: string;
  fileName: string;
  error?: string;
}

interface ActionResult {
  ok: boolean;
  error?: string;
}

function lookupUtdByMime(mimeType: string): string {
  try {
    return uniformTypeDescriptor.getUniformDataTypeByMIMEType(mimeType) || '';
  } catch {
    return '';
  }
}

function lookupUtdByExtension(filePath: string): string {
  const dot = filePath.lastIndexOf('.');
  const ext = dot >= 0 && dot + 1 < filePath.length ? filePath.slice(dot).toLowerCase() : '';
  try {
    return ext.length > 0 ? (uniformTypeDescriptor.getUniformDataTypeByFilenameExtension(ext) || '') : '';
  } catch {
    return '';
  }
}

function inferUtd(filePath: string, mimeType: string): string {
  const safeMime = mimeType.trim();
  const dot = filePath.lastIndexOf('.');
  const hasExtension = dot >= 0 && dot + 1 < filePath.length;
  const plan: UtdLookupPlan = decideUtdLookupPlan({ mimeType: safeMime, hasExtension });
  const resolvers = new Map<UtdLookupPlan, readonly (() => string)[]>([
    ['MIME_THEN_EXT_THEN_GENERIC', [
      (): string => lookupUtdByMime(safeMime),
      (): string => lookupUtdByExtension(filePath),
    ]],
    ['EXT_THEN_GENERIC', [
      (): string => lookupUtdByExtension(filePath),
    ]],
    ['GENERIC_ONLY', []],
  ]);
  const resolved = (resolvers.get(plan) ?? [])
    .map((step: () => string): string => step())
    .find((id: string): boolean => id.length > 0);
  return resolved ?? uniformTypeDescriptor.UniformDataType.FILE;
}

export class HarmonyFileBridge {
  private context: common.UIAbilityContext;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  private ensureDownloadsDir(): string {
    const dir = `${this.context.filesDir}/downloads`;
    try {
      fileIo.mkdirSync(dir, true);
    } catch {
      // Directory may already exist or fail on open below.
    }
    return dir;
  }

  private listExistingNames(dir: string): string[] {
    try {
      return fileIo.listFileSync(dir);
    } catch {
      return [];
    }
  }

  private writeBytes(fd: number, bytes: Uint8Array): void {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    fileIo.writeSync(fd, copy.buffer);
  }

  private checkFileSizeValid(filePath: string): boolean {
    return fileIo.statSync(filePath).size >= 0;
  }

  private startViewAbility(uri: string, mimeType: string): void {
    const safeMime = mimeType.trim();
    const want: Want = {
      action: 'ohos.want.action.viewData',
      uri: uri,
      type: safeMime.length > 0 ? safeMime : '*/*',
      flags: wantConstant.Flags.FLAG_AUTH_READ_URI_PERMISSION,
    };
    this.context.startAbility(want).catch((error: Error) => {
      hilog.warn(0x0000, 'ZTerm', 'Harmony viewData ability failed: %{public}s', error?.message || String(error));
    });
  }

  private persistBase64File(fileName: string, dataBase64: string, mimeType: string): string {
    const dir = this.ensureDownloadsDir();
    const existing = this.listExistingNames(dir);
    const finalName = resolveCollisionFreeName(existing, fileName);
    const targetPath = `${dir}/${finalName}`;
    const helper = new util.Base64Helper();
    const safeBase64 = typeof dataBase64 === 'string' ? dataBase64 : '';
    const bytes = safeBase64.length > 0 ? helper.decodeSync(safeBase64) : new Uint8Array(0);
    const opened = fileIo.openSync(
      targetPath,
      fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC,
    );
    try {
      void (bytes.byteLength > 0 && this.writeBytes(opened.fd, bytes));
    } finally {
      try {
        fileIo.closeSync(opened.fd);
      } catch {
        // Ignore close errors.
      }
    }
    hilog.info(0x0000, 'ZTerm', 'Saved file to Harmony downloads: %{public}s (mime=%{public}s)', finalName, mimeType || '');
    const okResult: SaveFileResult = { ok: true, path: targetPath, fileName: finalName };
    return JSON.stringify(okResult);
  }

  saveFileBase64(fileName: string, dataBase64: string, mimeType: string): string {
    try {
      const isString = typeof fileName === 'string';
      const action: SaveFileInputAction = decideSaveFileInputAction({
        isString,
        trimmedLength: isString ? fileName.trim().length : 0,
      });
      const handlers = new Map<SaveFileInputAction, () => string>([
        ['REJECT_MISSING_NAME', (): string => {
          const invalid: SaveFileResult = { ok: false, path: '', fileName: '', error: 'fileName is required' };
          return JSON.stringify(invalid);
        }],
        ['SAVE', (): string => this.persistBase64File(fileName, dataBase64, mimeType)],
      ]);
      const fallback: SaveFileResult = { ok: false, path: '', fileName: '', error: 'fileName is required' };
      return handlers.get(action)?.() ?? JSON.stringify(fallback);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      hilog.error(0x0000, 'ZTerm', 'Harmony saveFileBase64 failed: %{public}s', message);
      const failResult: SaveFileResult = { ok: false, path: '', fileName: '', error: message };
      return JSON.stringify(failResult);
    }
  }

  private shareWithFallback(filePath: string, mimeType: string): string {
    const uri = fileUri.getUriFromPath(filePath);
    try {
      const title = sanitizeBaseName(filePath);
      const sharedData = new systemShare.SharedData({
        utd: inferUtd(filePath, mimeType || ''),
        uri: uri,
        title: title,
      });
      const controller = new systemShare.ShareController(sharedData);
      controller.show(this.context, {
        selectionMode: systemShare.SelectionMode.SINGLE,
        previewMode: systemShare.SharePreviewMode.DEFAULT,
      }).catch((shareError: Error) => {
        hilog.warn(0x0000, 'ZTerm', 'ShareKit show failed, falling back to viewData: %{public}s', shareError?.message || String(shareError));
        this.startViewAbility(uri, mimeType || '');
      });
    } catch (shareSyncError) {
      const shareMsg = shareSyncError instanceof Error ? shareSyncError.message : String(shareSyncError);
      hilog.warn(0x0000, 'ZTerm', 'ShareKit unavailable, falling back to viewData: %{public}s', shareMsg);
      this.startViewAbility(uri, mimeType || '');
    }
    const okResult: ActionResult = { ok: true };
    return JSON.stringify(okResult);
  }

  openOrShareFile(filePath: string, mimeType: string, mode: string): string {
    try {
      const isPathString = typeof filePath === 'string';
      const trimmedPathLength = isPathString ? filePath.trim().length : 0;
      const fileSizeValid = trimmedPathLength > 0 ? this.checkFileSizeValid(filePath) : false;
      const action: OpenOrShareAction = decideOpenOrShareAction({
        isPathString,
        trimmedPathLength,
        fileSizeValid,
        mode: mode === 'share' ? 'share' : 'open',
      });
      const handlers = new Map<OpenOrShareAction, () => string>([
        ['REJECT_MISSING_PATH', (): string => {
          const invalid: ActionResult = { ok: false, error: 'filePath is required' };
          return JSON.stringify(invalid);
        }],
        ['REJECT_INVALID_FILE', (): string => {
          const missing: ActionResult = { ok: false, error: 'file is invalid' };
          return JSON.stringify(missing);
        }],
        ['SHARE_WITH_VIEW_FALLBACK', (): string => this.shareWithFallback(filePath, mimeType)],
        ['VIEW_ONLY', (): string => {
          this.startViewAbility(fileUri.getUriFromPath(filePath), mimeType || '');
          const okResult: ActionResult = { ok: true };
          return JSON.stringify(okResult);
        }],
      ]);
      const fallback: ActionResult = { ok: false, error: 'filePath is required' };
      return handlers.get(action)?.() ?? JSON.stringify(fallback);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      hilog.error(0x0000, 'ZTerm', 'Harmony openOrShareFile failed: %{public}s', message);
      const failResult: ActionResult = { ok: false, error: message };
      return JSON.stringify(failResult);
    }
  }
}
