import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
} from 'react';
import {
  classifyPanelDragTypes,
  parseTransferDropPayload,
  resolvePanelDropLabel,
  shouldShowPanelDropOverlay,
  ZTERM_PANE_TAB_MIME,
  ZTERM_TRANSFER_ITEM_MIME,
  type PanelDropAction,
} from '../operators/panel-drop-policy';

export interface UsePanelDropAndPasteOptions {
  readonly targetTitle?: string;
  readonly disabled?: boolean;
  readonly allowImage?: boolean;
  readonly onFocusTarget?: () => void;
  readonly onDeliverText?: (text: string) => void | Promise<void>;
  readonly onDeliverImage?: (imagePngBase64: string) => void | Promise<void>;
  readonly onDeliverHubFile?: (itemId: string, fileName: string) => void | Promise<void>;
  readonly onDeliverExternalFile?: (file: File) => void | Promise<void>;
  readonly onDeliverExternalFiles?: (files: File[]) => void | Promise<void>;
}

export interface UsePanelDropAndPasteResult {
  readonly dragActive: boolean;
  readonly dragAction: PanelDropAction;
  readonly dropLabel: string;
  readonly dropHandlers: {
    readonly onDragEnter: (event: ReactDragEvent<HTMLElement>) => void;
    readonly onDragOver: (event: ReactDragEvent<HTMLElement>) => void;
    readonly onDragLeave: (event: ReactDragEvent<HTMLElement>) => void;
    readonly onDrop: (event: ReactDragEvent<HTMLElement>) => void;
  };
  readonly pasteHandler: {
    readonly onPaste: (event: ReactClipboardEvent<HTMLElement>) => void;
  };
}

function stripDataUrlPrefix(dataUrl: string): string {
const commaIndex = dataUrl.indexOf(',');
if ((commaIndex < 0)) return '';
const payload = dataUrl.slice(commaIndex + 1).trim();
return payload;
}

export async function readImageFileAsPngBase64(file: File | null | undefined): Promise<string> {
return (!file || file.size <= 0) ? ('') : (new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
if ((typeof reader.result !== 'string')) {
resolve('');
return;
}
resolve(stripDataUrlPrefix(reader.result));
return undefined;
};
    reader.onerror = () => {
      resolve('');
    };
    reader.readAsDataURL(file);
  }));
}

function hasMimeType(types: Iterable<string> | ArrayLike<string> | null | undefined, target: string): boolean {
if ((!types)) return false;
const expected = target.toLowerCase();
return Array.from(types).some((entry) => typeof entry === 'string' && entry.trim().toLowerCase() === expected);
}

function isImageMime(mime: string | undefined): boolean {
  return typeof mime === 'string' && mime.trim().toLowerCase().startsWith('image/');
}

function isLocalNonImeEditableTarget(target: EventTarget | null): boolean {
if ((typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement))) return false;
if ((target.dataset?.remoteImeInput === 'true')) return false;
const tagName = target.tagName.toLowerCase();
return (tagName === 'input' || tagName === 'textarea') ? (true) : (Boolean(target.isContentEditable));
}

function findFilesByKind(
  items: ArrayLike<DataTransferItem> | null | undefined,
  files: ArrayLike<File> | null | undefined,
): { readonly imageFile: File | null; readonly nonImageFile: File | null } {
  let imageFile: File | null = null;
  let nonImageFile: File | null = null;

  if ((items && items.length > 0)) __policyT1: for (const item of Array.from(items!)) {
      if ((item.kind !== 'file')) { continue __policyT1; }
      const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
      if ((!file)) { continue __policyT1; }
            if ((isImageMime(file!.type || item.type))) imageFile ??= file!;
      else nonImageFile ??= file!;
    }

  if (((!imageFile || !nonImageFile) && files && files.length > 0)) __policyT2: for (const file of Array.from(files!)) {
      if ((!file)) { continue __policyT2; }
            if ((isImageMime(file.type))) imageFile ??= file;
      else nonImageFile ??= file;
    }

  return { imageFile, nonImageFile };
}

function collectAllDroppedFiles(
  items: ArrayLike<DataTransferItem> | null | undefined,
  files: ArrayLike<File> | null | undefined,
): File[] {
  const fromFiles = files && files.length > 0 ? Array.from(files).filter((f): f is File => Boolean(f)) : [];
  const fromItems = items && items.length > 0
    ? Array.from(items).flatMap((item) => {
        const f = item.kind === 'file' && typeof item.getAsFile === 'function' ? item.getAsFile() : null;
        return f ? [f] : [];
      })
    : [];
  return fromFiles.length > 0 ? fromFiles : fromItems;
}

export function usePanelDropAndPaste({
  targetTitle,
  disabled = false,
  allowImage = true,
  onFocusTarget,
  onDeliverText,
  onDeliverImage,
  onDeliverHubFile,
  onDeliverExternalFile,
  onDeliverExternalFiles,
}: UsePanelDropAndPasteOptions): UsePanelDropAndPasteResult {
  const imageAllowed = allowImage !== false;
  const dragDepthRef = useRef(0);
  const [dragActive, setDragActive] = useState(false);
  const [dragAction, setDragAction] = useState<PanelDropAction>('ignore');

  const resetDragState = useCallback(() => {
    dragDepthRef.current = 0;
    setDragActive(false);
    setDragAction('ignore');
  }, []);

  useEffect(() => {
        if ((disabled)) resetDragState();
  }, [disabled, resetDragState]);

  const onDragEnter = useCallback((event: ReactDragEvent<HTMLElement>) => {
if ((disabled)) return undefined;
const dataTransfer = event.dataTransfer;
if ((!dataTransfer)) return undefined;
const rawAction = classifyPanelDragTypes(dataTransfer.types, dataTransfer.items);
const isExternalFileDrag = Boolean(
  onDeliverExternalFiles
  && !hasMimeType(dataTransfer.types, ZTERM_PANE_TAB_MIME)
  && !hasMimeType(dataTransfer.types, ZTERM_TRANSFER_ITEM_MIME)
  && (rawAction === 'paste-image' || rawAction === 'download-and-paste-path'),
);
const action: PanelDropAction = isExternalFileDrag ? 'download-and-paste-path' : rawAction;
if ((action === 'paste-image' && !imageAllowed)) return undefined;
if ((!shouldShowPanelDropOverlay(action))) return undefined;
event.preventDefault();
dragDepthRef.current += 1;
setDragAction(action);
setDragActive(true);
return undefined;
}, [disabled, imageAllowed, onDeliverExternalFiles]);

  const onDragOver = useCallback((event: ReactDragEvent<HTMLElement>) => {
if ((disabled)) return undefined;
const dataTransfer = event.dataTransfer;
if ((!dataTransfer)) return undefined;
const rawAction = classifyPanelDragTypes(dataTransfer.types, dataTransfer.items);
const isExternalFileDrag = Boolean(
  onDeliverExternalFiles
  && !hasMimeType(dataTransfer.types, ZTERM_PANE_TAB_MIME)
  && !hasMimeType(dataTransfer.types, ZTERM_TRANSFER_ITEM_MIME)
  && (rawAction === 'paste-image' || rawAction === 'download-and-paste-path'),
);
const action: PanelDropAction = isExternalFileDrag ? 'download-and-paste-path' : rawAction;
if ((action === 'paste-image' && !imageAllowed)) return undefined;
if ((!shouldShowPanelDropOverlay(action))) return undefined;
event.preventDefault();
dataTransfer.dropEffect = 'copy';
setDragAction((prev) => (prev === action ? prev : action));
setDragActive((prev) => (prev ? prev : true));
return undefined;
}, [disabled, imageAllowed, onDeliverExternalFiles]);

  const onDragLeave = useCallback((_event: ReactDragEvent<HTMLElement>) => {
if ((dragDepthRef.current <= 0)) return undefined;
dragDepthRef.current -= 1;
if ((dragDepthRef.current === 0)) {
  setDragActive(false);
  setDragAction('ignore');
}
return undefined;
}, []);

  const onDrop = useCallback((event: ReactDragEvent<HTMLElement>) => {
resetDragState();
if ((disabled)) return undefined;
const dataTransfer = event.dataTransfer;
if ((!dataTransfer)) return undefined;
if ((hasMimeType(dataTransfer.types, ZTERM_PANE_TAB_MIME))) return undefined;
const rawTransfer = dataTransfer.getData(ZTERM_TRANSFER_ITEM_MIME);
const transferPayload = parseTransferDropPayload(rawTransfer);
if ((transferPayload)) {
if ((transferPayload.kind === 'image' && !imageAllowed)) return undefined;
event.preventDefault();
event.stopPropagation();
onFocusTarget?.();
if ((transferPayload.kind === 'text')) void onDeliverText?.(transferPayload.text);
else if ((transferPayload.kind === 'image')) void onDeliverImage?.(transferPayload.imagePngBase64);
  else if ((transferPayload.kind === 'file')) void onDeliverHubFile?.(transferPayload.itemId, transferPayload.fileName);
return;
}
const allExternalFiles = onDeliverExternalFiles
  ? collectAllDroppedFiles(dataTransfer.items, dataTransfer.files)
  : [];
if (onDeliverExternalFiles && allExternalFiles.length > 0) {
  event.preventDefault();
  event.stopPropagation();
  onFocusTarget?.();
  void onDeliverExternalFiles(allExternalFiles);
  return undefined;
}
const { imageFile, nonImageFile } = findFilesByKind(dataTransfer.items, dataTransfer.files);
if ((imageFile)) {
if ((!imageAllowed)) return undefined;
event.preventDefault();
event.stopPropagation();
onFocusTarget?.();
void readImageFileAsPngBase64(imageFile).then((base64) => {
                if ((base64.length > 0)) void onDeliverImage?.(base64);
      });
return;
}
if ((nonImageFile)) {
event.preventDefault();
event.stopPropagation();
onFocusTarget?.();
void onDeliverExternalFile?.(nonImageFile);
return;
}
const plainText = dataTransfer.getData('text/plain');
if ((plainText.length > 0)) {
  event.preventDefault();
  event.stopPropagation();
  onFocusTarget?.();
  void onDeliverText?.(plainText);
}
return undefined;
}, [
    disabled,
    imageAllowed,
    onDeliverExternalFile,
    onDeliverExternalFiles,
    onDeliverHubFile,
    onDeliverImage,
    onDeliverText,
    onFocusTarget,
    resetDragState,
  ]);

  const onPaste = useCallback((event: ReactClipboardEvent<HTMLElement>) => {
if ((disabled || event.defaultPrevented)) return undefined;
if ((isLocalNonImeEditableTarget(event.target))) return undefined;
const clipboardData = event.clipboardData;
if ((!clipboardData)) return undefined;
const { imageFile, nonImageFile } = findFilesByKind(clipboardData.items, clipboardData.files);
if ((imageFile)) {
if ((!imageAllowed)) return undefined;
event.preventDefault();
onFocusTarget?.();
void readImageFileAsPngBase64(imageFile).then((base64) => {
                if ((base64.length > 0)) void onDeliverImage?.(base64);
      });
return;
}
if ((nonImageFile)) {
event.preventDefault();
onFocusTarget?.();
void onDeliverExternalFile?.(nonImageFile);
return;
}
const plainText = clipboardData.getData('text/plain');
if ((plainText.length > 0)) {
  event.preventDefault();
  onFocusTarget?.();
  void onDeliverText?.(plainText);
}
return undefined;
}, [disabled, imageAllowed, onDeliverExternalFile, onDeliverImage, onDeliverText, onFocusTarget]);

  const dropLabel = useMemo(
    () => (dragActive ? resolvePanelDropLabel(dragAction, targetTitle) : ''),
    [dragAction, dragActive, targetTitle],
  );

  const dropHandlers = useMemo(
    () => ({ onDragEnter, onDragOver, onDragLeave, onDrop }),
    [onDragEnter, onDragLeave, onDragOver, onDrop],
  );

  const pasteHandler = useMemo(
    () => ({ onPaste }),
    [onPaste],
  );

  return {
    dragActive,
    dragAction,
    dropLabel,
    dropHandlers,
    pasteHandler,
  };
}
