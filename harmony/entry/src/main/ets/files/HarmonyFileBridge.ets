import { fileIo, fileUri } from '@kit.CoreFileKit';
import { common, Want, wantConstant } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { uniformTypeDescriptor } from '@kit.ArkData';
import { systemShare } from '@kit.ShareKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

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

interface FileNameParts {
  stem: string;
  ext: string;
}

function sanitizeBaseName(raw: string): string {
  const normalized = raw.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  const cleaned = base.replace(/[\x00-\x1f<>:"|?*]/g, '_').trim();
  if (cleaned.length === 0 || cleaned === '.' || cleaned === '..') {
    return 'download.bin';
  }
  return cleaned;
}

function splitNameAndExtension(fileName: string): FileNameParts {
  const dot = fileName.lastIndexOf('.');
  if (dot > 0 && dot < fileName.length - 1) {
    const split: FileNameParts = { stem: fileName.slice(0, dot), ext: fileName.slice(dot) };
    return split;
  }
  const plain: FileNameParts = { stem: fileName, ext: '' };
  return plain;
}

function resolveCollisionFreeName(existingNames: string[], fileName: string): string {
  const safeName = sanitizeBaseName(fileName);
  const taken = new Set<string>();
  for (let i = 0; i < existingNames.length; i++) {
    taken.add(existingNames[i].toLowerCase());
  }
  if (!taken.has(safeName.toLowerCase())) {
    return safeName;
  }
  const parts = splitNameAndExtension(safeName);
  let counter = 2;
  while (counter < 10000) {
    const candidate = `${parts.stem} (${counter})${parts.ext}`;
    if (!taken.has(candidate.toLowerCase())) {
      return candidate;
    }
    counter += 1;
  }
  return `${parts.stem} (${Date.now()})${parts.ext}`;
}

function inferUtd(filePath: string, mimeType: string): string {
  const safeMime = mimeType.trim();
  if (safeMime.length > 0 && safeMime !== 'application/octet-stream') {
    try {
      const id = uniformTypeDescriptor.getUniformDataTypeByMIMEType(safeMime);
      if (id && id.length > 0) {
        return id;
      }
    } catch {
      // Fallback to extension lookup below.
    }
  }
  const dot = filePath.lastIndexOf('.');
  if (dot >= 0 && dot + 1 < filePath.length) {
    const ext = filePath.slice(dot).toLowerCase();
    try {
      const id = uniformTypeDescriptor.getUniformDataTypeByFilenameExtension(ext);
      if (id && id.length > 0) {
        return id;
      }
    } catch {
      // Fallback to generic data type.
    }
  }
  return uniformTypeDescriptor.UniformDataType.FILE;
}

export class HarmonyFileBridge {
  private context: common.UIAbilityContext;

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  private ensureDownloadsDir(): string {
    const dir = `${this.context.filesDir}/downloads`;
    try {
      if (!fileIo.accessSync(dir)) {
        fileIo.mkdirSync(dir, true);
      }
    } catch {
      try {
        fileIo.mkdirSync(dir, true);
      } catch {
        // Directory may already exist or fail on open below.
      }
    }
    return dir;
  }

  private startViewAbility(uri: string, mimeType: string): void {
    const want: Want = {
      action: 'ohos.want.action.viewData',
      uri: uri,
      type: mimeType.trim().length > 0 ? mimeType.trim() : '*/*',
      flags: wantConstant.Flags.FLAG_AUTH_READ_URI_PERMISSION
    };
    this.context.startAbility(want).catch((error: Error) => {
      hilog.warn(0x0000, 'ZTerm', 'Harmony viewData ability failed: %{public}s', error?.message || String(error));
    });
  }

  saveFileBase64(fileName: string, dataBase64: string, mimeType: string): string {
    let fd: number = -1;
    try {
      if (typeof fileName !== 'string' || fileName.trim().length === 0) {
        const invalid: SaveFileResult = { ok: false, path: '', fileName: '', error: 'fileName is required' };
        return JSON.stringify(invalid);
      }
      const dir = this.ensureDownloadsDir();
      let existing: string[] = [];
      try {
        existing = fileIo.listFileSync(dir);
      } catch {
        existing = [];
      }
      const finalName = resolveCollisionFreeName(existing, fileName);
      const targetPath = `${dir}/${finalName}`;
      const helper = new util.Base64Helper();
      const safeBase64 = typeof dataBase64 === 'string' ? dataBase64 : '';
      const bytes = safeBase64.length > 0 ? helper.decodeSync(safeBase64) : new Uint8Array(0);
      const opened = fileIo.openSync(
        targetPath,
        fileIo.OpenMode.CREATE | fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.TRUNC
      );
      fd = opened.fd;
      if (bytes.byteLength > 0) {
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        fileIo.writeSync(fd, copy.buffer);
      }
      hilog.info(0x0000, 'ZTerm', 'Saved file to Harmony downloads: %{public}s (mime=%{public}s)', finalName, mimeType || '');
      const okResult: SaveFileResult = { ok: true, path: targetPath, fileName: finalName };
      return JSON.stringify(okResult);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      hilog.error(0x0000, 'ZTerm', 'Harmony saveFileBase64 failed: %{public}s', message);
      const failResult: SaveFileResult = { ok: false, path: '', fileName: '', error: message };
      return JSON.stringify(failResult);
    } finally {
      if (fd >= 0) {
        try {
          fileIo.closeSync(fd);
        } catch {
          // Ignore close errors.
        }
      }
    }
  }

  openOrShareFile(filePath: string, mimeType: string, mode: string): string {
    try {
      if (typeof filePath !== 'string' || filePath.trim().length === 0) {
        const invalid: ActionResult = { ok: false, error: 'filePath is required' };
        return JSON.stringify(invalid);
      }
      const stat = fileIo.statSync(filePath);
      if (stat.size < 0) {
        const missing: ActionResult = { ok: false, error: 'file is invalid' };
        return JSON.stringify(missing);
      }
      const uri = fileUri.getUriFromPath(filePath);
      const effectiveMode = mode === 'share' ? 'share' : 'open';
      if (effectiveMode === 'share') {
        try {
          const title = sanitizeBaseName(filePath);
          const sharedData = new systemShare.SharedData({
            utd: inferUtd(filePath, mimeType || ''),
            uri: uri,
            title: title
          });
          const controller = new systemShare.ShareController(sharedData);
          controller.show(this.context, {
            selectionMode: systemShare.SelectionMode.SINGLE,
            previewMode: systemShare.SharePreviewMode.DEFAULT
          }).catch((shareError: Error) => {
            hilog.warn(0x0000, 'ZTerm', 'ShareKit show failed, falling back to viewData: %{public}s', shareError?.message || String(shareError));
            this.startViewAbility(uri, mimeType || '');
          });
        } catch (shareSyncError) {
          const shareMsg = shareSyncError instanceof Error ? shareSyncError.message : String(shareSyncError);
          hilog.warn(0x0000, 'ZTerm', 'ShareKit unavailable, falling back to viewData: %{public}s', shareMsg);
          this.startViewAbility(uri, mimeType || '');
        }
      } else {
        this.startViewAbility(uri, mimeType || '');
      }
      const okResult: ActionResult = { ok: true };
      return JSON.stringify(okResult);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      hilog.error(0x0000, 'ZTerm', 'Harmony openOrShareFile failed: %{public}s', message);
      const failResult: ActionResult = { ok: false, error: message };
      return JSON.stringify(failResult);
    }
  }
}
