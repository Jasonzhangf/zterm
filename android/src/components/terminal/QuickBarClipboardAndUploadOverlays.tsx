import { AmbientButton, AmbientTextarea } from "../ambient";
import { FLOATING_BUBBLE_MARGIN, FLOATING_BUBBLE_SIZE } from "./terminal-quickbar-helpers";

export interface ImageUploadBatchState {
  total: number;
  completed: number;
  activeFileName: string;
}

export interface QuickBarClipboardAndUploadOverlaysProps {
  clipboardSheetOpen: boolean;
  clipboardDraftText: string;
  clipboardSending: boolean;
  onClipboardDraftTextChange: (value: string) => void;
  onCloseClipboardSheet: () => void;
  onSendClipboardText: () => void;
  onPickClipboardImage: () => void;
  toastMessage: string | null;
  imageUploadBatch: ImageUploadBatchState | null;
}

export function QuickBarClipboardAndUploadOverlays({
  clipboardSheetOpen,
  clipboardDraftText,
  clipboardSending,
  onClipboardDraftTextChange,
  onCloseClipboardSheet,
  onSendClipboardText,
  onPickClipboardImage,
  toastMessage,
  imageUploadBatch,
}: QuickBarClipboardAndUploadOverlaysProps) {
  return (
    <>
      {clipboardSheetOpen ? (
        <div
          data-testid="terminal-quickbar-clipboard-sheet"
          data-quickbar-allow-pointer="true"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 190,
            background: "color-mix(in srgb, var(--amb-panel-shadow) 65%, transparent)",
            display: "grid",
            placeItems: "center",
            padding: "16px",
          }}
          onClick={onCloseClipboardSheet}
        >
          <div
            style={{
              width: "min(92vw, 360px)",
              borderRadius: "16px",
              border: "1px solid var(--amb-panel-border)",
              background: "var(--amb-panel-surface)",
              color: "var(--amb-panel-text)",
              padding: "14px",
              display: "flex",
              flexDirection: "column",
              gap: "10px",
              boxShadow: "0 16px 36px var(--amb-panel-shadow)",
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: "15px", fontWeight: 700 }}>
              <span>发送到对端剪贴板</span>
              <AmbientButton
                type="button"
                onClick={onCloseClipboardSheet}
                style={{ border: 0, background: "transparent", color: "var(--amb-panel-muted)", fontSize: "14px", cursor: "pointer" }}
              >
                关闭
              </AmbientButton>
            </div>
            <AmbientTextarea
              aria-label="对端剪贴板文字"
              value={clipboardDraftText}
              onChange={(event) => onClipboardDraftTextChange(event.target.value)}
              placeholder="输入要写入对端剪贴板的文字..."
              rows={4}
              style={{
                width: "100%",
                boxSizing: "border-box",
                borderRadius: "10px",
                border: "1px solid var(--amb-panel-border)",
                background: "var(--amb-panel-surface)",
                color: "var(--amb-panel-text)",
                padding: "10px",
                fontSize: "14px",
                resize: "vertical",
              }}
            />
            <div style={{ display: "flex", gap: "8px" }}>
              <AmbientButton
                type="button"
                disabled={clipboardSending}
                onClick={onSendClipboardText}
                style={{
                  flex: 1,
                  minHeight: "38px",
                  borderRadius: "10px",
                  border: "1px solid var(--amb-panel-accent-border)",
                  background: "var(--amb-panel-active)",
                  color: "var(--amb-panel-accent)",
                  fontSize: "13px",
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                {clipboardSending ? "写入中..." : "写入文字"}
              </AmbientButton>
              <AmbientButton
                type="button"
                disabled={clipboardSending}
                onClick={onPickClipboardImage}
                style={{
                  flex: 1,
                  minHeight: "38px",
                  borderRadius: "10px",
                  border: "1px solid var(--amb-panel-border)",
                  background: "var(--amb-panel-surface)",
                  color: "var(--amb-panel-text)",
                  fontSize: "13px",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                选择图片写入
              </AmbientButton>
            </div>
          </div>
        </div>
      ) : null}
      {toastMessage && (
        <div
          style={{
            position: "fixed",
            top: "40%",
            left: "50%",
            transform: "translate(-50%, -50%)",
            zIndex: 200,
            backgroundColor: "var(--amb-panel-surface)",
            color: "var(--amb-panel-text)",
            border: "1px solid var(--amb-panel-border)",
            padding: "12px 24px",
            borderRadius: "16px",
            fontSize: "15px",
            fontWeight: 700,
            pointerEvents: "none",
            boxShadow: "0 12px 30px var(--amb-panel-shadow)",
          }}
        >
          {toastMessage}
        </div>
      )}
      {imageUploadBatch ? (
        <div
          data-testid="terminal-quickbar-image-upload-progress"
          style={{
            position: "fixed",
            left: "50%",
            bottom: `calc(${FLOATING_BUBBLE_MARGIN + FLOATING_BUBBLE_SIZE + 20}px + env(safe-area-inset-bottom, 0px))`,
            transform: "translateX(-50%)",
            zIndex: 205,
            minWidth: "220px",
            maxWidth: "min(86vw, 320px)",
            padding: "12px 14px",
            borderRadius: "16px",
            border: "1px solid var(--amb-panel-border)",
            background: "var(--amb-panel-surface)",
            color: "var(--amb-panel-text)",
            boxShadow: "0 12px 30px var(--amb-panel-shadow)",
            pointerEvents: "none",
            display: "flex",
            alignItems: "center",
            gap: "12px",
          }}
        >
          <div
            aria-hidden="true"
            style={{
              width: "18px",
              height: "18px",
              borderRadius: "999px",
              border: "2px solid var(--amb-panel-border)",
              borderTopColor: "var(--amb-panel-accent)",
              animation: "terminal-quickbar-spin 0.9s linear infinite",
              flexShrink: 0,
            }}
          />
          <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: "4px" }}>
            <div
              style={{
                fontSize: "13px",
                fontWeight: 800,
                color: "var(--amb-panel-text)",
                whiteSpace: "nowrap",
              }}
            >
              发送图片 {Math.min(imageUploadBatch.completed + 1, imageUploadBatch.total)}/{imageUploadBatch.total}
            </div>
            <div
              style={{
                fontSize: "12px",
                color: "var(--amb-panel-muted)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {imageUploadBatch.activeFileName}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
