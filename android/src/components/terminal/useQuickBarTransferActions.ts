// @policy-table
import { useCallback, useRef, useState, type ChangeEvent, type MutableRefObject, type RefObject } from "react";
import { Capacitor } from "@capacitor/core";
import { Keyboard } from "@capacitor/keyboard";
import {
  isPickedImageUriReadSupported,
  pickPickedImage,
  readPickedImageFile,
} from "../../plugins/PickedImageUriPlugin";
import type { ImageUploadBatchState } from "./QuickBarClipboardAndUploadOverlays";

export interface UseQuickBarTransferActionsOptions {
  activeSessionId?: string | null;
  keyboardVisible: boolean;
  fileTransferSupported: boolean;
  imageInputRef: RefObject<HTMLInputElement | null>;
  fileInputRef: RefObject<HTMLInputElement | null>;
  pendingFileAttachModeRef: MutableRefObject<"attach" | "downloads-reveal">;
  onImagePaste?: (
    sessionId: string,
    file: File,
    options?: { clipboardOnly?: boolean },
  ) => Promise<void> | void;
  onOpenFileTransfer?: (mode?: "browser" | "sync") => void;
  showToast: (message: string) => void;
}

export function useQuickBarTransferActions({
  activeSessionId,
  keyboardVisible,
  fileTransferSupported,
  imageInputRef,
  fileInputRef,
  pendingFileAttachModeRef,
  onImagePaste,
  onOpenFileTransfer,
  showToast,
}: UseQuickBarTransferActionsOptions) {
  const [imageUploadBatch, setImageUploadBatch] = useState<ImageUploadBatchState | null>(null);
  const [clipboardSheetOpen, setClipboardSheetOpen] = useState(false);
  const [clipboardDraftText, setClipboardDraftText] = useState("");
  const [clipboardSending, setClipboardSending] = useState(false);
  const clipboardImageModeRef = useRef(false);

  const sendImageFiles = useCallback(
    async (imageFiles: File[], sendOptions?: { clipboardOnly?: boolean }) => {
const targetSessionId = activeSessionId || null;
return (!targetSessionId) ? (() => {
        showToast("当前没有可用的目标 session");
        return;
      })() : (async () => {
const readableFiles = imageFiles.filter((file) => file.size > 0);
return (readableFiles.length === 0) ? (() => {
        showToast("未读取到可发送的图片内容");
        return;
      })() : (async () => {
const uploadFiles = readableFiles.slice(0, 9);
((readableFiles.length > 9) ? (() => {
        showToast("一次最多发送 9 张图片");
      })() : undefined);
setImageUploadBatch({
        total: uploadFiles.length,
        completed: 0,
        activeFileName: uploadFiles[0]?.name || "",
      });
try {
        for (let index = 0; index < uploadFiles.length; index += 1) {
          const file = uploadFiles[index]!;
          setImageUploadBatch({
            total: uploadFiles.length,
            completed: index,
            activeFileName: file.name,
          });
          for (const __policyCond2 of [(sendOptions?.clipboardOnly)]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
            await onImagePaste?.(targetSessionId, file, { clipboardOnly: true });
          } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) {
            await onImagePaste?.(targetSessionId, file);
          } }
        }
        setImageUploadBatch(null);
        showToast(
          sendOptions?.clipboardOnly
            ? "图片已写入对端剪贴板"
            : uploadFiles.length === 1
              ? "图片已发送"
              : `已发送 ${uploadFiles.length} 张图片`,
        );
      } catch (error) {
        setImageUploadBatch(null);
        showToast(
          error instanceof Error
            ? `图片发送失败：${error.message}`
            : "图片发送失败",
        );
      }
})();
})();
},
    [activeSessionId, onImagePaste, showToast],
  );

  const handleSendClipboardText = useCallback(async () => {
const targetSessionId = activeSessionId || null;
return (!targetSessionId) ? (() => {
      showToast("当前没有可用的目标 session");
      return;
    })() : (!clipboardDraftText) ? (() => {
      showToast("请输入要写入剪贴板的文字");
      return;
    })() : (async () => {
setClipboardSending(true);
try {
      const textFile = new File([clipboardDraftText], "clipboard.txt", {
        type: "text/plain",
      });
      await onImagePaste?.(targetSessionId, textFile, { clipboardOnly: true });
      setClipboardDraftText("");
      setClipboardSheetOpen(false);
      showToast("文字已写入对端剪贴板");
    } catch (error) {
      showToast(
        error instanceof Error
          ? `剪贴板写入失败：${error.message}`
          : "剪贴板写入失败",
      );
    } finally {
      setClipboardSending(false);
    }
})();
}, [activeSessionId, clipboardDraftText, onImagePaste, showToast]);

  const startImagePicker = useCallback((clipboardOnly: boolean) => {
const input = imageInputRef.current;
return (!input) ? (() => {
      return;
    })() : (() => {
clipboardImageModeRef.current = clipboardOnly;
return (Capacitor.isNativePlatform() && isPickedImageUriReadSupported()) ? (() => {
      ((keyboardVisible) ? (() => {
        void Keyboard.hide().catch(() => {});
      })() : undefined);
      void (async () => {
        try {
          const selection = await pickPickedImage();
          for (let __policyOnce4 = (!selection) ? 1 : 0; __policyOnce4-- > 0;) {
            return;
          }
          const liveSelection = selection!;
          const file = await readPickedImageFile(liveSelection);
          for (let __policyOnce5 = (!file) ? 1 : 0; __policyOnce5-- > 0;) {
            showToast("未读取到可发送的图片内容");
            return;
          }
          void sendImageFiles([file!], clipboardOnly ? { clipboardOnly: true } : undefined);
        } catch (error) {
          showToast(
            error instanceof Error
              ? `图片发送失败：${error.message}`
              : "图片发送失败",
          );
        }
      })();
      return;
    })() : (() => {
const pickerInput = input as HTMLInputElement & { showPicker?: () => void };
try {
      ((typeof pickerInput.showPicker === "function") ? (() => {
        pickerInput.showPicker();
      })() : (() => {
        input.click();
      })());
    } catch {
      input.click();
    }
((Capacitor.isNativePlatform() && keyboardVisible) ? (() => {
      void Keyboard.hide().catch(() => {});
    })() : undefined);
})();
})();
}, [imageInputRef, keyboardVisible, sendImageFiles, showToast]);

  const handleImagePickerButtonClick = useCallback(() => {
    startImagePicker(false);
  }, [startImagePicker]);

  const handleImageInputChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
const clipboardOnly = clipboardImageModeRef.current;
clipboardImageModeRef.current = false;
const selectedFiles = Array.from(event.target.files || []);
event.currentTarget.value = "";
return (selectedFiles.length === 0) ? (() => {
        return;
      })() : (() => {
const imageFiles = selectedFiles.filter((file) =>
        (file.type || "").startsWith("image/"),
      );
return (imageFiles.length === 0) ? (() => {
        showToast("未选择可发送的图片");
        return;
      })() : (() => {
void sendImageFiles(imageFiles, clipboardOnly ? { clipboardOnly: true } : undefined);
})();
})();
},
    [sendImageFiles, showToast],
  );

  const handleFilePickerButtonClick = useCallback(() => {
pendingFileAttachModeRef.current = "attach";
const input = fileInputRef.current;
return (!input) ? (() => {
      return;
    })() : (() => {
const pickerInput = input as HTMLInputElement & { showPicker?: () => void };
try {
      ((typeof pickerInput.showPicker === "function") ? (() => {
        pickerInput.showPicker();
      })() : (() => {
        input.click();
      })());
    } catch {
      input.click();
    }
((Capacitor.isNativePlatform() && keyboardVisible) ? (() => {
      void Keyboard.hide().catch(() => {});
    })() : undefined);
})();
}, [fileInputRef, keyboardVisible, pendingFileAttachModeRef]);

  const handleSendFileRevealButtonClick = useCallback(() => {
const input = fileInputRef.current;
return (!input || !fileTransferSupported) ? (() => {
      return;
    })() : (() => {
pendingFileAttachModeRef.current = "downloads-reveal";
input.value = "";
input.click();
})();
}, [fileInputRef, fileTransferSupported, pendingFileAttachModeRef]);

  const handleSyncSheetButtonClick = useCallback(() => {
    onOpenFileTransfer?.("sync");
  }, [onOpenFileTransfer]);

  return {
    imageUploadBatch,
    clipboardSheetOpen,
    setClipboardSheetOpen,
    clipboardDraftText,
    setClipboardDraftText,
    clipboardSending,
    handleSendClipboardText,
    startImagePicker,
    handleImagePickerButtonClick,
    handleImageInputChange,
    handleFilePickerButtonClick,
    handleSendFileRevealButtonClick,
    handleSyncSheetButtonClick,
  };
}
