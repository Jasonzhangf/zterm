import type { RefObject } from "react";
import { AmbientButton, AmbientInput, AmbientTextarea } from "../ambient";
import {
  SHORTCUT_ROW_META,
  SHORTCUT_ROW_ORDER,
  compactOverlayIconButton,
  compactOverlayTextButton,
  floatingPillButton,
  isBuiltInShortcutAction,
  lightEditorInputStyle,
  moveShortcutActionWithinRow,
  renderShortcutVisualNode,
  resolveShortcutDisplayMeta,
  shortcutTokenGridButton,
  type DraftShortcutAction,
  type ShortcutEditorMode,
  type ShortcutEditorTab,
  type ShortcutRow,
  type ShortcutToken,
} from "./terminal-quickbar-helpers";
import { ViewportOverlayPortal } from "./ViewportOverlayPortal";

export interface TerminalShortcutEditorOverlayProps {
  open: boolean;
  overlayBottomInsetStyle: string;
  overlaySheetHeightStyle: string;
  shortcutEditorOverlayRef: RefObject<HTMLDivElement | null>;
  shortcutEditorScrollRef: RefObject<HTMLDivElement | null>;
  shortcutEditorMode: ShortcutEditorMode;
  shortcutEditorTab: ShortcutEditorTab;
  setShortcutEditorTab: (tab: ShortcutEditorTab) => void;
  draftShortcutActions: DraftShortcutAction[];
  draftShortcutRow: ShortcutRow;
  draftShortcutRowMeta: (typeof SHORTCUT_ROW_META)[ShortcutRow];
  editingShortcutIndex: number;
  draftShortcutLabel: string;
  setDraftShortcutLabel: (value: string) => void;
  draftShortcutTextInput: string;
  setDraftShortcutTextInput: (value: string) => void;
  draftShortcutTokens: ShortcutToken[];
  draftShortcutSequence: string;
  draftShortcutBuild: { ok?: boolean; sequence: string; preview?: string; error?: string };
  draftShortcutEffectiveError: string;
  availableCommonShortcutTokens: readonly ShortcutToken[];
  availableKeyboardShortcutTokens: readonly ShortcutToken[];
  closeShortcutEditor: () => void;
  openShortcutForm: (row: ShortcutRow, action?: DraftShortcutAction) => void;
  backToShortcutList: () => void;
  persistShortcutActions: (nextActions: DraftShortcutAction[]) => void;
  appendShortcutToken: (token: ShortcutToken) => void;
  appendShortcutTextInput: () => void;
  removeShortcutToken: (index: number) => void;
  clearShortcutTokens: () => void;
  saveShortcutForm: () => void;
}

export function TerminalShortcutEditorOverlay(props: TerminalShortcutEditorOverlayProps) {
  const {
    open,
    overlayBottomInsetStyle,
    overlaySheetHeightStyle,
    shortcutEditorOverlayRef,
    shortcutEditorScrollRef,
    shortcutEditorMode,
    shortcutEditorTab,
    setShortcutEditorTab,
    draftShortcutActions,
    draftShortcutRow,
    draftShortcutRowMeta,
    editingShortcutIndex,
    draftShortcutLabel,
    setDraftShortcutLabel,
    draftShortcutTextInput,
    setDraftShortcutTextInput,
    draftShortcutTokens,
    draftShortcutSequence,
    draftShortcutBuild,
    draftShortcutEffectiveError,
    availableCommonShortcutTokens,
    availableKeyboardShortcutTokens,
    closeShortcutEditor,
    openShortcutForm,
    backToShortcutList,
    persistShortcutActions,
    appendShortcutToken,
    appendShortcutTextInput,
    removeShortcutToken,
    clearShortcutTokens,
    saveShortcutForm,
  } = props;
  if (!open) return null;
  const remoteWindowMode = false;
  const shortcutEditorOpen = true;
  return (
    <>
      {!remoteWindowMode && shortcutEditorOpen && (
        <ViewportOverlayPortal>
          <div
            ref={shortcutEditorOverlayRef}
            data-quickbar-allow-pointer="true"
            data-testid="shortcut-editor-overlay"
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 240,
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
                backgroundColor: "var(--zterm-panel-bg)",
                color: "var(--zterm-panel-text)",
                boxShadow: "0 20px 50px var(--zterm-panel-shadow)",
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
              <div
                style={{ display: "flex", alignItems: "center", gap: "12px" }}
              >
                {shortcutEditorMode === "form" ? (
                  <AmbientButton
                    onClick={backToShortcutList}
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
                    aria-label="返回快捷键列表"
                  >
                    ‹
                  </AmbientButton>
                ) : (
                  <div
                    style={{ width: "34px", height: "34px", flexShrink: 0 }}
                  />
                )}
                <div style={{ flex: 1 }}>
                  <div
                    style={{
                      fontSize: "20px",
                      fontWeight: 800,
                      textAlign: "center",
                    }}
                  >
                    {shortcutEditorMode === "form"
                      ? editingShortcutIndex >= 0
                        ? "编辑快捷键"
                        : "添加快捷键"
                      : "快捷按键设置"}
                  </div>
                </div>
                <AmbientButton
                  onClick={closeShortcutEditor}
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
                  aria-label="关闭快捷键设置"
                >
                  ×
                </AmbientButton>
              </div>
            </div>

            <div
              ref={shortcutEditorScrollRef}
              data-testid="shortcut-editor-scroll"
              style={{
                flex: 1,
                minHeight: 0,
                padding: "16px",
                overflowY: "auto",
                overflowX: "hidden",
                WebkitOverflowScrolling: "touch",
                touchAction: "pan-y",
                overscrollBehaviorY: "contain",
                paddingBottom: "calc(20px + env(safe-area-inset-bottom, 0px))",
              }}
            >
              {shortcutEditorMode === "list" ? (
                <div
                  data-testid="shortcut-editor-list"
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "14px",
                    minHeight: "max-content",
                  }}
                >
                  <div>
                    <div style={{ fontSize: "14px", fontWeight: 700 }}>
                      当前滚动快捷键
                    </div>
                    <div
                      style={{
                        fontSize: "12px",
                        color: "var(--zterm-panel-muted)",
                        marginTop: "4px",
                      }}
                    >
                      三行分开管理：第一行工具栏，第二行只放单按键，第三行只放组合键
                      / 复合动作。
                    </div>
                  </div>

                  {SHORTCUT_ROW_ORDER.map((row) => {
                    const rowMeta = SHORTCUT_ROW_META[row];
                    const rowActions = draftShortcutActions.filter(
                      (action) => action.row === row,
                    );
                    return (
                      <div
                        key={row}
                        style={{
                          borderRadius: "20px",
                          backgroundColor: "var(--zterm-panel-surface)",
                          border: "1px solid var(--zterm-panel-border)",
                          overflow: "hidden",
                        }}
                      >
                        <div
                          style={{
                            padding: "16px",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "12px",
                            backgroundColor: "var(--zterm-panel-surface)",
                          }}
                        >
                          <div>
                            <div style={{ fontSize: "16px", fontWeight: 800 }}>
                              {rowMeta.title}
                            </div>
                            <div
                              style={{
                                fontSize: "12px",
                                color: "var(--zterm-panel-muted)",
                                marginTop: "4px",
                              }}
                            >
                              {rowMeta.summary}
                            </div>
                          </div>
                          <AmbientButton
                            onClick={() => openShortcutForm(row)}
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
                            {rowMeta.addLabel}
                          </AmbientButton>
                        </div>

                        {rowActions.length === 0 ? (
                          <div
                            style={{
                              padding: "0 16px 18px",
                              fontSize: "13px",
                              color: "var(--zterm-panel-muted)",
                            }}
                          >
                            当前还没有内容，点右侧按钮进入详情页添加。
                          </div>
                        ) : (
                          rowActions.map((action, index) => {
                            const displayMeta = resolveShortcutDisplayMeta(
                              action.label,
                              action.sequence,
                            );
                            return (
                              <div
                                key={action.id}
                                style={{
                                  padding: "12px 14px",
                                  display: "flex",
                                  alignItems: "center",
                                  gap: "10px",
                                  borderTop: "1px solid var(--zterm-panel-border)",
                                }}
                              >
                                <AmbientButton
                                  onClick={
                                    isBuiltInShortcutAction(action.id)
                                      ? undefined
                                      : () => openShortcutForm(row, action)
                                  }
                                  aria-label={
                                    isBuiltInShortcutAction(action.id)
                                      ? action.label
                                      : `查看 ${action.label || "未命名快捷键"} 详情`
                                  }
                                  style={{
                                    flex: 1,
                                    minWidth: 0,
                                    border: "none",
                                    background: "transparent",
                                    padding: 0,
                                    textAlign: "left",
                                    cursor: isBuiltInShortcutAction(action.id)
                                      ? "default"
                                      : "pointer",
                                  }}
                                >
                                  <div
                                    style={{
                                      fontSize: displayMeta.titleUsesKeycap
                                        ? "28px"
                                        : "16px",
                                      lineHeight: displayMeta.titleUsesKeycap
                                        ? 1
                                        : 1.2,
                                      fontWeight: displayMeta.titleUsesKeycap
                                        ? 700
                                        : 600,
                                      color: "var(--zterm-panel-text)",
                                    }}
                                  >
                                    {displayMeta.titleUsesKeycap
                                      ? renderShortcutVisualNode(
                                          displayMeta.titleSourceLabel,
                                          "list",
                                        )
                                      : displayMeta.title}
                                  </div>
                                  {displayMeta.subtitle ? (
                                    <div
                                      style={{
                                        fontSize: "12px",
                                        color: "var(--zterm-panel-muted)",
                                        marginTop: displayMeta.titleUsesKeycap
                                          ? "4px"
                                          : "3px",
                                        lineHeight: 1.2,
                                      }}
                                    >
                                      {displayMeta.subtitle}
                                    </div>
                                  ) : null}
                                </AmbientButton>
                                <div
                                  style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "flex-end",
                                    gap: "6px",
                                    flexWrap: "wrap",
                                    flexShrink: 0,
                                  }}
                                >
                                  {!isBuiltInShortcutAction(action.id) ? (
                                    <AmbientButton
                                      onClick={() =>
                                        openShortcutForm(row, action)
                                      }
                                      style={compactOverlayTextButton(
                                        "color-mix(in srgb, var(--zterm-panel-accent) 14%, transparent)",
                                        "var(--zterm-panel-accent)",
                                      )}
                                      aria-label={`编辑 ${action.label || "未命名快捷键"}`}
                                    >
                                      编辑
                                    </AmbientButton>
                                  ) : null}
                                  <AmbientButton
                                    onClick={() =>
                                      persistShortcutActions(
                                        moveShortcutActionWithinRow(
                                          draftShortcutActions,
                                          row,
                                          index,
                                          index - 1,
                                        ),
                                      )
                                    }
                                    disabled={index === 0}
                                    style={compactOverlayIconButton(
                                      index === 0,
                                    )}
                                    aria-label={`上移 ${action.label}`}
                                  >
                                    ↑
                                  </AmbientButton>
                                  <AmbientButton
                                    onClick={() =>
                                      persistShortcutActions(
                                        moveShortcutActionWithinRow(
                                          draftShortcutActions,
                                          row,
                                          index,
                                          index + 1,
                                        ),
                                      )
                                    }
                                    disabled={index === rowActions.length - 1}
                                    style={compactOverlayIconButton(
                                      index === rowActions.length - 1,
                                    )}
                                    aria-label={`下移 ${action.label}`}
                                  >
                                    ↓
                                  </AmbientButton>
                                  {!isBuiltInShortcutAction(action.id) ? (
                                    <AmbientButton
                                      onClick={() =>
                                        persistShortcutActions(
                                          draftShortcutActions.filter(
                                            (item) => item.id !== action.id,
                                          ),
                                        )
                                      }
                                      style={compactOverlayTextButton(
                                        "var(--zterm-panel-danger-soft)",
                                        "var(--zterm-panel-danger)",
                                      )}
                                      aria-label={`删除 ${action.label}`}
                                    >
                                      删除
                                    </AmbientButton>
                                  ) : null}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div
                  style={{
                    borderRadius: "24px",
                    backgroundColor: "var(--zterm-panel-surface)",
                    border: "1px solid var(--zterm-panel-border)",
                    padding: "18px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "14px",
                  }}
                >
                  <AmbientInput
                    value={draftShortcutLabel}
                    onChange={(event) =>
                      setDraftShortcutLabel(event.target.value)
                    }
                    placeholder="快捷键名称 / 显示名称"
                    style={lightEditorInputStyle()}
                  />
                  <div
                    style={{
                      borderRadius: "16px",
                      backgroundColor: "var(--zterm-panel-bg)",
                      padding: "12px 14px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "6px",
                    }}
                  >
                    <div
                      style={{
                        fontSize: "13px",
                        fontWeight: 800,
                        color: "var(--amb-panel-accent)",
                      }}
                    >
                      {draftShortcutRowMeta.formTag}
                    </div>
                    <div
                      style={{
                        fontSize: "12px",
                        color: "var(--zterm-panel-muted)",
                        lineHeight: 1.5,
                      }}
                    >
                      {draftShortcutRowMeta.formHint}
                    </div>
                  </div>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "1fr 1fr",
                      gap: "8px",
                      borderRadius: "18px",
                      backgroundColor: "var(--zterm-panel-bg)",
                      padding: "6px",
                    }}
                  >
                    <AmbientButton
                      onClick={() => setShortcutEditorTab("keyboard")}
                      style={{
                        minHeight: "44px",
                        borderRadius: "14px",
                        border: "none",
                        backgroundColor:
                          shortcutEditorTab === "keyboard"
                            ? "var(--zterm-panel-surface)"
                            : "transparent",
                        color:
                          shortcutEditorTab === "keyboard"
                            ? "var(--zterm-panel-accent)"
                            : "var(--zterm-panel-text)",
                        fontWeight: 800,
                        cursor: "pointer",
                        boxShadow:
                          shortcutEditorTab === "keyboard"
                            ? "0 1px 2px color-mix(in srgb, var(--zterm-panel-text) 10%, transparent)"
                            : "none",
                      }}
                    >
                      键盘按键
                    </AmbientButton>
                    <AmbientButton
                      onClick={() => setShortcutEditorTab("common")}
                      style={{
                        minHeight: "44px",
                        borderRadius: "14px",
                        border: "none",
                        backgroundColor:
                          shortcutEditorTab === "common"
                            ? "var(--zterm-panel-surface)"
                            : "transparent",
                        color:
                          shortcutEditorTab === "common"
                            ? "var(--zterm-panel-accent)"
                            : "var(--zterm-panel-text)",
                        fontWeight: 800,
                        cursor: "pointer",
                        boxShadow:
                          shortcutEditorTab === "common"
                            ? "0 1px 2px color-mix(in srgb, var(--zterm-panel-text) 10%, transparent)"
                            : "none",
                      }}
                    >
                      系统操作
                    </AmbientButton>
                  </div>
                  <AmbientTextarea
                    value={draftShortcutBuild.preview || draftShortcutSequence}
                    readOnly
                    placeholder={
                      draftShortcutRow === "top-scroll"
                        ? "点击下方按钮选择单个按键"
                        : "点击下方按钮组合快捷键"
                    }
                    style={{
                      ...lightEditorInputStyle(),
                      minHeight: "74px",
                      whiteSpace: "pre-wrap",
                    }}
                  />

                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: "8px",
                      alignItems: "center",
                    }}
                  >
                    {draftShortcutTokens.length === 0 ? (
                      <div
                        style={{
                          fontSize: "12px",
                          color: "var(--zterm-panel-muted)",
                        }}
                      >
                        当前还没有加入特殊键
                      </div>
                    ) : (
                      draftShortcutTokens.map((token, index) => (
                        <AmbientButton
                          key={`${token.label}-${index}`}
                          onClick={() => removeShortcutToken(index)}
                          style={floatingPillButton(
                            "color-mix(in srgb, var(--zterm-panel-accent) 10%, transparent)",
                            "var(--zterm-panel-accent)",
                          )}
                        >
                          {token.label} ×
                        </AmbientButton>
                      ))
                    )}
                    <AmbientButton
                      onClick={clearShortcutTokens}
                      disabled={draftShortcutTokens.length === 0}
                      style={floatingPillButton(
                        "var(--zterm-panel-bg)",
                        draftShortcutTokens.length === 0
                          ? "var(--zterm-panel-muted)"
                          : "var(--zterm-panel-text)",
                      )}
                    >
                      清空
                    </AmbientButton>
                  </div>

                  {draftShortcutEffectiveError ? (
                    <div
                      style={{
                        fontSize: "12px",
                        color: "var(--zterm-panel-danger)",
                        lineHeight: 1.5,
                      }}
                    >
                      {draftShortcutEffectiveError}
                    </div>
                  ) : null}

                  {shortcutEditorTab === "keyboard" ? (
                    <>
                      <div style={{ display: "flex", gap: "8px" }}>
                        <AmbientInput
                          value={draftShortcutTextInput}
                          onChange={(event) =>
                            setDraftShortcutTextInput(event.target.value)
                          }
                          placeholder={draftShortcutRowMeta.inputPlaceholder}
                          style={{
                            ...lightEditorInputStyle(),
                            minHeight: "40px",
                            flex: 1,
                          }}
                        />
                        <AmbientButton
                          onClick={appendShortcutTextInput}
                          style={{
                            minWidth: "84px",
                            minHeight: "40px",
                            border: "none",
                            borderRadius: "14px",
                            backgroundColor: "color-mix(in srgb, var(--zterm-panel-accent) 14%, transparent)",
                            color: "var(--zterm-panel-accent)",
                            fontWeight: 800,
                            cursor: "pointer",
                          }}
                        >
                          加入
                        </AmbientButton>
                      </div>

                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
                          gap: "6px",
                        }}
                      >
                        {availableKeyboardShortcutTokens.map((token) => (
                          <AmbientButton
                            key={`${token.label}-${token.sequence}`}
                            onClick={() => appendShortcutToken(token)}
                            aria-label={token.label}
                            style={shortcutTokenGridButton(
                              token.kind === "modifier",
                              draftShortcutTokens.some(
                                (current) =>
                                  current.label === token.label &&
                                  current.sequence === token.sequence,
                              ),
                            )}
                          >
                            <span
                              style={{
                                display: "block",
                                width: "100%",
                                lineHeight: 1.1,
                                textAlign: "center",
                              }}
                            >
                              {renderShortcutVisualNode(token.label, "token")}
                            </span>
                          </AmbientButton>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                        gap: "6px",
                      }}
                    >
                      {availableCommonShortcutTokens.map((token) => (
                        <AmbientButton
                          key={`${token.label}-${token.sequence}`}
                          onClick={() => appendShortcutToken(token)}
                          style={shortcutTokenGridButton(
                            false,
                            draftShortcutTokens.some(
                              (current) =>
                                current.label === token.label &&
                                current.sequence === token.sequence,
                            ),
                          )}
                        >
                          {token.label}
                        </AmbientButton>
                      ))}
                    </div>
                  )}

                  <AmbientButton
                    onClick={saveShortcutForm}
                    disabled={
                      !draftShortcutBuild.sequence ||
                      Boolean(draftShortcutEffectiveError)
                    }
                    style={{
                      width: "100%",
                      minHeight: "52px",
                      border: "1px solid var(--zterm-panel-accent-border)",
                      borderRadius: "16px",
                      backgroundColor: "var(--zterm-panel-active)",
                      color: "var(--zterm-panel-accent)",
                      fontWeight: 800,
                      fontSize: "18px",
                      cursor:
                        !draftShortcutBuild.sequence ||
                        draftShortcutEffectiveError
                          ? "not-allowed"
                          : "pointer",
                      opacity:
                        !draftShortcutBuild.sequence ||
                        draftShortcutEffectiveError
                          ? 0.55
                          : 1,
                      marginTop: "6px",
                    }}
                  >
                    {editingShortcutIndex >= 0 ? "保存快捷键" : "添加快捷键"}
                  </AmbientButton>
                </div>
              )}
            </div>
            </div>
          </div>
        </ViewportOverlayPortal>
      )}
    </>
  );
}
