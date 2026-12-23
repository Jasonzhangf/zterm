// @policy-table
import { memo as ReactMemo, type ComponentProps, type ReactNode } from "react";
import { SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE } from "../lib/mobile-ui";
import type { Session } from "../lib/types";

export function copyMenuButtonStyle(disabled = false, subtle = false) {
  return {
    minHeight: "34px",
    padding: "0 12px",
    borderRadius: "12px",
    border: "1px solid var(--zterm-panel-border)",
    background: subtle
      ? "var(--zterm-panel-surface)"
      : disabled
        ? "var(--zterm-panel-surface)"
        : "var(--zterm-panel-active)",
    color: disabled ? "var(--zterm-panel-muted)" : "var(--zterm-panel-text)",
    fontSize: "13px",
    fontWeight: 800,
    cursor: disabled ? "not-allowed" : "pointer",
    whiteSpace: "nowrap" as const,
  };
}



const TerminalQuickBarShell = ReactMemo(function TerminalQuickBarShell({
  bottomPx,
  zIndex = 10,
  centered = false,
  children,
}: {
  bottomPx: number;
  zIndex?: number;
  centered?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-testid="terminal-quickbar-shell"
      data-layout={centered ? 'remote-window-centered' : 'standard'}
      style={{
        position: "absolute",
        left: centered ? "50%" : 0,
        right: centered ? "auto" : 0,
        bottom: `${bottomPx}px`,
        zIndex,
        width: centered ? "min(calc(100vw - 24px), 720px)" : undefined,
        transform: centered ? "translateX(-50%)" : undefined,
        pointerEvents: "auto",
      }}
    >
      {children}
    </div>
  );
});



const TerminalNetworkBanner = ReactMemo(function TerminalNetworkBanner({
  connectionIssueVisible,
  activeSessionState,
  authFailure = false,
  onOpenSettings,
}: {
  connectionIssueVisible: boolean;
  activeSessionState: Session["state"] | null | undefined;
  activeSessionLastError?: string;
  authFailure?: boolean;
  onOpenSettings?: () => void;
}) {
const isAuthFailure = Boolean(authFailure);
const networkBanner = !connectionIssueVisible
    ? null
    : activeSessionState === "error"
      ? isAuthFailure
        ? {
            tone: "var(--zterm-settings-warning)",
            background: "var(--zterm-settings-warning-soft)",
            border: "var(--zterm-settings-warning)",
            title: "账号登录已失效",
            detail: "当前连接因账号已登出或凭证失效被拒绝，请前往设置重新登录中继账号。",
            actionLabel: onOpenSettings ? "去登录" : null,
          }
        : {
            tone: "var(--zterm-settings-danger)",
            background: "var(--zterm-settings-danger-soft)",
            border: "var(--zterm-settings-danger-border)",
            title: "连接失败",
            detail: "标准自动恢复流程未能恢复连接，请点击网络诊断排查当前服务器链路。",
            actionLabel: onOpenSettings ? "网络诊断" : null,
          }
      : null;
return (!networkBanner) ? (() => {
    return null;
  })() : (() => {
return (
    <div
      data-testid="terminal-network-banner"
      data-auth-error={isAuthFailure ? "true" : undefined}
      style={{
        position: "fixed",
        top: "calc(env(safe-area-inset-top, 0px) + 10px)",
        left: 12,
        right: 12,
        zIndex: 140,
        pointerEvents: networkBanner.actionLabel ? "auto" : "none",
        padding: "9px 12px",
        borderRadius: "12px",
        border: `1px solid ${networkBanner.border}`,
        background: networkBanner.background,
        color: "var(--zterm-settings-text)",
        boxShadow: "var(--zterm-settings-shadow)",
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: "10px",
      }}
    >
      <div style={{ minWidth: 0, flex: 1 }}>
        <div
          style={{ fontSize: "13px", fontWeight: 800, color: networkBanner.tone }}
        >
          {networkBanner.title}
        </div>
        <div
          style={{
            marginTop: "3px",
            fontSize: "12px",
            lineHeight: 1.35,
            color: "var(--zterm-settings-muted)",
          }}
        >
          {networkBanner.detail}
        </div>
      </div>
      {networkBanner.actionLabel && onOpenSettings ? (
        <button
          type="button"
          data-testid={isAuthFailure ? "terminal-network-banner-login" : "terminal-network-banner-diagnostics"}
          onClick={() => {
            ((!isAuthFailure) ? (() => {
              SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE.initialCategory.write("system");
            })() : undefined);
            onOpenSettings();
          }}
          style={{
            flexShrink: 0,
            minHeight: "32px",
            padding: "0 12px",
            borderRadius: "10px",
            border: "1px solid var(--zterm-settings-accent-border)",
            background: "var(--zterm-settings-accent)",
            color: "var(--zterm-settings-accent-text)",
            fontSize: "12px",
            fontWeight: 800,
            cursor: "pointer",
            whiteSpace: "nowrap",
          }}
        >
          {networkBanner.actionLabel}
        </button>
      ) : null}
    </div>
  );
})();
});

const TerminalReconnectDialog = ReactMemo(function TerminalReconnectDialog({
  visible: _visible,
  onRetry: _onRetry,
  onOpenConnections: _onOpenConnections,
}: {
  visible: boolean;
  onRetry?: () => void;
  onOpenConnections?: () => void;
}) {
  // Reconnect runs automatically in the background; never block the user with a
  // modal dialog asking whether to reconnect after 10s.
  return null;
});

export type TerminalQuickBarShellProps = ComponentProps<typeof TerminalQuickBarShell>;
export type TerminalNetworkBannerProps = ComponentProps<typeof TerminalNetworkBanner>;
export type TerminalReconnectDialogProps = ComponentProps<typeof TerminalReconnectDialog>;
export { TerminalQuickBarShell, TerminalNetworkBanner, TerminalReconnectDialog };
