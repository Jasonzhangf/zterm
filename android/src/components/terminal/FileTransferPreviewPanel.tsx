// @policy-table
import type { CSSProperties, RefObject } from "react";
import { AmbientButton, AmbientTextarea } from "../ambient";
import { isMarkdownFileName } from "../../lib/file-transfer-sheet-helpers";
import type { FileTransferPreviewSource } from "./useFileTransferPreviewDomain";

const SHEET_TEXT = "var(--zterm-panel-text)";
const SHEET_MUTED = "var(--zterm-panel-muted)";
const SHEET_BORDER = "var(--zterm-panel-border)";
const SHEET_ACCENT = "var(--zterm-panel-accent)";
const SHEET_DANGER = "var(--zterm-panel-danger)";

function actionButtonStyle(bg: string, color: string): CSSProperties {
  return {
    minHeight: "34px",
    padding: "0 14px",
    borderRadius: "10px",
    border: "none",
    background: bg,
    color,
    fontSize: "13px",
    fontWeight: 700,
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "4px",
    whiteSpace: "nowrap",
  };
}

function renderMarkdownPreview(text: string) {
  return text.split("\n").map((line, index) => {
const heading = /^(#{1,6})\s+(.*)$/.exec(line);
return (heading) ? (() => {
      const level = heading[1]?.length || 1;
      return (
        <div
          key={index}
          style={{
            fontWeight: 800,
            fontSize: `${Math.max(13, 22 - level * 2)}px`,
            margin: "10px 0 4px",
            color: SHEET_TEXT,
          }}
        >
          {heading[2]}
        </div>
      );
    })() : (/^\s*[-*+]\s+/.test(line)) ? (() => {
      return (
        <div key={index} style={{ paddingLeft: "14px" }}>
          • {line.replace(/^\s*[-*+]\s+/, "")}
        </div>
      );
    })() : (!line.trim()) ? (() => {
      return <div key={index} style={{ height: "8px" }} />;
    })() : (() => {
return <div key={index}>{line}</div>;
})();
});
}

export interface FileTransferPreviewPanelProps {
  preview: {
    fileName: string | null;
    loading: boolean;
    error: string | null;
  };
  previewEditorRef: RefObject<HTMLTextAreaElement | null>;
  previewEditorText: string;
  previewSaveStatus: string | null;
  previewSaving: boolean;
  previewSource: FileTransferPreviewSource | null;
  externalEditCopy: { fileName: string; path: string } | null;
  saveDisabled: boolean;
  localOpenDisabled: boolean;
  syncCopyDisabled: boolean;
  onClosePreview: () => void;
  onCloseSheet: () => void;
  onOpenInlineEditor: () => void;
  onOpenInLocalEditor: () => void;
  onSaveToRemote: () => void;
  onSyncExternalEditCopy: () => void;
  onEditorTextChange: (nextValue: string) => void;
}

export function FileTransferPreviewPanel({
  preview,
  previewEditorRef,
  previewEditorText,
  previewSaveStatus,
  previewSaving,
  previewSource,
  externalEditCopy,
  saveDisabled,
  localOpenDisabled,
  syncCopyDisabled,
  onClosePreview,
  onCloseSheet,
  onOpenInlineEditor,
  onOpenInLocalEditor,
  onSaveToRemote,
  onSyncExternalEditCopy,
  onEditorTextChange,
}: FileTransferPreviewPanelProps) {
return (!preview.fileName) ? (() => {
    return null;
  })() : (() => {
return (
    <div
      data-testid="file-transfer-md-preview"
      data-preview-open="fullscreen"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 96,
        display: "flex",
        flexDirection: "column",
        padding:
          "calc(12px + env(safe-area-inset-top, 0px)) 12px calc(12px + env(safe-area-inset-bottom, 0px))",
        background: "var(--zterm-panel-bg)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          flexWrap: "wrap",
          padding: "0 0 10px",
          borderBottom: `1px solid ${SHEET_BORDER}`,
          flexShrink: 0,
        }}
      >
        <AmbientButton
          type="button"
          onClick={onClosePreview}
          disabled={previewSaving}
          style={{
            ...actionButtonStyle("var(--zterm-panel-surface)", SHEET_TEXT),
            minHeight: "34px",
            padding: "0 10px",
            fontSize: "13px",
            opacity: previewSaving ? 0.5 : 1,
          }}
        >
          ← 返回
        </AmbientButton>
        <span
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: "13px",
            fontWeight: 800,
            color: SHEET_TEXT,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {preview.fileName}
        </span>
        <div
          style={{
            display: "flex",
            gap: "6px",
            flexWrap: "wrap",
            flex: "1 1 100%",
            minWidth: 0,
          }}
        >
          <AmbientButton
            type="button"
            onClick={onOpenInlineEditor}
            disabled={preview.loading || Boolean(preview.error) || previewSaving}
            style={{
              ...actionButtonStyle("var(--zterm-panel-accent-soft)", SHEET_ACCENT),
              minHeight: "24px",
              padding: "0 8px",
              fontSize: "12px",
              opacity: preview.loading || preview.error || previewSaving ? 0.5 : 1,
            }}
          >
            编辑
          </AmbientButton>
          <AmbientButton
            type="button"
            onClick={onOpenInLocalEditor}
            disabled={localOpenDisabled}
            style={{
              ...actionButtonStyle("transparent", SHEET_MUTED),
              minHeight: "24px",
              padding: "0 8px",
              fontSize: "12px",
              opacity: localOpenDisabled ? 0.5 : 1,
            }}
          >
            本地打开
          </AmbientButton>
          <AmbientButton
            type="button"
            onClick={onSaveToRemote}
            disabled={saveDisabled}
            style={{
              ...actionButtonStyle("var(--zterm-panel-accent-soft)", SHEET_ACCENT),
              minHeight: "24px",
              padding: "0 8px",
              fontSize: "12px",
              opacity: saveDisabled ? 0.5 : 1,
            }}
          >
            保存
          </AmbientButton>
          {externalEditCopy?.fileName === preview.fileName ? (
            <AmbientButton
              type="button"
              onClick={onSyncExternalEditCopy}
              disabled={syncCopyDisabled}
              style={{
                ...actionButtonStyle("var(--zterm-panel-accent-soft)", SHEET_TEXT),
                minHeight: "24px",
                padding: "0 8px",
                fontSize: "12px",
                opacity: syncCopyDisabled ? 0.5 : 1,
              }}
            >
              同步本地副本
            </AmbientButton>
          ) : null}
          <AmbientButton
            type="button"
            onClick={onCloseSheet}
            disabled={previewSaving}
            style={{
              ...actionButtonStyle("transparent", SHEET_MUTED),
              minHeight: "24px",
              padding: "0 8px",
              fontSize: "12px",
              opacity: previewSaving ? 0.5 : 1,
            }}
          >
            关闭
          </AmbientButton>
        </div>
      </div>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: "12px 0 0",
          color: SHEET_MUTED,
          fontSize: "13px",
          lineHeight: 1.55,
          whiteSpace: "pre-wrap",
        }}
      >
        {preview.loading ? (
          "加载预览中…"
        ) : preview.error ? (
          `预览失败：${preview.error}`
        ) : (
          <>
            {isMarkdownFileName(preview.fileName) ? (
              <div
                style={{
                  padding: "0 0 10px",
                  borderBottom: `1px solid ${SHEET_BORDER}`,
                  marginBottom: "10px",
                }}
              >
                {renderMarkdownPreview(previewEditorText)}
              </div>
            ) : null}
            <AmbientTextarea
              aria-label="编辑远程文本"
              ref={previewEditorRef}
              value={previewEditorText}
              disabled={previewSaving}
              onChange={(event) => onEditorTextChange(event.target.value)}
              style={{
                width: "100%",
                minHeight: "58vh",
                resize: "none",
                borderRadius: "12px",
                border: `1px solid ${SHEET_BORDER}`,
                background: "var(--zterm-panel-surface)",
                color: SHEET_TEXT,
                padding: "10px",
                fontFamily:
                  "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                fontSize: "12px",
                lineHeight: 1.45,
                opacity: previewSaving ? 0.72 : 1,
              }}
            />
            {previewSource?.kind === "local" && previewSource.truncated ? (
              <div
                style={{
                  marginTop: "6px",
                  color: SHEET_MUTED,
                  fontSize: "12px",
                }}
              >
                预览已截断，请用本地打开编辑完整副本；当前预览不能直接保存到远端。
              </div>
            ) : null}
            {previewSaveStatus ? (
              <div
                style={{
                  marginTop: "8px",
                  color:
                    previewSaveStatus.startsWith("保存失败") ||
                    previewSaveStatus.startsWith("本地打开失败") ||
                    previewSaveStatus.startsWith("同步失败")
                      ? SHEET_DANGER
                      : SHEET_MUTED,
                  fontSize: "12px",
                }}
              >
                {previewSaveStatus}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
})();
}
