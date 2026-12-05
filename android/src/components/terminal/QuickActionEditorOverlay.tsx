import { AmbientButton, AmbientInput, AmbientTextarea } from "../ambient";
import {
  formatSnippetPreview,
  lightEditorInputStyle,
  moveItem,
  overlayIconButton,
  overlayTextButton,
  type DraftQuickAction,
} from "./terminal-quickbar-helpers";

export interface QuickActionEditorOverlayProps {
  open: boolean;
  overlayBottomInsetStyle: string;
  overlaySheetHeightStyle: string;
  draftActions: DraftQuickAction[];
  editingId: string | null;
  editingIndex: number;
  draftLabel: string;
  draftTextInput: string;
  onClose: () => void;
  onOpenDraftForm: (action?: DraftQuickAction) => void;
  onPersistDraftActions: (nextActions: DraftQuickAction[]) => void;
  onDeleteAction: (actionId: string) => void;
  onDraftLabelChange: (nextValue: string) => void;
  onDraftTextInputChange: (nextValue: string) => void;
}

export function QuickActionEditorOverlay({
  open,
  overlayBottomInsetStyle,
  overlaySheetHeightStyle,
  draftActions,
  editingId,
  editingIndex,
  draftLabel,
  draftTextInput,
  onClose,
  onOpenDraftForm,
  onPersistDraftActions,
  onDeleteAction,
  onDraftLabelChange,
  onDraftTextInputChange,
}: QuickActionEditorOverlayProps) {
  if (!open) {
    return null;
  }

  return (
    <div
      data-quickbar-allow-pointer="true"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 120,
        backgroundColor: "var(--zterm-sheet-overlay)",
        backdropFilter: "blur(10px)",
        display: "flex",
        alignItems: "flex-end",
        paddingBottom: overlayBottomInsetStyle,
      }}
    >
      <div
        style={{
          width: "100%",
          height: overlaySheetHeightStyle,
          maxHeight: overlaySheetHeightStyle,
          borderRadius: "26px 26px 0 0",
          backgroundColor: "var(--amb-panel-bg)",
          color: "var(--amb-panel-text)",
          boxShadow: "0 20px 50px var(--amb-panel-shadow)",
          display: "flex",
          flexDirection: "column",
          minHeight: 0,
          overflow: "hidden",
        }}
      >
        <div
          style={{
            padding: "10px 18px 12px",
            borderBottom: "1px solid var(--zterm-panel-border)",
            backgroundColor: "var(--zterm-panel-surface)",
          }}
        >
          <div
            style={{
              width: "42px",
              height: "5px",
              borderRadius: "999px",
              backgroundColor: "var(--zterm-panel-border)",
              margin: "0 auto 12px",
            }}
          />
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <AmbientButton
              onClick={onClose}
              style={{
                width: "34px",
                height: "34px",
                borderRadius: "999px",
                border: "none",
                backgroundColor: "var(--zterm-panel-bg)",
                color: "var(--zterm-panel-text)",
                fontSize: "20px",
                cursor: "pointer",
                flexShrink: 0,
              }}
              aria-label="Close shortcut editor"
            >
              ×
            </AmbientButton>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: "20px", fontWeight: 800 }}>
                快捷输入设置
              </div>
            </div>
          </div>
        </div>

        <div
          data-testid="quick-action-editor-scroll"
          style={{
            flex: 1,
            minHeight: 0,
            padding: "16px",
            overflowY: "auto",
            WebkitOverflowScrolling: "touch",
            touchAction: "pan-y",
            overscrollBehaviorY: "contain",
            display: "flex",
            flexDirection: "column",
            gap: "14px",
            paddingBottom: "calc(20px + env(safe-area-inset-bottom, 0px))",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
            }}
          >
            <div>
              <div style={{ fontSize: "14px", fontWeight: 700 }}>
                当前快捷输入
              </div>
            </div>
            <AmbientButton
              onClick={() => onOpenDraftForm()}
              style={{
                minHeight: "38px",
                padding: "0 14px",
                borderRadius: "999px",
                border: "none",
                backgroundColor: "color-mix(in srgb, var(--zterm-panel-accent) 14%, transparent)",
                color: "var(--zterm-panel-accent)",
                fontWeight: 800,
                cursor: "pointer",
                flexShrink: 0,
              }}
            >
              + 添加
            </AmbientButton>
          </div>

          <div
            style={{
              borderRadius: "20px",
              backgroundColor: "var(--zterm-panel-surface)",
              border: "1px solid var(--zterm-panel-border)",
              overflow: "hidden",
            }}
          >
            {draftActions.length === 0 ? (
              <div style={{ height: "12px" }} />
            ) : (
              draftActions.map((action, index) => (
                <div
                  key={action.id}
                  style={{
                    padding: "14px 16px",
                    display: "flex",
                    alignItems: "center",
                    gap: "12px",
                    borderTop:
                      index === 0
                        ? "none"
                        : "1px solid var(--zterm-panel-border)",
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: "17px", fontWeight: 600 }}>
                      {action.label || "未命名"}
                    </div>
                    <div
                      style={{
                        fontSize: "12px",
                        color: "var(--zterm-panel-muted)",
                        marginTop: "4px",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {formatSnippetPreview(action.textInput) || "(空文本)"}
                    </div>
                  </div>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      flexShrink: 0,
                    }}
                  >
                    <AmbientButton
                      onClick={() =>
                        onPersistDraftActions(
                          moveItem(draftActions, index, index - 1),
                        )
                      }
                      disabled={index === 0}
                      style={overlayIconButton(index === 0)}
                      aria-label={`Move ${action.label} up`}
                    >
                      ↑
                    </AmbientButton>
                    <AmbientButton
                      onClick={() =>
                        onPersistDraftActions(
                          moveItem(draftActions, index, index + 1),
                        )
                      }
                      disabled={index === draftActions.length - 1}
                      style={overlayIconButton(
                        index === draftActions.length - 1,
                      )}
                      aria-label={`Move ${action.label} down`}
                    >
                      ↓
                    </AmbientButton>
                    <AmbientButton
                      onClick={() => onOpenDraftForm(action)}
                      style={overlayTextButton(
                        "var(--zterm-panel-bg)",
                        "var(--zterm-panel-text)",
                      )}
                    >
                      编辑
                    </AmbientButton>
                    <AmbientButton
                      onClick={() => onDeleteAction(action.id)}
                      style={overlayTextButton(
                        "var(--zterm-panel-danger-soft)",
                        "var(--zterm-panel-danger)",
                      )}
                    >
                      删除
                    </AmbientButton>
                  </div>
                </div>
              ))
            )}
          </div>

          {(editingId !== null || draftActions.length === 0) && (
            <div
              style={{
                borderRadius: "20px",
                backgroundColor: "var(--zterm-panel-surface)",
                border: "1px solid var(--zterm-panel-border)",
                padding: "16px",
                display: "flex",
                flexDirection: "column",
                gap: "12px",
              }}
            >
              <div>
                <div style={{ fontSize: "16px", fontWeight: 700 }}>
                  {editingIndex >= 0 ? "编辑快捷输入" : "新增快捷输入"}
                </div>
              </div>

              <AmbientInput
                value={draftLabel}
                onChange={(event) => onDraftLabelChange(event.target.value)}
                placeholder="显示名称"
                style={lightEditorInputStyle()}
              />
              <AmbientTextarea
                value={draftTextInput}
                onChange={(event) => onDraftTextInputChange(event.target.value)}
                placeholder="保存好的字符串，例如：git status"
                style={{
                  ...lightEditorInputStyle(),
                  minHeight: "96px",
                  resize: "vertical",
                  whiteSpace: "pre-wrap",
                }}
              />

              <div style={{ display: "flex", gap: "10px" }}>
                <AmbientButton
                  onClick={onClose}
                  style={{
                    width: "100%",
                    minHeight: "44px",
                    border: "none",
                    borderRadius: "14px",
                    backgroundColor: "var(--zterm-panel-bg)",
                    color: "var(--zterm-panel-text)",
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  完成
                </AmbientButton>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
