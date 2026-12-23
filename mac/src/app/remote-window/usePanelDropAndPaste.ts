// @policy-table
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
return (commaIndex < 0) ? (() => { return ''; })() : (() => {
const payload = dataUrl.slice(commaIndex + 1).trim();
return payload;
})();
}

export async function readImageFileAsPngBase64(file: File | null | undefined): Promise<string> {
return (!file || file.size <= 0) ? (() => {
    return '';
  })() : (() => {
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
})();
}

function hasMimeType(types: Iterable<string> | ArrayLike<string> | null | undefined, target: string): boolean {
return (!types) ? (() => { return false; })() : (() => {
const expected = target.toLowerCase();
return Array.from(types).some((entry) => typeof entry === 'string' && entry.trim().toLowerCase() === expected);
})();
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
return (tagName === 'input' || tagName === 'textarea') ? (() => {
    return true;
  })() : (() => {
return Boolean(target.isContentEditable);
})();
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
      ((isImageMime(file!.type || item.type)) ? (() => {
        imageFile ??= file!;
      })() : (() => {
        nonImageFile ??= file!;
      })());
    }
  }

  for (let __policyOnce2 = ((!imageFile || !nonImageFile) && files && files.length > 0) ? 1 : 0; __policyOnce2-- > 0;) {
    __policyT2: for (const file of Array.from(files!)) {
      for (let __policyOnce4 = (!file) ? 1 : 0; __policyOnce4-- > 0;) { continue __policyT2; }
      ((isImageMime(file.type)) ? (() => {
        imageFile ??= file;
      })() : (() => {
        nonImageFile ??= file;
      })());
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
    ((disabled) ? (() => {
      resetDragState();
    })() : undefined);
  }, [disabled, resetDragState]);

  const onDragEnter = useCallback((event: ReactDragEvent<HTMLElement>) => {
return (disabled) ? (() => { return; })() : (() => {
const dataTransfer = event.dataTransfer;
return (!dataTransfer) ? (() => { return; })() : (() => {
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
})();
})();
}, [disabled, imageAllowed]);

  const onDragOver = useCallback((event: ReactDragEvent<HTMLElement>) => {
return (disabled) ? (() => { return; })() : (() => {
const dataTransfer = event.dataTransfer;
return (!dataTransfer) ? (() => { return; })() : (() => {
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
})();
})();
}, [disabled, imageAllowed]);

  const onDragLeave = useCallback((_event: ReactDragEvent<HTMLElement>) => {
return (dragDepthRef.current <= 0) ? (() => { return; })() : (() => {
dragDepthRef.current -= 1;
((dragDepthRef.current === 0) ? (() => {
      setDragActive(false);
      setDragAction('ignore');
    })() : undefined);
})();
}, []);

  const onDrop = useCallback((event: ReactDragEvent<HTMLElement>) => {
resetDragState();
return (disabled) ? (() => { return; })() : (() => {
const dataTransfer = event.dataTransfer;
return (!dataTransfer) ? (() => { return; })() : (hasMimeType(dataTransfer.types, ZTERM_PANE_TAB_MIME)) ? (() => {
      return;
    })() : (() => {
const rawTransfer = dataTransfer.getData(ZTERM_TRANSFER_ITEM_MIME);
const transferPayload = parseTransferDropPayload(rawTransfer);
return (transferPayload) ? (() => {
return (transferPayload.kind === 'image' && !imageAllowed) ? (() => {
        return;
      })() : (() => {
event.preventDefault();
event.stopPropagation();
onFocusTarget?.();
((transferPayload.kind === 'text') ? (() => {
        void onDeliverText?.(transferPayload.text);
      })() : (() => { ((transferPayload.kind === 'image') ? (() => {
        void onDeliverImage?.(transferPayload.imagePngBase64);
      })() : (() => { ((transferPayload.kind === 'file') ? (() => {
        void onDeliverHubFile?.(transferPayload.itemId, transferPayload.fileName);
      })() : undefined); })()); })());
return;
})();
})() : (() => {
const { imageFile, nonImageFile } = findFilesByKind(dataTransfer.items, dataTransfer.files);
return (imageFile) ? (() => {
return (!imageAllowed) ? (() => {
        return;
      })() : (() => {
event.preventDefault();
event.stopPropagation();
onFocusTarget?.();
void readImageFileAsPngBase64(imageFile).then((base64) => {
        ((base64.length > 0) ? (() => {
          void onDeliverImage?.(base64);
        })() : undefined);
      });
return;
})();
})() : (nonImageFile) ? (() => {
      event.preventDefault();
      event.stopPropagation();
      onFocusTarget?.();
      void onDeliverExternalFile?.(nonImageFile);
      return;
    })() : (() => {
const plainText = dataTransfer.getData('text/plain');
((plainText.length > 0) ? (() => {
      event.preventDefault();
      event.stopPropagation();
      onFocusTarget?.();
      void onDeliverText?.(plainText);
    })() : undefined);
})();
})();
})();
})();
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
return (!clipboardData) ? (() => { return; })() : (() => {
const { imageFile, nonImageFile } = findFilesByKind(clipboardData.items, clipboardData.files);
return (imageFile) ? (() => {
return (!imageAllowed) ? (() => {
        return;
      })() : (() => {
event.preventDefault();
onFocusTarget?.();
void readImageFileAsPngBase64(imageFile).then((base64) => {
        ((base64.length > 0) ? (() => {
          void onDeliverImage?.(base64);
        })() : undefined);
      });
return;
})();
})() : (nonImageFile) ? (() => {
      event.preventDefault();
      onFocusTarget?.();
      void onDeliverExternalFile?.(nonImageFile);
      return;
    })() : (() => {
const plainText = clipboardData.getData('text/plain');
((plainText.length > 0) ? (() => {
      event.preventDefault();
      onFocusTarget?.();
      void onDeliverText?.(plainText);
    })() : undefined);
})();
})();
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
