// @policy-pep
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
if ((commaIndex < 0)) { return ''; } else {
const payload = dataUrl.slice(commaIndex + 1).trim();
return payload;
}
}

export async function readImageFileAsPngBase64(file: File | null | undefined): Promise<string> {
if ((!file || file.size <= 0)) {
    return '';
  } else {
return new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
return (typeof reader.result !== 'string') ? (() => {
        resolve('');
        return;
      })() : (() => {
resolve(stripDataUrlPrefix(reader.result));
})();
};
    reader.onerror = () => {
      resolve('');
    };
    reader.readAsDataURL(file);
  });
}
}

function hasMimeType(types: Iterable<string> | ArrayLike<string> | null | undefined, target: string): boolean {
if ((!types)) { return false; } else {
const expected = target.toLowerCase();
return Array.from(types).some((entry) => typeof entry === 'string' && entry.trim().toLowerCase() === expected);
}
}

function isImageMime(mime: string | undefined): boolean {
  return typeof mime === 'string' && mime.trim().toLowerCase().startsWith('image/');
}

function isLocalNonImeEditableTarget(target: EventTarget | null): boolean {
return (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) ? (() => {
    return false;
  })() : (target.dataset?.remoteImeInput === 'true') ? (() => {
    return false;
  })() : (() => {
const tagName = target.tagName.toLowerCase();
if ((tagName === 'input' || tagName === 'textarea')) {
    return true;
  } else {
return Boolean(target.isContentEditable);
}
})();
}

function findFilesByKind(
  items: ArrayLike<DataTransferItem> | null | undefined,
  files: ArrayLike<File> | null | undefined,
): { readonly imageFile: File | null; readonly nonImageFile: File | null } {
  let imageFile: File | null = null;
  let nonImageFile: File | null = null;

  for (let __policyOnce1 = (items && items.length > 0) ? 1 : 0; __policyOnce1-- > 0;) {
    __policyT1: for (const item of Array.from(items!)) {
      for (let __policyOnce1 = (item.kind !== 'file') ? 1 : 0; __policyOnce1-- > 0;) { continue __policyT1; }
      const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null;
      for (let __policyOnce2 = (!file) ? 1 : 0; __policyOnce2-- > 0;) { continue __policyT1; }
      if ((isImageMime(file!.type || item.type))) {
        imageFile ??= file!;
      } else {
        nonImageFile ??= file!;
      }
    }
  }

  for (let __policyOnce2 = ((!imageFile || !nonImageFile) && files && files.length > 0) ? 1 : 0; __policyOnce2-- > 0;) {
    __policyT2: for (const file of Array.from(files!)) {
      for (let __policyOnce4 = (!file) ? 1 : 0; __policyOnce4-- > 0;) { continue __policyT2; }
      if ((isImageMime(file.type))) {
        imageFile ??= file;
      } else {
        nonImageFile ??= file;
      }
    }
  }

  return { imageFile, nonImageFile };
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
    if ((disabled)) {
      resetDragState();
    }
  }, [disabled, resetDragState]);

  const onDragEnter = useCallback((event: ReactDragEvent<HTMLElement>) => {
if ((disabled)) { return; } else {
const dataTransfer = event.dataTransfer;
if ((!dataTransfer)) { return; } else {
const action = classifyPanelDragTypes(dataTransfer.types, dataTransfer.items);
return (action === 'paste-image' && !imageAllowed) ? (() => {
      return;
    })() : (!shouldShowPanelDropOverlay(action)) ? (() => {
      return;
    })() : (() => {
event.preventDefault();
dragDepthRef.current += 1;
setDragAction(action);
setDragActive(true);
})();
}
}
}, [disabled, imageAllowed]);

  const onDragOver = useCallback((event: ReactDragEvent<HTMLElement>) => {
if ((disabled)) { return; } else {
const dataTransfer = event.dataTransfer;
if ((!dataTransfer)) { return; } else {
const action = classifyPanelDragTypes(dataTransfer.types, dataTransfer.items);
return (action === 'paste-image' && !imageAllowed) ? (() => {
      return;
    })() : (!shouldShowPanelDropOverlay(action)) ? (() => {
      return;
    })() : (() => {
event.preventDefault();
dataTransfer.dropEffect = 'copy';
setDragAction((prev) => (prev === action ? prev : action));
setDragActive((prev) => (prev ? prev : true));
})();
}
}
}, [disabled, imageAllowed]);

  const onDragLeave = useCallback((_event: ReactDragEvent<HTMLElement>) => {
return (dragDepthRef.current <= 0) ? (() => { return; })() : (() => {
dragDepthRef.current -= 1;
if ((dragDepthRef.current === 0)) {
      setDragActive(false);
      setDragAction('ignore');
    }
})();
}, []);

  const onDrop = useCallback((event: ReactDragEvent<HTMLElement>) => {
resetDragState();
if ((disabled)) { return; } else {
const dataTransfer = event.dataTransfer;
return (!dataTransfer) ? (() => { return; })() : (hasMimeType(dataTransfer.types, ZTERM_PANE_TAB_MIME)) ? (() => {
      return;
    })() : (() => {
const rawTransfer = dataTransfer.getData(ZTERM_TRANSFER_ITEM_MIME);
const transferPayload = parseTransferDropPayload(rawTransfer);
if ((transferPayload)) {
if ((transferPayload.kind === 'image' && !imageAllowed)) {
        return;
      } else {
event.preventDefault();
event.stopPropagation();
onFocusTarget?.();
if ((transferPayload.kind === 'text')) {
        void onDeliverText?.(transferPayload.text);
      } else { if ((transferPayload.kind === 'image')) {
        void onDeliverImage?.(transferPayload.imagePngBase64);
      } else { if ((transferPayload.kind === 'file')) {
        void onDeliverHubFile?.(transferPayload.itemId, transferPayload.fileName);
      } } }
return;
}
} else {
const { imageFile, nonImageFile } = findFilesByKind(dataTransfer.items, dataTransfer.files);
return (imageFile) ? (() => {
if ((!imageAllowed)) {
        return;
      } else {
event.preventDefault();
event.stopPropagation();
onFocusTarget?.();
void readImageFileAsPngBase64(imageFile).then((base64) => {
        if ((base64.length > 0)) {
          void onDeliverImage?.(base64);
        }
      });
return;
}
})() : (nonImageFile) ? (() => {
      event.preventDefault();
      event.stopPropagation();
      onFocusTarget?.();
      void onDeliverExternalFile?.(nonImageFile);
      return;
    })() : (() => {
const plainText = dataTransfer.getData('text/plain');
if ((plainText.length > 0)) {
      event.preventDefault();
      event.stopPropagation();
      onFocusTarget?.();
      void onDeliverText?.(plainText);
    }
})();
}
})();
}
}, [
    disabled,
    imageAllowed,
    onDeliverExternalFile,
    onDeliverHubFile,
    onDeliverImage,
    onDeliverText,
    onFocusTarget,
    resetDragState,
  ]);

  const onPaste = useCallback((event: ReactClipboardEvent<HTMLElement>) => {
return (disabled || event.defaultPrevented) ? (() => { return; })() : (isLocalNonImeEditableTarget(event.target)) ? (() => {
      return;
    })() : (() => {
const clipboardData = event.clipboardData;
if ((!clipboardData)) { return; } else {
const { imageFile, nonImageFile } = findFilesByKind(clipboardData.items, clipboardData.files);
return (imageFile) ? (() => {
if ((!imageAllowed)) {
        return;
      } else {
event.preventDefault();
onFocusTarget?.();
void readImageFileAsPngBase64(imageFile).then((base64) => {
        if ((base64.length > 0)) {
          void onDeliverImage?.(base64);
        }
      });
return;
}
})() : (nonImageFile) ? (() => {
      event.preventDefault();
      onFocusTarget?.();
      void onDeliverExternalFile?.(nonImageFile);
      return;
    })() : (() => {
const plainText = clipboardData.getData('text/plain');
if ((plainText.length > 0)) {
      event.preventDefault();
      onFocusTarget?.();
      void onDeliverText?.(plainText);
    }
})();
}
})();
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
