// @policy-table
import { useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { AmbientButton, AmbientTextarea } from "../ambient";
import type { QuickAction } from "../../lib/types";
import { isMobileImeEnterBeforeInput } from "@zterm/shared/terminal/renderer";
import {
  floatingPillButton,
  formatSnippetPreview,
  normalizeSequenceForImmediateSend,
  type DraftQuickAction,
  type FloatingPanelTab,
} from "./terminal-quickbar-helpers";

export interface FloatingQuickMenuOverlayProps {
  open: boolean;
  activeSessionId?: string | null;
  keyboardInsetPx: number;
  floatingPanelRef: RefObject<HTMLDivElement | null>;
  floatingPanelBottomPx: number;
  setFloatingMenuOpen: (open: boolean) => void;
  quickInputTextareaRef: RefObject<HTMLTextAreaElement | null>;
  quickInputValueRef: MutableRefObject<string>;
  quickInputValue: string;
  persistQuickInputValue: (value: string) => void;
  sendSessionDraft: () => void;
  openEditor: (mode?: "list" | "create" | "edit", action?: DraftQuickAction) => void;
  sortedQuickActions: QuickAction[];
  onSendSequence?: (sequence: string) => void;
  showToast: (message: string) => void;
  isRemoteWindowTerminalOnlyAction: (actionId: string) => boolean;
  captureSystemClipboard: (options?: { silent?: boolean }) => Promise<void>;
  clipboardBusy: boolean;
  clipboardError: string | null;
  clipboardHistory: string[];
  copyDebugLabel?: string;
  splitAvailable: boolean;
  splitVisible: boolean;
  currentSplitCount: number;
  normalizedSplitCountOptions: number[];
  onSetSplitCount?: (count: number) => void;
  onToggleSplitLayout?: () => void;
  onCycleSplitPane?: () => void;
  onOpenScheduleComposer?: (text: string) => void;
}

export function FloatingQuickMenuOverlay(props: FloatingQuickMenuOverlayProps) {
const {
    open,
    activeSessionId,
    keyboardInsetPx,
    floatingPanelRef,
    floatingPanelBottomPx,
    setFloatingMenuOpen,
    quickInputTextareaRef,
    quickInputValueRef,
    quickInputValue,
    persistQuickInputValue,
    sendSessionDraft,
    openEditor,
    sortedQuickActions,
    onSendSequence,
    showToast,
    isRemoteWindowTerminalOnlyAction,
    captureSystemClipboard,
    clipboardBusy,
    clipboardError,
    clipboardHistory,
    copyDebugLabel,
    splitAvailable,
    splitVisible,
    currentSplitCount,
    normalizedSplitCountOptions,
    onSetSplitCount,
    onToggleSplitLayout,
    onCycleSplitPane,
    onOpenScheduleComposer,
  } = props;
const [floatingPanelTab, setFloatingPanelTab] =
    useState<FloatingPanelTab>("quick-actions");
const doubleTapRef = useRef<{ id: string; timer: number } | null>(null);
const quickInputComposingRef = useRef(false);
const lastQuickInputEnterAtRef = useRef(0);
const submitOrSendEnter = useCallback(() => {
const now = Date.now();
return (now - lastQuickInputEnterAtRef.current < 80) ? (() => { return; })() : (() => {
lastQuickInputEnterAtRef.current = now;
return (quickInputValueRef.current.trim()) ? (() => {
      sendSessionDraft();
      return;
    })() : (() => {
onSendSequence?.("\r");
})();
})();
}, [onSendSequence, quickInputValueRef, sendSessionDraft]);
const submitOrSendEnterRef = useRef(submitOrSendEnter);
submitOrSendEnterRef.current = submitOrSendEnter;
useEffect(() => {
return (!open) ? (() => { return undefined; })() : (() => {
const editor = quickInputTextareaRef.current;
return (!editor) ? (() => { return undefined; })() : (() => {
const onBeforeInput = (event: InputEvent) => {
      ((!event.isComposing
        && !quickInputComposingRef.current
        && isMobileImeEnterBeforeInput(event.inputType, event.data)) ? (() => {
        event.preventDefault();
        submitOrSendEnterRef.current();
      })() : undefined);
    };
editor.addEventListener("beforeinput", onBeforeInput);
return () => {
      editor.removeEventListener("beforeinput", onBeforeInput);
    };
})();
})();
}, [open, quickInputTextareaRef]);
const handleQuickActionDoubleTap = useCallback(
    (actionId: string, sequence: string) => {
      const now = Date.now();
      const prev = doubleTapRef.current;
      ((prev && prev.id === actionId && now - prev.timer < 400) ? (() => {
        doubleTapRef.current = null;
        const payload = normalizeSequenceForImmediateSend(sequence);
        ((payload) ? (() => {
          onSendSequence?.(payload);
          showToast("已发送");
        })() : undefined);
      })() : (() => {
        doubleTapRef.current = { id: actionId, timer: now };
        window.setTimeout(() => {
          ((doubleTapRef.current?.id === actionId) ? (() => {
            doubleTapRef.current = null;
          })() : undefined);
        }, 420);
      })());
    },
    [onSendSequence, showToast],
  );
const handleClipboardDoubleTap = useCallback(
    (entry: string, index: number) => {
      const key = `clip-${index}`;
      const now = Date.now();
      const prev = doubleTapRef.current;
      ((prev && prev.id === key && now - prev.timer < 400) ? (() => {
        doubleTapRef.current = null;
        const payload = normalizeSequenceForImmediateSend(entry);
        ((payload) ? (() => {
          onSendSequence?.(payload);
          showToast("已发送");
        })() : undefined);
      })() : (() => {
        doubleTapRef.current = { id: key, timer: now };
        window.setTimeout(() => {
          ((doubleTapRef.current?.id === key) ? (() => {
            doubleTapRef.current = null;
          })() : undefined);
        }, 420);
      })());
    },
    [onSendSequence, showToast],
  );
return (!open) ? (() => { return null; })() : (() => {
const floatingMenuOpen = true;
const editorOpen = false;
return (
    <>
      {floatingMenuOpen && !editorOpen && (
        <>
          <div
            data-quickbar-allow-pointer="true"
            onClick={() => setFloatingMenuOpen(false)}
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 129,
              backgroundColor: "color-mix(in srgb, var(--zterm-shell-bg) 18%, transparent)",
            }}
          />
          <div
            ref={floatingPanelRef}
            className="ambient ambient-control amb-surface zterm-quick-input-panel"
            data-quickbar-allow-pointer="true"
            style={{
              position: "fixed",
              right: "12px",
              bottom: `calc(${floatingPanelBottomPx + Math.max(0, keyboardInsetPx)}px + env(safe-area-inset-bottom, 0px))`,
              zIndex: 130,
              width: "min(320px, calc(100vw - 24px))",
              maxHeight: `min(500px, calc(100dvh - ${Math.max(156, keyboardInsetPx + 64)}px))`,
              borderRadius: "18px",
              backgroundColor: "var(--amb-panel-bg)",
              color: "var(--amb-panel-text)",
              boxShadow: "0 20px 50px var(--amb-panel-shadow)",
              display: "flex",
              flexDirection: "column",
              minHeight: 0,
              overflow: "hidden",
              border: "1px solid var(--amb-panel-border)",
            }}
          >
            <div
              style={{
                padding: "10px 10px 8px",
                borderBottom: "1px solid var(--amb-panel-border)",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "10px",
                }}
              >
                <div>
                  <div style={{ fontSize: "15px", fontWeight: 800 }}>
                    快捷输入
                  </div>
                  {copyDebugLabel ? (
                    <div
                      style={{
                        marginTop: "4px",
                        fontSize: "11px",
                        color: "var(--amb-panel-accent)",
                      }}
                    >
                      {copyDebugLabel}
                    </div>
                  ) : null}
                </div>
                <AmbientButton
                  type="button"
                  onClick={() => setFloatingMenuOpen(false)}
                  style={{
                    width: "34px",
                    height: "34px",
                    borderRadius: "999px",
                    border: "1px solid var(--amb-panel-border)",
                    backgroundColor: "var(--amb-panel-bg)",
                    color: "var(--amb-panel-text)",
                    fontSize: "18px",
                    fontWeight: 800,
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                  aria-label="关闭快捷输入"
                >
                  ×
                </AmbientButton>
              </div>

              <div
                className="zterm-quick-input-editor-shell"
                style={{
                  borderRadius: "18px",
                  border: "1px solid var(--amb-panel-border)",
                  backgroundColor: "var(--amb-panel-bg)",
                  boxShadow: "none",
                  padding: "6px",
                }}
              >
                <AmbientTextarea
                  ref={quickInputTextareaRef}
                  enterKeyHint="send"
                  value={quickInputValue}
                  onCompositionStart={() => {
                    quickInputComposingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    quickInputComposingRef.current = false;
                  }}
                  onChange={(event) =>
                    persistQuickInputValue(event.target.value)
                  }
                  onKeyDown={(event) => {
                    ((event.key === "Enter"
                      && !event.shiftKey
                      && !event.nativeEvent.isComposing
                      && !quickInputComposingRef.current) ? (() => {
                      event.preventDefault();
                      submitOrSendEnter();
                    })() : undefined);
                  }}
                  placeholder="预输入内容，按 session 持久化"
                  style={{
                    width: "100%",
                    minHeight: "86px",
                    maxHeight: "160px",
                    resize: "vertical",
                    padding: "9px 10px",
                    borderRadius: "12px",
                    border: "1px solid var(--amb-panel-border)",
                    backgroundColor: "var(--amb-panel-surface)",
                    color: "var(--amb-panel-text)",
                    fontSize: "14px",
                    whiteSpace: "pre-wrap",
                    lineHeight: 1.35,
                  }}
                />
              </div>

              <div style={{ display: "flex", gap: "8px" }}>
                <AmbientButton
                  onClick={() => {
                    setFloatingMenuOpen(false);
                    onOpenScheduleComposer?.(quickInputValueRef.current);
                  }}
                  disabled={!activeSessionId}
                  style={{
                    flex: 1,
                    minHeight: "36px",
                    border: "1px solid var(--amb-panel-accent-border)",
                    borderRadius: "12px",
                    backgroundColor: "var(--amb-panel-active)",
                    color: "var(--amb-panel-accent)",
                    fontWeight: 800,
                    opacity: !activeSessionId ? 0.45 : 1,
                    cursor: !activeSessionId ? "not-allowed" : "pointer",
                  }}
                >
                  定时
                </AmbientButton>
                <AmbientButton
                  onClick={() => {
                    sendSessionDraft();
                  }}
                  style={{
                    flex: 1,
                    minHeight: "36px",
                    border: "1px solid var(--amb-panel-accent-border)",
                    borderRadius: "12px",
                    backgroundColor: "var(--amb-panel-active)",
                    color: "var(--amb-panel-accent)",
                    fontWeight: 800,
                  }}
                >
                  发送
                </AmbientButton>
              </div>
            </div>

            {splitAvailable && (
              <div
                style={{
                  padding: "8px 10px 0",
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                  alignItems: "stretch",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "8px",
                    alignItems: "center",
                  }}
                >
                  {normalizedSplitCountOptions.map((count) => {
                    const active = count === currentSplitCount;
                    const disabled = isRemoteWindowTerminalOnlyAction(`split-count-${count}`);
                    return (
                      <AmbientButton
                        key={`split-count-${count}`}
                        type="button"
                        onClick={() => {
return (disabled) ? (() => {
                            return;
                          })() : (() => {
onSetSplitCount?.(count);
setFloatingMenuOpen(false);
})();
}}
                        disabled={disabled}
                        aria-label={`${count} 分屏`}
                        aria-disabled={disabled}
                        style={{
                          minWidth: "72px",
                          minHeight: "34px",
                          padding: "0 10px",
                          border: `1px solid ${active ? "var(--amb-panel-accent-border)" : "var(--amb-panel-border)"}`,
                          borderRadius: "14px",
                          backgroundColor: active
                            ? "var(--amb-panel-active)"
                            : disabled
                              ? "var(--amb-panel-bg)"
                            : "var(--amb-panel-bg)",
                          color: disabled ? "var(--amb-panel-muted)" : active ? "var(--amb-panel-accent)" : "var(--amb-panel-text)",
                          fontWeight: 800,
                          opacity: disabled ? 0.58 : 1,
                          cursor: disabled ? "not-allowed" : "pointer",
                        }}
                      >
                        {count} 分屏
                      </AmbientButton>
                    );
                  })}
                  {normalizedSplitCountOptions.length === 0 ? (
                    <AmbientButton
                      type="button"
                      onClick={() => {
return (isRemoteWindowTerminalOnlyAction("split-toggle")) ? (() => {
                          return;
                        })() : (() => {
onToggleSplitLayout?.();
setFloatingMenuOpen(false);
})();
}}
                      disabled={isRemoteWindowTerminalOnlyAction("split-toggle")}
                      aria-disabled={isRemoteWindowTerminalOnlyAction("split-toggle")}
                      style={{
                        flex: 1,
                        minHeight: "40px",
                        border: "1px solid var(--amb-panel-accent-border)",
                        borderRadius: "14px",
                        backgroundColor: isRemoteWindowTerminalOnlyAction("split-toggle")
                          ? "var(--amb-panel-bg)"
                          : splitVisible
                          ? "var(--amb-panel-active)"
                          : "var(--amb-panel-bg)",
                        color: isRemoteWindowTerminalOnlyAction("split-toggle")
                          ? "var(--amb-panel-muted)"
                          : splitVisible ? "var(--amb-panel-accent)" : "var(--amb-panel-text)",
                        fontWeight: 800,
                        opacity: isRemoteWindowTerminalOnlyAction("split-toggle") ? 0.58 : 1,
                        cursor: isRemoteWindowTerminalOnlyAction("split-toggle") ? "not-allowed" : "pointer",
                      }}
                    >
                      {splitVisible ? "关闭分屏" : "开启分屏"}
                    </AmbientButton>
                  ) : null}
                </div>
                {splitVisible && onCycleSplitPane ? (
                  <AmbientButton
                    type="button"
                    onClick={() => {
                      onCycleSplitPane();
                      setFloatingMenuOpen(false);
                    }}
                    style={{
                      width: "110px",
                      minHeight: "34px",
                      border: "1px solid var(--amb-panel-border)",
                      borderRadius: "14px",
                      backgroundColor: "var(--amb-panel-bg)",
                      color: "var(--amb-panel-text)",
                      fontWeight: 700,
                    }}
                  >
                    切换副屏
                  </AmbientButton>
                ) : null}
              </div>
            )}

            <div style={{ padding: "8px 10px 0", display: "flex", gap: "8px", alignItems: "center" }}>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "1fr 1fr",
                  gap: "6px",
                  flex: 1,
                  minWidth: 0,
                  padding: "3px",
                  borderRadius: "13px",
                  backgroundColor: "var(--amb-panel-bg)",
                  border: "1px solid var(--amb-panel-border)",
                }}
              >
                <AmbientButton
                  onClick={() => setFloatingPanelTab("quick-actions")}
                  style={floatingPillButton(
                    floatingPanelTab === "quick-actions"
                      ? "var(--amb-panel-active)"
                      : "var(--amb-panel-bg)",
                    floatingPanelTab === "quick-actions"
                      ? "var(--amb-panel-accent)"
                      : "var(--amb-panel-text)",
                  )}
                >
                  快捷
                </AmbientButton>
                <AmbientButton
                  onClick={() => setFloatingPanelTab("clipboard")}
                  style={floatingPillButton(
                    floatingPanelTab === "clipboard"
                      ? "var(--amb-panel-active)"
                      : "transparent",
                    floatingPanelTab === "clipboard"
                      ? "var(--amb-panel-accent)"
                      : "var(--amb-panel-text)",
                  )}
                >
                  剪贴板
                </AmbientButton>
              </div>
            </div>

            <div
              data-testid="floating-quick-menu-scroll"
              style={{
                flex: 1,
                minHeight: 0,
                padding: "8px 10px 10px",
                overflowY: "auto",
                WebkitOverflowScrolling: "touch",
                touchAction: "pan-y",
                maxHeight: `${10 * 50}px`,
                display: "flex",
                flexDirection: "column",
                gap: "6px",
              }}
            >
              {floatingPanelTab === "quick-actions" ? (
                sortedQuickActions.length === 0 ? (
                  <div style={{ height: "8px" }} />
                ) : (
                  sortedQuickActions.map((action) => {
                    const draftAction = {
                      ...action,
                      textInput: action.sequence,
                    };
                    return (
                      <div
                        key={action.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: "8px",
                        }}
                      >
                        <AmbientButton
                          onClick={() => {
                            handleQuickActionDoubleTap(
                              action.id,
                              action.sequence,
                            );
                          }}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            minHeight: "36px",
                            border: "none",
                            borderRadius: "14px",
                            backgroundColor: "var(--amb-panel-bg)",
                            color: "var(--amb-panel-text)",
                            padding: "0 10px",
                            textAlign: "left",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "8px",
                            fontWeight: 700,
                            cursor: "pointer",
                          }}
                        >
                          <span
                            style={{
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {action.label || "未命名"}
                          </span>
                          <span
                            style={{
                              fontSize: "11px",
                              color: "var(--amb-panel-muted)",
                              flexShrink: 0,
                            }}
                          >
                            {formatSnippetPreview(action.sequence) || "(空)"}
                          </span>
                        </AmbientButton>
                        <AmbientButton
                          onClick={() => openEditor("edit", draftAction)}
                          style={{
                            width: "36px",
                            height: "36px",
                            borderRadius: "12px",
                            border: "none",
                            backgroundColor: "var(--amb-panel-bg)",
                            color: "var(--amb-panel-text)",
                            fontSize: "16px",
                            cursor: "pointer",
                            flexShrink: 0,
                          }}
                          aria-label={`Edit ${action.label || "quick action"}`}
                        >
                          ✎
                        </AmbientButton>
                      </div>
                    );
                  })
                )
              ) : (
                <>
                  <AmbientButton
                    onClick={() => {
                      void captureSystemClipboard();
                    }}
                    style={{
                      minHeight: "40px",
                      border: "none",
                      borderRadius: "14px",
                      backgroundColor: "var(--amb-panel-bg)",
                      color: "var(--amb-panel-text)",
                      fontWeight: 800,
                    }}
                  >
                    {clipboardBusy ? "读取中…" : "读取系统剪贴板"}
                  </AmbientButton>
                  {clipboardError && (
                    <div
                      style={{
                        fontSize: "12px",
                        color: "var(--zterm-dialog-warning)",
                        lineHeight: 1.4,
                      }}
                    >
                      {clipboardError}
                    </div>
                  )}
                  {clipboardHistory.length === 0 ? (
                    <div style={{ height: "8px" }} />
                  ) : (
                    clipboardHistory.map((entry, index) => (
                      <AmbientButton
                        key={`${index}-${entry.slice(0, 12)}`}
                        onClick={() => handleClipboardDoubleTap(entry, index)}
                        style={{
                          width: "100%",
                          minHeight: "46px",
                          border: "none",
                          borderRadius: "14px",
                          backgroundColor: "var(--amb-panel-bg)",
                          color: "var(--amb-panel-text)",
                          padding: "10px 14px",
                          textAlign: "left",
                          fontWeight: 600,
                          lineHeight: 1.35,
                        }}
                      >
                        <div
                          style={{
                            fontSize: "11px",
                            color: "var(--amb-panel-muted)",
                            marginBottom: "4px",
                          }}
                        >
                          Clipboard #{index + 1}
                        </div>
                        <div
                          style={{
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word",
                          }}
                        >
                          {entry}
                        </div>
                      </AmbientButton>
                    ))
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}

    </>
  );
})();
}
