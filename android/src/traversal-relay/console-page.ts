export interface ConsolePageOptions {
  basePath: string;
  casdoorEndpoint: string;
  casdoorClientId: string;
  casdoorOrg: string;
  routePath: (path: string) => string;
  redirectUri?: string;
}

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sanitizeBasePath(raw: string): string {
  const trimmed = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return '';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function sanitizeHttpUrl(raw: string, fallback = ''): string {
  const trimmed = String(raw ?? '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  return fallback;
}

export function buildConsolePage(options: ConsolePageOptions): string {
  const basePath = sanitizeBasePath(options.basePath);
  const casdoorEndpoint = sanitizeHttpUrl(options.casdoorEndpoint, '');
  const casdoorOrg = String(options.casdoorOrg ?? '').trim() || 'zterm';
  const casdoorClientId = String(options.casdoorClientId ?? '').trim();
  const consolePath = sanitizeBasePath(options.routePath('/console')) || '/console';
  const redirectUri = options.redirectUri
    ? sanitizeHttpUrl(options.redirectUri, '')
    : '';
  const signupUrl = casdoorEndpoint
    ? `${casdoorEndpoint}/signup/${encodeURIComponent(casdoorOrg)}`
    : '';
  const adminUrl = casdoorEndpoint || '';

  const clientConfig = {
    basePath,
    consolePath,
    casdoorEndpoint,
    casdoorClientId,
    casdoorOrg,
    redirectUri,
    signupUrl,
    adminUrl,
  };

  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>ZTerm Relay 控制台</title>
    <style>
      :root {
        color-scheme: dark;
        --bg: #0b1220;
        --bg-elevated: #0e1628;
        --surface: #111a2d;
        --surface-2: #16223a;
        --border: #1e2d4a;
        --border-strong: #2b3f66;
        --text: #e5eefb;
        --muted: #93a6c5;
        --subtle: #6e83a6;
        --accent: #4b81c7;
        --accent-hover: #5e94da;
        --accent-soft: rgba(75, 129, 199, 0.16);
        --ok: #34d399;
        --ok-soft: rgba(52, 211, 153, 0.14);
        --warn: #fbbf24;
        --warn-soft: rgba(251, 191, 36, 0.14);
        --danger: #f87171;
        --danger-soft: rgba(248, 113, 113, 0.15);
        --shadow: 0 18px 44px rgba(0, 0, 0, 0.34);
        --radius: 14px;
      }
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; background: var(--bg); color: var(--text); }
      body {
        font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
        font-size: 14px;
        line-height: 1.5;
        min-height: 100vh;
      }
      code, .mono {
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        font-size: 12px;
      }
      a { color: #8ab8f2; }
      button, input, select, textarea { font: inherit; color: inherit; }
      .hidden { display: none !important; }

      .shell { max-width: 1240px; margin: 0 auto; padding: 20px 18px 64px; }

      /* Auth view */
      .auth-wrap {
        min-height: 82vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px 0;
      }
      .auth-card {
        width: 100%;
        max-width: 440px;
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 18px;
        padding: 32px 26px;
        box-shadow: var(--shadow);
      }
      .brand-row { display: flex; align-items: center; gap: 12px; margin-bottom: 10px; }
      .brand-dot {
        width: 34px;
        height: 34px;
        border-radius: 10px;
        background: linear-gradient(135deg, #4b81c7 0%, #27538e 100%);
        display: flex;
        align-items: center;
        justify-content: center;
        font-weight: 800;
        font-size: 15px;
        color: #fff;
        letter-spacing: 0.5px;
      }
      .auth-card h1 { margin: 0; font-size: 21px; font-weight: 700; }
      .auth-subtitle { margin: 6px 0 22px; color: var(--muted); font-size: 13px; line-height: 1.6; }
      .auth-actions { display: flex; flex-direction: column; gap: 10px; }
      details.fallback-box {
        margin-top: 20px;
        border-top: 1px solid var(--border);
        padding-top: 14px;
      }
      details.fallback-box summary {
        cursor: pointer;
        color: var(--muted);
        font-size: 13px;
        user-select: none;
        list-style: none;
      }
      details.fallback-box summary::-webkit-details-marker { display: none; }
      details.fallback-box summary::before { content: '▸ '; color: var(--subtle); }
      details.fallback-box[open] summary::before { content: '▾ '; }
      .fallback-form { margin-top: 14px; display: flex; flex-direction: column; gap: 10px; }

      /* Header */
      .topbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
        flex-wrap: wrap;
        padding: 14px 18px;
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: var(--radius);
        box-shadow: var(--shadow);
        margin-bottom: 18px;
      }
      .topbar-left { display: flex; align-items: center; gap: 12px; min-width: 0; }
      .topbar-title { font-size: 17px; font-weight: 700; margin: 0; }
      .topbar-sub { font-size: 12px; color: var(--muted); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
      .topbar-right { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }

      /* Tabs */
      .tabs {
        display: flex;
        gap: 6px;
        margin-bottom: 16px;
        border-bottom: 1px solid var(--border);
        padding-bottom: 10px;
        flex-wrap: wrap;
      }
      .tab-btn {
        background: transparent;
        border: 1px solid transparent;
        color: var(--muted);
        padding: 8px 16px;
        border-radius: 10px;
        cursor: pointer;
        font-weight: 600;
        transition: background 120ms, color 120ms, border-color 120ms;
      }
      .tab-btn:hover { color: var(--text); background: var(--surface-2); }
      .tab-btn.active {
        color: #fff;
        background: var(--accent-soft);
        border-color: rgba(75, 129, 199, 0.48);
      }

      /* Sub-tabs (admin) */
      .subtabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 14px; }
      .subtab-btn {
        padding: 6px 13px;
        border-radius: 999px;
        border: 1px solid var(--border);
        background: var(--surface);
        color: var(--muted);
        cursor: pointer;
        font-size: 13px;
      }
      .subtab-btn.active { background: var(--accent); border-color: var(--accent); color: #fff; }

      /* Buttons */
      .btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        padding: 9px 15px;
        border-radius: 10px;
        border: 1px solid transparent;
        background: var(--accent);
        color: #fff;
        font-weight: 600;
        font-size: 13px;
        cursor: pointer;
        text-decoration: none;
        transition: background 120ms, opacity 120ms;
      }
      .btn:hover:not(:disabled) { background: var(--accent-hover); }
      .btn:disabled { opacity: 0.45; cursor: not-allowed; }
      .btn-secondary {
        background: var(--surface-2);
        border-color: var(--border-strong);
        color: var(--text);
      }
      .btn-secondary:hover:not(:disabled) { background: #1e2e4d; }
      .btn-danger {
        background: var(--danger-soft);
        border-color: rgba(248, 113, 113, 0.36);
        color: #fecaca;
      }
      .btn-danger:hover:not(:disabled) { background: rgba(248, 113, 113, 0.25); }
      .btn-danger-solid { background: #dc2626; color: #fff; }
      .btn-danger-solid:hover:not(:disabled) { background: #ef4444; }
      .btn-sm { padding: 5px 10px; font-size: 12px; border-radius: 8px; }
      .btn-block { width: 100%; }

      /* Cards & panels */
      .card {
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: 18px;
        margin-bottom: 16px;
      }
      .card-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        margin-bottom: 14px;
      }
      .card-title { margin: 0; font-size: 15px; font-weight: 700; }
      .muted { color: var(--muted); font-size: 12px; }

      /* Inputs */
      label.field-label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 6px; }
      .input, .select, .textarea {
        width: 100%;
        padding: 9px 12px;
        border-radius: 10px;
        border: 1px solid var(--border-strong);
        background: var(--bg-elevated);
        color: var(--text);
        outline: none;
      }
      .input:focus, .select:focus, .textarea:focus {
        border-color: var(--accent);
        box-shadow: 0 0 0 2px rgba(75, 129, 199, 0.24);
      }
      .textarea { resize: vertical; min-height: 74px; }
      .toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
      .toolbar .search { flex: 1; min-width: 190px; max-width: 340px; }

      /* Quota bar */
      .quota-box { display: flex; flex-direction: column; gap: 8px; }
      .quota-top { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
      .quota-label { font-size: 13px; font-weight: 600; }
      .quota-value { font-size: 13px; color: var(--muted); }
      .progress-track {
        width: 100%;
        height: 9px;
        border-radius: 999px;
        background: var(--bg-elevated);
        border: 1px solid var(--border);
        overflow: hidden;
      }
      .progress-fill {
        height: 100%;
        border-radius: 999px;
        background: var(--accent);
        transition: width 220ms ease;
      }
      .progress-fill.warn { background: var(--warn); }
      .progress-fill.full { background: var(--danger); }

      /* Alerts / Toast */
      .banner {
        padding: 10px 14px;
        border-radius: 10px;
        border: 1px solid var(--border-strong);
        background: var(--surface-2);
        color: var(--text);
        font-size: 13px;
        margin-bottom: 14px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
      }
      .banner.warn { background: var(--warn-soft); border-color: rgba(251, 191, 36, 0.35); color: #fde68a; }
      .banner.error { background: var(--danger-soft); border-color: rgba(248, 113, 113, 0.35); color: #fecaca; }
      .banner.ok { background: var(--ok-soft); border-color: rgba(52, 211, 153, 0.35); color: #a7f3d0; }

      .toast-stack {
        position: fixed;
        right: 18px;
        bottom: 18px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        z-index: 90;
        max-width: min(380px, calc(100vw - 36px));
      }
      .toast {
        padding: 11px 14px;
        border-radius: 10px;
        background: #17233b;
        border: 1px solid var(--border-strong);
        color: var(--text);
        box-shadow: var(--shadow);
        font-size: 13px;
      }
      .toast.error { border-color: rgba(248, 113, 113, 0.55); background: #2d1820; color: #fecaca; }
      .toast.ok { border-color: rgba(52, 211, 153, 0.45); background: #102a25; color: #a7f3d0; }

      /* Badges */
      .badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 600;
        white-space: nowrap;
        border: 1px solid transparent;
      }
      .badge-ok { background: var(--ok-soft); color: var(--ok); border-color: rgba(52, 211, 153, 0.28); }
      .badge-off { background: rgba(148, 163, 184, 0.12); color: var(--muted); border-color: rgba(148, 163, 184, 0.2); }
      .badge-accent { background: var(--accent-soft); color: #9fc5f5; border-color: rgba(75, 129, 199, 0.34); }
      .badge-warn { background: var(--warn-soft); color: var(--warn); border-color: rgba(251, 191, 36, 0.3); }
      .badge-danger { background: var(--danger-soft); color: var(--danger); border-color: rgba(248, 113, 113, 0.32); }
      .dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; display: inline-block; }

      /* Tables */
      .table-wrap { width: 100%; overflow-x: auto; }
      table { width: 100%; border-collapse: collapse; min-width: 760px; }
      th, td {
        text-align: left;
        padding: 11px 10px;
        border-bottom: 1px solid var(--border);
        vertical-align: top;
      }
      th {
        font-size: 12px;
        font-weight: 600;
        color: var(--muted);
        background: rgba(11, 18, 32, 0.45);
        white-space: nowrap;
      }
      tr:hover td { background: rgba(75, 129, 199, 0.04); }
      .cell-stack { display: flex; flex-direction: column; gap: 3px; }
      .cell-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .badge-group { display: flex; gap: 5px; flex-wrap: wrap; }
      .note-text { color: var(--muted); font-size: 12px; max-width: 220px; word-break: break-word; }
      .empty-cell { text-align: center; color: var(--muted); padding: 28px 12px; }
      .detail-pre {
        margin: 0;
        font-size: 11px;
        color: var(--muted);
        white-space: pre-wrap;
        word-break: break-word;
        max-width: 340px;
      }

      /* Selection action bar */
      .selection-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        padding: 10px 14px;
        border-radius: 10px;
        background: var(--accent-soft);
        border: 1px solid rgba(75, 129, 199, 0.4);
        margin-bottom: 12px;
      }

      /* Admin hero card */
      .admin-callout {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        flex-wrap: wrap;
        background: linear-gradient(120deg, rgba(75, 129, 199, 0.14), rgba(17, 26, 45, 0.96));
        border: 1px solid rgba(75, 129, 199, 0.35);
        border-radius: var(--radius);
        padding: 16px 18px;
        margin-bottom: 16px;
      }
      .admin-callout h2 { margin: 0 0 4px; font-size: 16px; }
      .admin-callout p { margin: 0; color: var(--muted); font-size: 13px; }

      /* Modal */
      .modal-backdrop {
        position: fixed;
        inset: 0;
        background: rgba(5, 9, 18, 0.72);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        z-index: 80;
      }
      .modal {
        width: 100%;
        max-width: 500px;
        max-height: 90vh;
        overflow-y: auto;
        background: var(--surface);
        border: 1px solid var(--border-strong);
        border-radius: 16px;
        padding: 22px;
        box-shadow: var(--shadow);
      }
      .modal h3 { margin: 0 0 10px; font-size: 17px; }
      .modal-body { display: flex; flex-direction: column; gap: 12px; margin-bottom: 18px; }
      .modal-footer { display: flex; justify-content: flex-end; gap: 10px; flex-wrap: wrap; }
      .radio-list { display: flex; flex-direction: column; gap: 8px; }
      .radio-item {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        padding: 10px 12px;
        border-radius: 10px;
        border: 1px solid var(--border);
        background: var(--bg-elevated);
        cursor: pointer;
      }
      .radio-item input { margin-top: 3px; }

      /* Responsive */
      @media (max-width: 720px) {
        .shell { padding: 12px 10px 48px; }
        .topbar { padding: 12px; }
        .card { padding: 14px; }
        .auth-card { padding: 24px 18px; }
      }
    </style>
  </head>
  <body>
    <div class="shell">
      <div id="globalBanner" class="banner hidden" role="status"></div>

      <!-- Login View -->
      <section id="authView" class="auth-wrap">
        <div class="auth-card">
          <div class="brand-row">
            <div class="brand-dot">ZT</div>
            <div>
              <h1>ZTerm Relay 控制台</h1>
            </div>
          </div>
          <p class="auth-subtitle">统一管理个人设备、配额、别名合并与运营审计。使用 Casdoor OIDC (PKCE S256) 安全登录。</p>
          <div id="authNotice" class="banner error hidden"></div>
          <div class="auth-actions">
            <button id="oidcLoginBtn" class="btn btn-block" type="button">使用统一账号登录 (OIDC)</button>
            <a id="signupLink" class="btn btn-secondary btn-block ${signupUrl ? '' : 'hidden'}" href="${escapeHtml(signupUrl || '#')}" target="_blank" rel="noopener noreferrer">邀请码注册</a>
          </div>
          <details class="fallback-box">
            <summary>账号密码登录 (兼容)</summary>
            <form id="passwordLoginForm" class="fallback-form" autocomplete="on">
              <div>
                <label class="field-label" for="fallbackUsername">用户名 / 邮箱</label>
                <input id="fallbackUsername" class="input" name="username" autocomplete="username" required />
              </div>
              <div>
                <label class="field-label" for="fallbackPassword">密码</label>
                <input id="fallbackPassword" class="input" name="password" type="password" autocomplete="current-password" required />
              </div>
              <button id="passwordLoginBtn" class="btn btn-secondary btn-block" type="submit">登录</button>
            </form>
          </details>
          <p class="muted" style="margin: 18px 0 0; text-align: center;">API Base: <code id="apiBaseText">${escapeHtml(basePath || '/')}</code> · Org: <code>${escapeHtml(casdoorOrg)}</code></p>
        </div>
      </section>

      <!-- Authenticated Console View -->
      <section id="appView" class="hidden">
        <header class="topbar">
          <div class="topbar-left">
            <div class="brand-dot">ZT</div>
            <div>
              <h1 class="topbar-title">ZTerm Relay 控制台</h1>
              <div class="topbar-sub">
                <span id="currentUserLabel">未登录</span>
                <span id="currentRoleBadge" class="badge badge-accent hidden"></span>
                <span id="wsStatusBadge" class="badge badge-off"><span class="dot"></span><span>实时流未连接</span></span>
              </div>
            </div>
          </div>
          <div class="topbar-right">
            <button id="refreshAllBtn" class="btn btn-secondary btn-sm" type="button">刷新</button>
            <button id="logoutBtn" class="btn btn-secondary btn-sm" type="button">退出登录</button>
          </div>
        </header>

        <nav class="tabs" role="tablist">
          <button id="tabDevicesBtn" class="tab-btn active" type="button" role="tab" aria-selected="true">我的设备</button>
          <button id="tabAdminBtn" class="tab-btn hidden" type="button" role="tab" aria-selected="false">管理运营</button>
        </nav>

        <!-- Tab 1: My Devices -->
        <div id="tabDevicesPanel">
          <div class="card">
            <div class="quota-box">
              <div class="quota-top">
                <span class="quota-label">设备配额</span>
                <span id="quotaText" class="quota-value">—</span>
              </div>
              <div class="progress-track"><div id="quotaFill" class="progress-fill" style="width: 0%;"></div></div>
              <div id="quotaWarnBanner" class="banner warn hidden" style="margin: 4px 0 0;"></div>
            </div>
          </div>

          <div class="card">
            <div class="card-header">
              <h2 class="card-title">我的设备列表</h2>
              <div class="toolbar">
                <input id="deviceSearchInput" class="input search" type="search" placeholder="搜索设备名 / 别名 / ID / 平台" />
                <label class="muted" style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                  <input id="deviceOnlineOnly" type="checkbox" /> 仅看在线
                </label>
                <button id="deviceRefreshBtn" class="btn btn-secondary btn-sm" type="button">手动刷新</button>
              </div>
            </div>

            <div id="deviceSelectionBar" class="selection-bar hidden">
              <span id="deviceSelectionText">已选中 0 台设备</span>
              <div class="cell-actions">
                <button id="openMergeBtn" class="btn btn-sm" type="button" disabled>合并选中设备</button>
                <button id="clearSelectionBtn" class="btn btn-secondary btn-sm" type="button">清空选择</button>
              </div>
            </div>

            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th style="width:36px;"><input id="selectAllDevices" type="checkbox" aria-label="全选设备" /></th>
                    <th>显示名 / 别名</th>
                    <th>设备 ID</th>
                    <th>平台 / 版本</th>
                    <th>在线状态</th>
                    <th>备注</th>
                    <th>最近活跃</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody id="devicesTableBody"></tbody>
              </table>
            </div>
          </div>
        </div>

        <!-- Tab 2: Admin Operations -->
        <div id="tabAdminPanel" class="hidden">
          <div class="admin-callout">
            <div>
              <h2>Casdoor 统一身份管理后台</h2>
              <p>管理用户、邀请码、SMTP 邮件、OAuth 应用与角色权限。</p>
            </div>
            <a id="casdoorAdminLink" class="btn ${adminUrl ? '' : 'hidden'}" href="${escapeHtml(adminUrl || '#')}" target="_blank" rel="noopener noreferrer">打开 Casdoor 管理后台</a>
          </div>

          <div class="subtabs" role="tablist">
            <button id="adminSubUsersBtn" class="subtab-btn active" type="button">全站用户列表</button>
            <button id="adminSubDevicesBtn" class="subtab-btn" type="button">全站设备列表</button>
            <button id="adminSubAuditBtn" class="subtab-btn" type="button">审计日志</button>
          </div>

          <!-- Admin Users -->
          <div id="adminUsersSection" class="card">
            <div class="card-header">
              <h2 class="card-title">全站用户列表</h2>
              <div class="toolbar">
                <input id="adminUserSearchInput" class="input search" type="search" placeholder="筛选用户名 / 邮箱" />
                <button id="adminUsersRefreshBtn" class="btn btn-secondary btn-sm" type="button">刷新用户</button>
              </div>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>用户名</th>
                    <th>邮箱</th>
                    <th>角色 / 状态</th>
                    <th>设备配额</th>
                    <th>在线设备</th>
                    <th>最近活跃</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody id="adminUsersTableBody"></tbody>
              </table>
            </div>
          </div>

          <!-- Admin Devices -->
          <div id="adminDevicesSection" class="card hidden">
            <div class="card-header">
              <h2 class="card-title">全站设备列表</h2>
              <div class="toolbar">
                <select id="adminDeviceUserFilter" class="select" style="width:auto;min-width:160px;">
                  <option value="">全部用户</option>
                </select>
                <input id="adminDeviceSearchInput" class="input search" type="search" placeholder="搜索设备名 / 别名 / ID / 用户" />
                <button id="adminDevicesRefreshBtn" class="btn btn-secondary btn-sm" type="button">刷新设备</button>
              </div>
            </div>

            <div id="adminSelectionBar" class="selection-bar hidden">
              <span id="adminSelectionText">已选中 0 台设备</span>
              <div class="cell-actions">
                <button id="adminOpenMergeBtn" class="btn btn-sm" type="button" disabled>合并选中设备</button>
                <button id="adminClearSelectionBtn" class="btn btn-secondary btn-sm" type="button">清空选择</button>
              </div>
            </div>

            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th style="width:36px;">选</th>
                    <th>归属用户</th>
                    <th>显示名 / 别名</th>
                    <th>设备 ID</th>
                    <th>平台 / 版本</th>
                    <th>在线状态</th>
                    <th>备注</th>
                    <th>最近活跃</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody id="adminDevicesTableBody"></tbody>
              </table>
            </div>
          </div>

          <!-- Admin Audit Logs -->
          <div id="adminAuditSection" class="card hidden">
            <div class="card-header">
              <h2 class="card-title">审计日志</h2>
              <div class="toolbar">
                <input id="adminAuditSearchInput" class="input search" type="search" placeholder="筛选操作者 / 动作 / 目标" />
                <button id="adminAuditRefreshBtn" class="btn btn-secondary btn-sm" type="button">刷新日志</button>
              </div>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>操作者</th>
                    <th>动作</th>
                    <th>目标用户 / 设备</th>
                    <th>详情</th>
                  </tr>
                </thead>
                <tbody id="adminAuditTableBody"></tbody>
              </table>
            </div>
          </div>
        </div>
      </section>
    </div>

    <div id="modalRoot" class="modal-backdrop hidden" role="dialog" aria-modal="true">
      <div id="modalCard" class="modal"></div>
    </div>

    <div id="toastStack" class="toast-stack" aria-live="polite"></div>

    <script>
      (function () {
        'use strict';

        const CONFIG = ${safeInlineJson(clientConfig)};
        const STORAGE_KEYS = {
          auth: 'ztermRelayConsoleAuth',
          pkceVerifier: 'ztermRelayConsolePkceVerifier',
          pkceState: 'ztermRelayConsolePkceState',
        };

        const state = {
          accessToken: '',
          refreshToken: '',
          user: null,
          quota: null,
          devices: [],
          selectedDeviceIds: new Set(),
          adminUsers: [],
          adminDevices: [],
          adminSelectedKeys: new Set(),
          auditLogs: [],
          activeTab: 'devices',
          activeAdminSubTab: 'users',
          socket: null,
          reconnectTimer: null,
          reconnectAttempt: 0,
          refreshPromise: null,
          manualDisconnect: false,
        };

        const els = {
          globalBanner: document.getElementById('globalBanner'),
          authView: document.getElementById('authView'),
          authNotice: document.getElementById('authNotice'),
          oidcLoginBtn: document.getElementById('oidcLoginBtn'),
          passwordLoginForm: document.getElementById('passwordLoginForm'),
          fallbackUsername: document.getElementById('fallbackUsername'),
          fallbackPassword: document.getElementById('fallbackPassword'),
          appView: document.getElementById('appView'),
          currentUserLabel: document.getElementById('currentUserLabel'),
          currentRoleBadge: document.getElementById('currentRoleBadge'),
          wsStatusBadge: document.getElementById('wsStatusBadge'),
          refreshAllBtn: document.getElementById('refreshAllBtn'),
          logoutBtn: document.getElementById('logoutBtn'),
          tabDevicesBtn: document.getElementById('tabDevicesBtn'),
          tabAdminBtn: document.getElementById('tabAdminBtn'),
          tabDevicesPanel: document.getElementById('tabDevicesPanel'),
          tabAdminPanel: document.getElementById('tabAdminPanel'),
          quotaText: document.getElementById('quotaText'),
          quotaFill: document.getElementById('quotaFill'),
          quotaWarnBanner: document.getElementById('quotaWarnBanner'),
          deviceSearchInput: document.getElementById('deviceSearchInput'),
          deviceOnlineOnly: document.getElementById('deviceOnlineOnly'),
          deviceRefreshBtn: document.getElementById('deviceRefreshBtn'),
          deviceSelectionBar: document.getElementById('deviceSelectionBar'),
          deviceSelectionText: document.getElementById('deviceSelectionText'),
          openMergeBtn: document.getElementById('openMergeBtn'),
          clearSelectionBtn: document.getElementById('clearSelectionBtn'),
          selectAllDevices: document.getElementById('selectAllDevices'),
          devicesTableBody: document.getElementById('devicesTableBody'),
          adminSubUsersBtn: document.getElementById('adminSubUsersBtn'),
          adminSubDevicesBtn: document.getElementById('adminSubDevicesBtn'),
          adminSubAuditBtn: document.getElementById('adminSubAuditBtn'),
          adminUsersSection: document.getElementById('adminUsersSection'),
          adminDevicesSection: document.getElementById('adminDevicesSection'),
          adminAuditSection: document.getElementById('adminAuditSection'),
          adminUserSearchInput: document.getElementById('adminUserSearchInput'),
          adminUsersRefreshBtn: document.getElementById('adminUsersRefreshBtn'),
          adminUsersTableBody: document.getElementById('adminUsersTableBody'),
          adminDeviceUserFilter: document.getElementById('adminDeviceUserFilter'),
          adminDeviceSearchInput: document.getElementById('adminDeviceSearchInput'),
          adminDevicesRefreshBtn: document.getElementById('adminDevicesRefreshBtn'),
          adminSelectionBar: document.getElementById('adminSelectionBar'),
          adminSelectionText: document.getElementById('adminSelectionText'),
          adminOpenMergeBtn: document.getElementById('adminOpenMergeBtn'),
          adminClearSelectionBtn: document.getElementById('adminClearSelectionBtn'),
          adminDevicesTableBody: document.getElementById('adminDevicesTableBody'),
          adminAuditSearchInput: document.getElementById('adminAuditSearchInput'),
          adminAuditRefreshBtn: document.getElementById('adminAuditRefreshBtn'),
          adminAuditTableBody: document.getElementById('adminAuditTableBody'),
          modalRoot: document.getElementById('modalRoot'),
          modalCard: document.getElementById('modalCard'),
          toastStack: document.getElementById('toastStack'),
        };

        function apiUrl(path) {
          return (CONFIG.basePath || '') + path;
        }

        function resolveRedirectUri() {
          if (CONFIG.redirectUri) return CONFIG.redirectUri;
          return window.location.origin + (CONFIG.consolePath || '/console');
        }

        function el(tag, props, children) {
          const node = document.createElement(tag);
          if (props) {
            if (props.className) node.className = props.className;
            if (props.text != null) node.textContent = String(props.text);
            if (props.title != null) node.title = String(props.title);
            if (props.type != null) node.type = String(props.type);
            if (props.value != null) node.value = String(props.value);
            if (props.placeholder != null) node.placeholder = String(props.placeholder);
            if (props.disabled != null) node.disabled = Boolean(props.disabled);
            if (props.checked != null) node.checked = Boolean(props.checked);
            if (props.name != null) node.name = String(props.name);
            if (props.colSpan != null) node.colSpan = props.colSpan;
            if (props.style != null) node.setAttribute('style', String(props.style));
            if (props.ariaLabel != null) node.setAttribute('aria-label', String(props.ariaLabel));
            if (props.onClick) node.addEventListener('click', props.onClick);
            if (props.onChange) node.addEventListener('change', props.onChange);
          }
          if (Array.isArray(children)) {
            for (const child of children) {
              if (child == null || child === false) continue;
              node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
            }
          }
          return node;
        }

        function showToast(message, kind) {
          const toast = el('div', {
            className: 'toast' + (kind ? ' ' + kind : ''),
            text: message,
          });
          els.toastStack.appendChild(toast);
          window.setTimeout(function () {
            if (toast.parentNode) toast.parentNode.removeChild(toast);
          }, 4200);
        }

        function setBanner(message, kind) {
          if (!message) {
            els.globalBanner.className = 'banner hidden';
            els.globalBanner.textContent = '';
            return;
          }
          els.globalBanner.className = 'banner' + (kind ? ' ' + kind : '');
          els.globalBanner.textContent = message;
        }

        function setAuthNotice(message, kind) {
          if (!message) {
            els.authNotice.className = 'banner hidden';
            els.authNotice.textContent = '';
            return;
          }
          els.authNotice.className = 'banner ' + (kind || 'error');
          els.authNotice.textContent = message;
        }

        function isAdmin() {
          return Boolean(state.user && state.user.role === 'admin');
        }

        function isDeviceOnline(device) {
          return Boolean(
            device && (
              device.online
              || (device.client && device.client.connected)
              || (device.daemon && device.daemon.connected)
            )
          );
        }

        function formatTime(value) {
          if (!value) return '-';
          const d = new Date(value);
          if (Number.isNaN(d.getTime())) return String(value);
          return d.toLocaleString('zh-CN', { hour12: false });
        }

        function loadStoredAuth() {
          try {
            const raw = sessionStorage.getItem(STORAGE_KEYS.auth);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (parsed && parsed.accessToken) {
              state.accessToken = parsed.accessToken;
              state.refreshToken = parsed.refreshToken || '';
              state.user = parsed.user || null;
            }
          } catch (err) {
            sessionStorage.removeItem(STORAGE_KEYS.auth);
          }
        }

        function persistAuth(payload) {
          state.accessToken = payload.accessToken || '';
          state.refreshToken = payload.refreshToken || state.refreshToken || '';
          state.user = payload.user || state.user || null;
          sessionStorage.setItem(STORAGE_KEYS.auth, JSON.stringify({
            accessToken: state.accessToken,
            refreshToken: state.refreshToken,
            user: state.user,
          }));
        }

        function clearAuth(notice) {
          state.manualDisconnect = true;
          closeSocket();
          state.accessToken = '';
          state.refreshToken = '';
          state.user = null;
          state.quota = null;
          state.devices = [];
          state.selectedDeviceIds.clear();
          state.adminUsers = [];
          state.adminDevices = [];
          state.adminSelectedKeys.clear();
          state.auditLogs = [];
          sessionStorage.removeItem(STORAGE_KEYS.auth);
          renderAuthView();
          if (notice) setAuthNotice(notice, 'warn');
        }

        function base64UrlEncode(bytes) {
          let binary = '';
          for (let i = 0; i < bytes.length; i += 1) {
            binary += String.fromCharCode(bytes[i]);
          }
          return btoa(binary).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
        }

        function randomUrlSafe(byteCount) {
          const bytes = new Uint8Array(byteCount);
          window.crypto.getRandomValues(bytes);
          return base64UrlEncode(bytes);
        }

        async function computeCodeChallenge(verifier) {
          const encoded = new TextEncoder().encode(verifier);
          const digest = await window.crypto.subtle.digest('SHA-256', encoded);
          return base64UrlEncode(new Uint8Array(digest));
        }

        async function startOidcLogin() {
          if (!CONFIG.casdoorEndpoint || !CONFIG.casdoorClientId) {
            setAuthNotice('未配置 Casdoor Endpoint 或 Client ID，请使用下方账号密码登录或联系管理员。', 'warn');
            return;
          }
          if (!window.crypto || !window.crypto.subtle) {
            setAuthNotice('当前浏览器不支持 Web Crypto (需 HTTPS 或 localhost)，无法发起 PKCE 登录。', 'error');
            return;
          }
          try {
            const verifier = randomUrlSafe(48);
            const pkceState = randomUrlSafe(24);
            const challenge = await computeCodeChallenge(verifier);
            sessionStorage.setItem(STORAGE_KEYS.pkceVerifier, verifier);
            sessionStorage.setItem(STORAGE_KEYS.pkceState, pkceState);
            const authUrl = new URL(CONFIG.casdoorEndpoint + '/login/oauth/authorize');
            authUrl.searchParams.set('client_id', CONFIG.casdoorClientId);
            authUrl.searchParams.set('response_type', 'code');
            authUrl.searchParams.set('redirect_uri', resolveRedirectUri());
            authUrl.searchParams.set('scope', 'openid profile email');
            authUrl.searchParams.set('state', pkceState);
            authUrl.searchParams.set('code_challenge', challenge);
            authUrl.searchParams.set('code_challenge_method', 'S256');
            window.location.assign(authUrl.toString());
          } catch (err) {
            setAuthNotice('发起 OIDC 登录失败: ' + (err && err.message ? err.message : String(err)), 'error');
          }
        }

        function stripOAuthQueryParams() {
          const url = new URL(window.location.href);
          url.searchParams.delete('code');
          url.searchParams.delete('state');
          url.searchParams.delete('error');
          url.searchParams.delete('error_description');
          window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
        }

        async function handleOidcCallbackIfPresent() {
          const params = new URLSearchParams(window.location.search);
          const oauthError = params.get('error');
          if (oauthError) {
            const desc = params.get('error_description') || oauthError;
            stripOAuthQueryParams();
            setAuthNotice('登录被取消或失败: ' + desc, 'error');
            return false;
          }
          const code = params.get('code');
          const returnedState = params.get('state');
          if (!code) return false;

          const expectedState = sessionStorage.getItem(STORAGE_KEYS.pkceState) || '';
          const codeVerifier = sessionStorage.getItem(STORAGE_KEYS.pkceVerifier) || '';
          sessionStorage.removeItem(STORAGE_KEYS.pkceState);
          sessionStorage.removeItem(STORAGE_KEYS.pkceVerifier);
          stripOAuthQueryParams();

          if (!expectedState || returnedState !== expectedState || !codeVerifier) {
            setAuthNotice('登录状态校验失败 (PKCE state 不匹配)，请重试登录。', 'error');
            return false;
          }

          try {
            setAuthNotice('正在完成 OIDC 登录交换…', 'ok');
            const response = await fetch(apiUrl('/api/auth/oidc/exchange'), {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                code: code,
                codeVerifier: codeVerifier,
                redirectUri: resolveRedirectUri(),
              }),
            });
            const data = await response.json().catch(function () { return {}; });
            if (!response.ok || !data.ok) {
              throw new Error(data.message || ('HTTP ' + response.status));
            }
            persistAuth(data);
            setAuthNotice('', '');
            showToast('登录成功', 'ok');
            return true;
          } catch (err) {
            setAuthNotice('OIDC 换取令牌失败: ' + (err && err.message ? err.message : String(err)), 'error');
            return false;
          }
        }

        async function refreshAccessToken() {
          if (!state.refreshToken) return false;
          if (state.refreshPromise) return state.refreshPromise;
          state.refreshPromise = (async function () {
            try {
              const response = await fetch(apiUrl('/api/auth/refresh'), {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ refreshToken: state.refreshToken }),
              });
              const data = await response.json().catch(function () { return {}; });
              if (!response.ok || !data.ok || !data.accessToken) return false;
              persistAuth(data);
              return true;
            } catch (err) {
              return false;
            } finally {
              state.refreshPromise = null;
            }
          })();
          return state.refreshPromise;
        }

        async function apiFetch(path, options, allowRetry) {
          const opts = Object.assign({}, options || {});
          const headers = Object.assign({}, opts.headers || {});
          if (state.accessToken) {
            headers.authorization = 'Bearer ' + state.accessToken;
          }
          if (opts.body != null && !headers['content-type']) {
            headers['content-type'] = 'application/json';
          }
          opts.headers = headers;
          const response = await fetch(apiUrl(path), opts);
          if (response.status === 401 && allowRetry !== false && state.refreshToken) {
            const refreshed = await refreshAccessToken();
            if (refreshed) {
              return apiFetch(path, options, false);
            }
          }
          const data = await response.json().catch(function () { return {}; });
          if (response.status === 401) {
            clearAuth('登录会话已过期，请重新登录。');
            throw new Error(data.message || '未登录或会话过期');
          }
          if (!response.ok || data.ok === false) {
            const err = new Error(data.message || ('请求失败 (HTTP ' + response.status + ')'));
            err.code = data.code || data.error || '';
            err.status = response.status;
            err.payload = data;
            throw err;
          }
          return data;
        }

        async function handlePasswordLogin(event) {
          event.preventDefault();
          const username = els.fallbackUsername.value.trim();
          const password = els.fallbackPassword.value;
          if (!username || !password) return;
          try {
            setAuthNotice('正在登录…', 'ok');
            const response = await fetch(apiUrl('/api/auth/login'), {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ username: username, password: password }),
            });
            const data = await response.json().catch(function () { return {}; });
            if (!response.ok || !data.ok) {
              throw new Error(data.message || ('HTTP ' + response.status));
            }
            persistAuth(data);
            els.fallbackPassword.value = '';
            setAuthNotice('', '');
            await enterAuthenticatedApp();
          } catch (err) {
            setAuthNotice('登录失败: ' + (err && err.message ? err.message : String(err)), 'error');
          }
        }

        function closeSocket() {
          if (state.reconnectTimer) {
            window.clearTimeout(state.reconnectTimer);
            state.reconnectTimer = null;
          }
          if (state.socket) {
            try { state.socket.close(); } catch (err) {}
            state.socket = null;
          }
          updateWsBadge('off', '实时流未连接');
        }

        function updateWsBadge(kind, label) {
          els.wsStatusBadge.className = 'badge ' + (kind === 'ok' ? 'badge-ok' : (kind === 'warn' ? 'badge-warn' : 'badge-off'));
          els.wsStatusBadge.replaceChildren(
            el('span', { className: 'dot' }),
            el('span', { text: label })
          );
        }

        function scheduleSocketReconnect() {
          if (state.manualDisconnect || !state.accessToken) return;
          if (state.reconnectTimer) return;
          const delayMs = Math.min(15000, 1000 * Math.pow(2, Math.min(state.reconnectAttempt, 4)));
          state.reconnectAttempt += 1;
          updateWsBadge('warn', Math.round(delayMs / 1000) + 's 后重连');
          state.reconnectTimer = window.setTimeout(function () {
            state.reconnectTimer = null;
            connectDevicesSocket();
          }, delayMs);
        }

        function connectDevicesSocket() {
          if (!state.accessToken) return;
          if (state.socket && state.socket.readyState < 2) return;
          state.manualDisconnect = false;
          const proto = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
          const wsUrl = new URL(proto + window.location.host + apiUrl('/ws/devices'));
          wsUrl.searchParams.set('token', state.accessToken);
          const ws = new WebSocket(wsUrl.toString());
          state.socket = ws;
          updateWsBadge('warn', '实时流连接中');

          ws.onopen = function () {
            state.reconnectAttempt = 0;
            updateWsBadge('ok', '实时流已连接');
            ws.send(JSON.stringify({ type: 'devices-request', payload: {} }));
          };

          ws.onmessage = function (event) {
            try {
              const msg = JSON.parse(event.data);
              if (msg.type === 'devices-snapshot' || msg.type === 'device-updated') {
                if (msg.payload && Array.isArray(msg.payload.devices)) {
                  state.devices = msg.payload.devices;
                }
                if (msg.payload && msg.payload.quota) {
                  state.quota = msg.payload.quota;
                }
                renderQuota();
                renderDevices();
              } else if (msg.type === 'relay-error') {
                showToast(msg.reason || '设备流错误', 'error');
              }
            } catch (err) {
              showToast('设备流消息解析失败', 'error');
            }
          };

          ws.onerror = function () {
            updateWsBadge('warn', '实时流异常');
          };

          ws.onclose = function (event) {
            if (state.socket === ws) state.socket = null;
            if (event.code === 4010) {
              setBanner('设备或会话已被服务端断开 (关闭码 4010)。', 'warn');
              updateWsBadge('off', '已断开 (4010)');
              return;
            }
            if (event.code === 4001 || event.code === 4003) {
              clearAuth('鉴权失效，请重新登录。');
              return;
            }
            updateWsBadge('off', '实时流已断开');
            scheduleSocketReconnect();
          };
        }

        async function loadDevices() {
          const data = await apiFetch('/api/devices', { method: 'GET' });
          state.devices = Array.isArray(data.devices) ? data.devices : [];
          if (data.quota) {
            state.quota = data.quota;
          }
          const validIds = new Set(state.devices.map(function (d) { return d.deviceId; }));
          for (const id of Array.from(state.selectedDeviceIds)) {
            if (!validIds.has(id)) state.selectedDeviceIds.delete(id);
          }
          renderQuota();
          renderDevices();
        }

        async function loadAdminUsers() {
          if (!isAdmin()) return;
          const data = await apiFetch('/api/admin/users', { method: 'GET' });
          state.adminUsers = Array.isArray(data.users) ? data.users : [];
          renderAdminUserFilter();
          renderAdminUsers();
        }

        async function loadAdminDevices() {
          if (!isAdmin()) return;
          const userId = els.adminDeviceUserFilter.value;
          const query = userId ? ('?userId=' + encodeURIComponent(userId)) : '';
          const data = await apiFetch('/api/admin/devices' + query, { method: 'GET' });
          state.adminDevices = Array.isArray(data.devices) ? data.devices : [];
          const validKeys = new Set(state.adminDevices.map(adminDeviceKey));
          for (const key of Array.from(state.adminSelectedKeys)) {
            if (!validKeys.has(key)) state.adminSelectedKeys.delete(key);
          }
          renderAdminDevices();
        }

        async function loadAuditLogs() {
          if (!isAdmin()) return;
          const data = await apiFetch('/api/admin/audit-logs?limit=200', { method: 'GET' });
          state.auditLogs = Array.isArray(data.entries)
            ? data.entries
            : (Array.isArray(data.logs) ? data.logs : (Array.isArray(data.auditLogs) ? data.auditLogs : []));
          renderAuditLogs();
        }

        function renderAuthView() {
          els.authView.classList.remove('hidden');
          els.appView.classList.add('hidden');
        }

        function renderAppChrome() {
          els.authView.classList.add('hidden');
          els.appView.classList.remove('hidden');
          const displayName = (state.user && (state.user.username || state.user.email || state.user.userId || state.user.id)) || '未知用户';
          els.currentUserLabel.textContent = displayName;
          if (isAdmin()) {
            els.currentRoleBadge.classList.remove('hidden');
            els.currentRoleBadge.textContent = '管理员';
            els.tabAdminBtn.classList.remove('hidden');
          } else {
            els.currentRoleBadge.classList.add('hidden');
            els.tabAdminBtn.classList.add('hidden');
            state.activeTab = 'devices';
          }
          renderTabs();
        }

        function renderTabs() {
          const onAdmin = state.activeTab === 'admin' && isAdmin();
          els.tabDevicesBtn.classList.toggle('active', !onAdmin);
          els.tabDevicesBtn.setAttribute('aria-selected', String(!onAdmin));
          els.tabAdminBtn.classList.toggle('active', onAdmin);
          els.tabAdminBtn.setAttribute('aria-selected', String(onAdmin));
          els.tabDevicesPanel.classList.toggle('hidden', onAdmin);
          els.tabAdminPanel.classList.toggle('hidden', !onAdmin);

          if (onAdmin) {
            const sub = state.activeAdminSubTab;
            els.adminSubUsersBtn.classList.toggle('active', sub === 'users');
            els.adminSubDevicesBtn.classList.toggle('active', sub === 'devices');
            els.adminSubAuditBtn.classList.toggle('active', sub === 'audit');
            els.adminUsersSection.classList.toggle('hidden', sub !== 'users');
            els.adminDevicesSection.classList.toggle('hidden', sub !== 'devices');
            els.adminAuditSection.classList.toggle('hidden', sub !== 'audit');
          }
        }

        function renderQuota() {
          const used = state.quota && typeof state.quota.used === 'number'
            ? state.quota.used
            : state.devices.length;
          const unlimited = Boolean(
            (state.quota && state.quota.unlimited)
            || isAdmin()
            || (state.quota && state.quota.limit == null)
          );
          const limit = unlimited ? null : (state.quota ? state.quota.limit : null);

          if (unlimited || limit == null) {
            els.quotaText.textContent = used + ' / 不限';
            els.quotaFill.className = 'progress-fill';
            els.quotaFill.style.width = used > 0 ? '18%' : '0%';
            els.quotaWarnBanner.classList.add('hidden');
            els.quotaWarnBanner.textContent = '';
            return;
          }

          const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100;
          els.quotaText.textContent = used + ' / ' + limit;
          els.quotaFill.style.width = pct + '%';
          if (used >= limit) {
            els.quotaFill.className = 'progress-fill full';
            els.quotaWarnBanner.classList.remove('hidden');
            els.quotaWarnBanner.textContent = 'DEVICE_QUOTA_EXCEEDED：设备配额已满（' + used + ' / ' + limit + '），新设备接入将被拒绝。请删除或合并闲置设备，或联系管理员调整配额。';
          } else if (pct >= 80) {
            els.quotaFill.className = 'progress-fill warn';
            els.quotaWarnBanner.classList.remove('hidden');
            els.quotaWarnBanner.textContent = '设备配额即将用尽（' + used + ' / ' + limit + '）。';
          } else {
            els.quotaFill.className = 'progress-fill';
            els.quotaWarnBanner.classList.add('hidden');
            els.quotaWarnBanner.textContent = '';
          }
        }

        function buildStatusBadges(device) {
          const clientUp = Boolean(device.client && device.client.connected);
          const daemonUp = Boolean(device.daemon && device.daemon.connected);
          const hostId = (device.daemon && device.daemon.hostId) || '';
          return el('div', { className: 'badge-group' }, [
            el('span', { className: 'badge ' + (clientUp ? 'badge-ok' : 'badge-off') }, [
              el('span', { className: 'dot' }),
              el('span', { text: clientUp ? 'Client 在线' : 'Client 离线' }),
            ]),
            el('span', {
              className: 'badge ' + (daemonUp ? 'badge-ok' : 'badge-off'),
              title: hostId ? ('hostId: ' + hostId) : '',
            }, [
              el('span', { className: 'dot' }),
              el('span', { text: daemonUp ? 'Daemon 在线' : 'Daemon 离线' }),
            ]),
          ]);
        }

        function buildDeviceNameCell(device) {
          const children = [
            el('div', { style: 'font-weight:600;', text: device.deviceName || '(未命名设备)' }),
          ];
          if (device.alias) {
            children.push(el('span', { className: 'badge badge-accent', style: 'width:fit-content;', text: '别名: ' + device.alias }));
          }
          return el('div', { className: 'cell-stack' }, children);
        }

        function filteredUserDevices() {
          const q = els.deviceSearchInput.value.trim().toLowerCase();
          const onlineOnly = els.deviceOnlineOnly.checked;
          return state.devices.filter(function (device) {
            if (onlineOnly && !isDeviceOnline(device)) return false;
            if (!q) return true;
            const hay = [
              device.deviceName || '',
              device.alias || '',
              device.deviceId || '',
              device.platform || '',
              device.note || '',
              (device.daemon && device.daemon.hostId) || '',
            ].join(' ').toLowerCase();
            return hay.includes(q);
          });
        }

        function renderDevices() {
          const list = filteredUserDevices();
          const selectedCount = state.selectedDeviceIds.size;
          els.deviceSelectionBar.classList.toggle('hidden', selectedCount === 0);
          els.deviceSelectionText.textContent = '已选中 ' + selectedCount + ' 台设备';
          els.openMergeBtn.disabled = selectedCount < 2;
          els.selectAllDevices.checked = list.length > 0 && list.every(function (d) { return state.selectedDeviceIds.has(d.deviceId); });

          if (list.length === 0) {
            els.devicesTableBody.replaceChildren(
              el('tr', null, [
                el('td', { colSpan: 8, className: 'empty-cell', text: state.devices.length === 0 ? '暂无已绑定设备' : '没有符合筛选条件的设备' }),
              ])
            );
            return;
          }

          const rows = list.map(function (device) {
            const checked = state.selectedDeviceIds.has(device.deviceId);
            const checkbox = el('input', {
              type: 'checkbox',
              checked: checked,
              ariaLabel: '选择设备 ' + device.deviceId,
              onChange: function (ev) {
                if (ev.target.checked) state.selectedDeviceIds.add(device.deviceId);
                else state.selectedDeviceIds.delete(device.deviceId);
                renderDevices();
              },
            });

            const versionLines = [el('div', { text: device.platform || '-' })];
            const verParts = [];
            if (device.appVersion) verParts.push('App ' + device.appVersion);
            if (device.daemon && device.daemon.version) verParts.push('Daemon ' + device.daemon.version);
            versionLines.push(el('div', { className: 'muted mono', text: verParts.join(' · ') || '-' }));

            const idChildren = [el('code', { text: device.deviceId })];
            if (device.daemon && device.daemon.hostId) {
              idChildren.push(el('div', { className: 'muted mono', text: 'hostId: ' + device.daemon.hostId }));
            }

            return el('tr', null, [
              el('td', null, [checkbox]),
              el('td', null, [buildDeviceNameCell(device)]),
              el('td', null, [el('div', { className: 'cell-stack' }, idChildren)]),
              el('td', null, [el('div', { className: 'cell-stack' }, versionLines)]),
              el('td', null, [buildStatusBadges(device)]),
              el('td', null, [el('div', { className: 'note-text', text: device.note || '-' })]),
              el('td', null, [el('span', { className: 'muted', text: formatTime(device.lastSeenAt || device.updatedAt) })]),
              el('td', null, [
                el('div', { className: 'cell-actions' }, [
                  el('button', {
                    type: 'button',
                    className: 'btn btn-secondary btn-sm',
                    text: '编辑',
                    onClick: function () { openEditDeviceModal(device, null); },
                  }),
                  el('button', {
                    type: 'button',
                    className: 'btn btn-danger btn-sm',
                    text: '删除',
                    onClick: function () { openDeleteDeviceModal(device, null); },
                  }),
                ]),
              ]),
            ]);
          });

          els.devicesTableBody.replaceChildren.apply(els.devicesTableBody, rows);
        }

        function adminDeviceKey(device) {
          return (device.userId || '') + '::' + (device.deviceId || '');
        }

        function renderAdminUserFilter() {
          const prev = els.adminDeviceUserFilter.value;
          const opts = [el('option', { value: '', text: '全部用户' })];
          for (const u of state.adminUsers) {
            opts.push(el('option', {
              value: u.userId,
              text: (u.username || u.email || u.userId) + ' (' + (u.deviceCount || 0) + ')',
            }));
          }
          els.adminDeviceUserFilter.replaceChildren.apply(els.adminDeviceUserFilter, opts);
          els.adminDeviceUserFilter.value = prev;
        }

        function renderAdminUsers() {
          const q = els.adminUserSearchInput.value.trim().toLowerCase();
          const list = state.adminUsers.filter(function (u) {
            if (!q) return true;
            return [u.username || '', u.email || '', u.userId || '', u.role || ''].join(' ').toLowerCase().includes(q);
          });

          if (list.length === 0) {
            els.adminUsersTableBody.replaceChildren(
              el('tr', null, [el('td', { colSpan: 7, className: 'empty-cell', text: '暂无用户数据' })])
            );
            return;
          }

          const rows = list.map(function (u) {
            const limitLabel = u.role === 'admin' || u.effectiveLimit == null
              ? '不限'
              : String(u.effectiveLimit);
            const badges = [
              el('span', {
                className: 'badge ' + (u.role === 'admin' ? 'badge-accent' : 'badge-off'),
                text: u.role === 'admin' ? 'admin' : 'user',
              }),
            ];
            if (u.disabled) {
              badges.push(el('span', { className: 'badge badge-danger', text: '已禁用' }));
            }

            return el('tr', null, [
              el('td', null, [
                el('div', { className: 'cell-stack' }, [
                  el('span', { style: 'font-weight:600;', text: u.username || '-' }),
                  el('code', { className: 'muted', text: u.userId || '' }),
                ]),
              ]),
              el('td', null, [el('span', { text: u.email || '-' })]),
              el('td', null, [el('div', { className: 'badge-group' }, badges)]),
              el('td', null, [el('span', { text: String(u.deviceCount || 0) + ' / ' + limitLabel })]),
              el('td', null, [el('span', { className: (u.onlineCount || 0) > 0 ? 'badge badge-ok' : 'badge badge-off', text: String(u.onlineCount || 0) + ' 在线' })]),
              el('td', null, [el('span', { className: 'muted', text: formatTime(u.lastSeenAt) })]),
              el('td', null, [
                el('div', { className: 'cell-actions' }, [
                  el('button', {
                    type: 'button',
                    className: 'btn btn-secondary btn-sm',
                    text: '调整配额',
                    onClick: function () { openQuotaModal(u); },
                  }),
                  el('button', {
                    type: 'button',
                    className: 'btn btn-danger btn-sm',
                    text: '强制踢下线',
                    onClick: function () { openKickUserModal(u); },
                  }),
                ]),
              ]),
            ]);
          });

          els.adminUsersTableBody.replaceChildren.apply(els.adminUsersTableBody, rows);
        }

        function renderAdminDevices() {
          const q = els.adminDeviceSearchInput.value.trim().toLowerCase();
          const list = state.adminDevices.filter(function (device) {
            if (!q) return true;
            return [
              device.username || '',
              device.userId || '',
              device.deviceName || '',
              device.alias || '',
              device.deviceId || '',
              device.platform || '',
              device.note || '',
            ].join(' ').toLowerCase().includes(q);
          });

          const selectedCount = state.adminSelectedKeys.size;
          els.adminSelectionBar.classList.toggle('hidden', selectedCount === 0);
          els.adminSelectionText.textContent = '已选中 ' + selectedCount + ' 台设备';
          els.adminOpenMergeBtn.disabled = selectedCount < 2;

          if (list.length === 0) {
            els.adminDevicesTableBody.replaceChildren(
              el('tr', null, [el('td', { colSpan: 9, className: 'empty-cell', text: '暂无设备数据' })])
            );
            return;
          }

          const rows = list.map(function (device) {
            const key = adminDeviceKey(device);
            const checkbox = el('input', {
              type: 'checkbox',
              checked: state.adminSelectedKeys.has(key),
              ariaLabel: '选择全站设备 ' + device.deviceId,
              onChange: function (ev) {
                if (ev.target.checked) state.adminSelectedKeys.add(key);
                else state.adminSelectedKeys.delete(key);
                renderAdminDevices();
              },
            });

            return el('tr', null, [
              el('td', null, [checkbox]),
              el('td', null, [
                el('div', { className: 'cell-stack' }, [
                  el('span', { style: 'font-weight:600;', text: device.username || '-' }),
                  el('code', { className: 'muted', text: device.userId || '' }),
                ]),
              ]),
              el('td', null, [buildDeviceNameCell(device)]),
              el('td', null, [el('code', { text: device.deviceId })]),
              el('td', null, [el('span', { text: [device.platform || '-', device.appVersion || ''].filter(Boolean).join(' · ') })]),
              el('td', null, [buildStatusBadges(device)]),
              el('td', null, [el('div', { className: 'note-text', text: device.note || '-' })]),
              el('td', null, [el('span', { className: 'muted', text: formatTime(device.lastSeenAt || device.updatedAt) })]),
              el('td', null, [
                el('div', { className: 'cell-actions' }, [
                  el('button', {
                    type: 'button',
                    className: 'btn btn-secondary btn-sm',
                    text: '编辑',
                    onClick: function () { openEditDeviceModal(device, device.userId || null); },
                  }),
                  el('button', {
                    type: 'button',
                    className: 'btn btn-danger btn-sm',
                    text: '删除',
                    onClick: function () { openDeleteDeviceModal(device, device.userId || null); },
                  }),
                ]),
              ]),
            ]);
          });

          els.adminDevicesTableBody.replaceChildren.apply(els.adminDevicesTableBody, rows);
        }

        function renderAuditLogs() {
          const q = els.adminAuditSearchInput.value.trim().toLowerCase();
          const list = state.auditLogs.filter(function (log) {
            if (!q) return true;
            return [
              log.actorUsername || '',
              log.actorUserId || '',
              log.action || '',
              log.targetUserId || '',
              log.targetDeviceId || '',
              typeof log.detail === 'string' ? log.detail : JSON.stringify(log.detail || log.detailJson || {}),
            ].join(' ').toLowerCase().includes(q);
          });

          if (list.length === 0) {
            els.adminAuditTableBody.replaceChildren(
              el('tr', null, [el('td', { colSpan: 5, className: 'empty-cell', text: '暂无审计日志' })])
            );
            return;
          }

          const rows = list.map(function (log) {
            const detailRaw = log.detail != null ? log.detail : (log.detailJson != null ? log.detailJson : '{}');
            const detailText = typeof detailRaw === 'string' ? detailRaw : JSON.stringify(detailRaw, null, 2);
            const targetParts = [];
            if (log.targetUserId) targetParts.push('user: ' + log.targetUserId);
            if (log.targetDeviceId) targetParts.push('device: ' + log.targetDeviceId);
            return el('tr', null, [
              el('td', null, [el('span', { className: 'muted', text: formatTime(log.createdAt) })]),
              el('td', null, [
                el('div', { className: 'cell-stack' }, [
                  el('span', { text: log.actorUsername || '-' }),
                  el('code', { className: 'muted', text: log.actorUserId || '' }),
                ]),
              ]),
              el('td', null, [el('span', { className: 'badge badge-accent', text: log.action || '-' })]),
              el('td', null, [el('code', { text: targetParts.join(' / ') || '-' })]),
              el('td', null, [el('pre', { className: 'detail-pre', text: detailText })]),
            ]);
          });

          els.adminAuditTableBody.replaceChildren.apply(els.adminAuditTableBody, rows);
        }

        function openModal(title, bodyNodes, footerNodes) {
          els.modalCard.replaceChildren(
            el('h3', { text: title }),
            el('div', { className: 'modal-body' }, bodyNodes),
            el('div', { className: 'modal-footer' }, footerNodes)
          );
          els.modalRoot.classList.remove('hidden');
        }

        function closeModal() {
          els.modalRoot.classList.add('hidden');
          els.modalCard.replaceChildren();
        }

        function openEditDeviceModal(device, ownerUserId) {
          const nameInput = el('input', { className: 'input', value: device.deviceName || '', placeholder: '显示名' });
          const aliasInput = el('input', { className: 'input', value: device.alias || '', placeholder: '可选别名（如 办公室主力机）' });
          const noteInput = el('textarea', { className: 'textarea', placeholder: '备注信息' });
          noteInput.value = device.note || '';

          const saveBtn = el('button', {
            type: 'button',
            className: 'btn',
            text: '保存',
            onClick: async function () {
              saveBtn.disabled = true;
              try {
                const payload = {
                  deviceName: nameInput.value.trim(),
                  alias: aliasInput.value.trim(),
                  note: noteInput.value.trim(),
                };
                if (ownerUserId) payload.userId = ownerUserId;
                await apiFetch('/api/devices/' + encodeURIComponent(device.deviceId), {
                  method: 'PATCH',
                  body: JSON.stringify(payload),
                });
                closeModal();
                showToast('设备信息已更新', 'ok');
                await Promise.all([loadDevices(), ownerUserId ? loadAdminDevices() : Promise.resolve()]);
              } catch (err) {
                saveBtn.disabled = false;
                showToast('更新失败: ' + err.message, 'error');
              }
            },
          });

          openModal(
            '编辑设备 · ' + device.deviceId,
            [
              el('div', null, [el('label', { className: 'field-label', text: '显示名' }), nameInput]),
              el('div', null, [el('label', { className: 'field-label', text: '别名' }), aliasInput]),
              el('div', null, [el('label', { className: 'field-label', text: '备注' }), noteInput]),
            ],
            [
              el('button', { type: 'button', className: 'btn btn-secondary', text: '取消', onClick: closeModal }),
              saveBtn,
            ]
          );
        }

        function openDeleteDeviceModal(device, ownerUserId) {
          const online = isDeviceOnline(device);
          const bodyNodes = [
            el('div', {
              text: '确定删除设备「' + (device.deviceName || device.deviceId) + '」（' + device.deviceId + '）吗？',
            }),
            el('div', {
              className: 'muted',
              text: '删除后将移除该设备记录、关联别名，并解除对应 CLI 槽位绑定。此操作不可撤销。',
            }),
          ];
          if (online) {
            bodyNodes.push(
              el('div', {
                className: 'banner error',
                style: 'margin:0;',
                text: '警告：该设备当前在线！删除将立即断开其活跃 WebSocket 连接（关闭码 4010）。',
              })
            );
          }

          const deleteBtn = el('button', {
            type: 'button',
            className: 'btn btn-danger-solid',
            text: online ? '确认断开并删除' : '确认删除',
            onClick: async function () {
              deleteBtn.disabled = true;
              try {
                const query = ownerUserId ? ('?userId=' + encodeURIComponent(ownerUserId)) : '';
                await apiFetch('/api/devices/' + encodeURIComponent(device.deviceId) + query, {
                  method: 'DELETE',
                });
                state.selectedDeviceIds.delete(device.deviceId);
                if (ownerUserId) state.adminSelectedKeys.delete(ownerUserId + '::' + device.deviceId);
                closeModal();
                showToast('设备已删除', 'ok');
                await Promise.all([loadDevices(), ownerUserId ? loadAdminDevices() : Promise.resolve()]);
              } catch (err) {
                deleteBtn.disabled = false;
                showToast('删除失败: ' + err.message, 'error');
              }
            },
          });

          openModal(
            '删除设备确认',
            bodyNodes,
            [
              el('button', { type: 'button', className: 'btn btn-secondary', text: '取消', onClick: closeModal }),
              deleteBtn,
            ]
          );
        }

        function openMergeModal(devices, ownerUserId) {
          if (!Array.isArray(devices) || devices.length < 2) {
            showToast('请至少选择 2 台设备进行合并', 'error');
            return;
          }
          if (ownerUserId === '__mixed__') {
            showToast('只能合并同一归属用户下的设备，请重新选择', 'error');
            return;
          }

          let primaryId = devices[0].deviceId;
          const radioList = el('div', { className: 'radio-list' });
          const summaryEl = el('div', { className: 'muted' });

          function refreshSummary() {
            const sources = devices
              .filter(function (d) { return d.deviceId !== primaryId; })
              .map(function (d) { return d.deviceId; });
            summaryEl.textContent = '被合并设备（将吸收历史 hostId/deviceId 别名与 CLI 槽位）：' + sources.join('、');
          }

          for (const device of devices) {
            const radio = el('input', {
              type: 'radio',
              name: 'mergePrimaryDevice',
              value: device.deviceId,
              checked: device.deviceId === primaryId,
              onChange: function () {
                primaryId = device.deviceId;
                refreshSummary();
              },
            });
            const label = el('label', { className: 'radio-item' }, [
              radio,
              el('div', { className: 'cell-stack' }, [
                el('span', { style: 'font-weight:600;', text: (device.deviceName || '(未命名设备)') + (device.alias ? ' [' + device.alias + ']' : '') }),
                el('code', { className: 'muted', text: device.deviceId + (device.daemon && device.daemon.hostId ? ' · hostId: ' + device.daemon.hostId : '') }),
              ]),
            ]);
            radioList.appendChild(label);
          }
          refreshSummary();

          const confirmBtn = el('button', {
            type: 'button',
            className: 'btn',
            text: '确认合并',
            onClick: async function () {
              const sourceDeviceIds = devices
                .filter(function (d) { return d.deviceId !== primaryId; })
                .map(function (d) { return d.deviceId; });
              confirmBtn.disabled = true;
              try {
                const payload = {
                  targetDeviceId: primaryId,
                  sourceDeviceIds: sourceDeviceIds,
                };
                if (ownerUserId) payload.userId = ownerUserId;
                await apiFetch('/api/devices/merge', {
                  method: 'POST',
                  body: JSON.stringify(payload),
                });
                state.selectedDeviceIds.clear();
                state.adminSelectedKeys.clear();
                closeModal();
                showToast('设备合并完成', 'ok');
                await Promise.all([loadDevices(), ownerUserId ? loadAdminDevices() : Promise.resolve()]);
              } catch (err) {
                confirmBtn.disabled = false;
                showToast('合并失败: ' + err.message, 'error');
              }
            },
          });

          openModal(
            '合并选中设备 (' + devices.length + ' 台)',
            [
              el('div', {
                className: 'banner warn',
                style: 'margin:0;',
                text: '请选择 1 台主设备。被合并设备的历史 hostId / deviceId 别名与 CLI 槽位将被主设备吸收，未来旧 ID 重连会自动解析到主设备。',
              }),
              el('div', { className: 'field-label', text: '选择主设备（保留目标）' }),
              radioList,
              summaryEl,
            ],
            [
              el('button', { type: 'button', className: 'btn btn-secondary', text: '取消', onClick: closeModal }),
              confirmBtn,
            ]
          );
        }

        function openQuotaModal(userRecord) {
          const input = el('input', {
            className: 'input',
            type: 'number',
            value: userRecord.maxDevices == null ? '' : String(userRecord.maxDevices),
            placeholder: '留空表示使用默认/不限',
          });
          input.min = '0';
          input.step = '1';

          const saveBtn = el('button', {
            type: 'button',
            className: 'btn',
            text: '保存配额',
            onClick: async function () {
              const raw = input.value.trim();
              const maxDevices = raw === '' ? null : Number.parseInt(raw, 10);
              if (maxDevices !== null && (!Number.isFinite(maxDevices) || maxDevices < 0)) {
                showToast('配额必须是大于等于 0 的整数，或留空', 'error');
                return;
              }
              saveBtn.disabled = true;
              try {
                await apiFetch('/api/admin/users/' + encodeURIComponent(userRecord.userId) + '/quota', {
                  method: 'PATCH',
                  body: JSON.stringify({ maxDevices: maxDevices }),
                });
                closeModal();
                showToast('用户配额已更新', 'ok');
                await Promise.all([loadAdminUsers(), loadDevices()]);
              } catch (err) {
                saveBtn.disabled = false;
                showToast('更新配额失败: ' + err.message, 'error');
              }
            },
          });

          openModal(
            '调整配额 · ' + (userRecord.username || userRecord.userId),
            [
              el('div', { className: 'muted', text: '当前已绑定 ' + (userRecord.deviceCount || 0) + ' 台设备。输入整数设置上限，留空恢复默认（管理员不限）。' }),
              el('div', null, [el('label', { className: 'field-label', text: '最大设备数 (maxDevices)' }), input]),
            ],
            [
              el('button', { type: 'button', className: 'btn btn-secondary', text: '取消', onClick: closeModal }),
              saveBtn,
            ]
          );
        }

        function openKickUserModal(userRecord) {
          const kickBtn = el('button', {
            type: 'button',
            className: 'btn btn-danger-solid',
            text: '确认踢下线',
            onClick: async function () {
              kickBtn.disabled = true;
              try {
                await apiFetch('/api/admin/users/' + encodeURIComponent(userRecord.userId) + '/kick', {
                  method: 'POST',
                });
                closeModal();
                showToast('已强制踢下线用户 ' + (userRecord.username || userRecord.userId), 'ok');
                await Promise.all([loadAdminUsers(), loadAdminDevices()]);
              } catch (err) {
                kickBtn.disabled = false;
                showToast('操作失败: ' + err.message, 'error');
              }
            },
          });

          openModal(
            '强制踢下线确认',
            [
              el('div', { text: '确定要强制断开用户「' + (userRecord.username || userRecord.userId) + '」的所有活跃连接并撤销其会话吗？' }),
            ],
            [
              el('button', { type: 'button', className: 'btn btn-secondary', text: '取消', onClick: closeModal }),
              kickBtn,
            ]
          );
        }

        async function enterAuthenticatedApp() {
          renderAppChrome();
          setBanner('', '');
          connectDevicesSocket();
          try {
            await loadDevices();
            if (isAdmin()) {
              await Promise.all([loadAdminUsers(), loadAdminDevices(), loadAuditLogs()]);
            }
          } catch (err) {
            showToast('加载数据失败: ' + (err && err.message ? err.message : String(err)), 'error');
          }
        }

        function bindEvents() {
          els.oidcLoginBtn.addEventListener('click', startOidcLogin);
          els.passwordLoginForm.addEventListener('submit', handlePasswordLogin);
          els.logoutBtn.addEventListener('click', function () {
            clearAuth('');
            showToast('已退出登录', 'ok');
          });
          els.refreshAllBtn.addEventListener('click', async function () {
            try {
              await loadDevices();
              if (isAdmin()) {
                await Promise.all([loadAdminUsers(), loadAdminDevices(), loadAuditLogs()]);
              }
              if (!state.socket || state.socket.readyState >= 2) connectDevicesSocket();
              showToast('已刷新', 'ok');
            } catch (err) {
              showToast('刷新失败: ' + err.message, 'error');
            }
          });

          els.tabDevicesBtn.addEventListener('click', function () {
            state.activeTab = 'devices';
            renderTabs();
          });
          els.tabAdminBtn.addEventListener('click', async function () {
            if (!isAdmin()) return;
            state.activeTab = 'admin';
            renderTabs();
            try {
              await Promise.all([loadAdminUsers(), loadAdminDevices(), loadAuditLogs()]);
            } catch (err) {
              showToast('加载运营数据失败: ' + err.message, 'error');
            }
          });

          els.adminSubUsersBtn.addEventListener('click', function () {
            state.activeAdminSubTab = 'users';
            renderTabs();
          });
          els.adminSubDevicesBtn.addEventListener('click', function () {
            state.activeAdminSubTab = 'devices';
            renderTabs();
          });
          els.adminSubAuditBtn.addEventListener('click', function () {
            state.activeAdminSubTab = 'audit';
            renderTabs();
          });

          els.deviceSearchInput.addEventListener('input', renderDevices);
          els.deviceOnlineOnly.addEventListener('change', renderDevices);
          els.deviceRefreshBtn.addEventListener('click', function () {
            loadDevices().catch(function (err) { showToast(err.message, 'error'); });
          });
          els.selectAllDevices.addEventListener('change', function (ev) {
            const list = filteredUserDevices();
            if (ev.target.checked) {
              for (const d of list) state.selectedDeviceIds.add(d.deviceId);
            } else {
              for (const d of list) state.selectedDeviceIds.delete(d.deviceId);
            }
            renderDevices();
          });
          els.clearSelectionBtn.addEventListener('click', function () {
            state.selectedDeviceIds.clear();
            renderDevices();
          });
          els.openMergeBtn.addEventListener('click', function () {
            const selected = state.devices.filter(function (d) { return state.selectedDeviceIds.has(d.deviceId); });
            openMergeModal(selected, null);
          });

          els.adminUserSearchInput.addEventListener('input', renderAdminUsers);
          els.adminUsersRefreshBtn.addEventListener('click', function () {
            loadAdminUsers().catch(function (err) { showToast(err.message, 'error'); });
          });
          els.adminDeviceUserFilter.addEventListener('change', function () {
            loadAdminDevices().catch(function (err) { showToast(err.message, 'error'); });
          });
          els.adminDeviceSearchInput.addEventListener('input', renderAdminDevices);
          els.adminDevicesRefreshBtn.addEventListener('click', function () {
            loadAdminDevices().catch(function (err) { showToast(err.message, 'error'); });
          });
          els.adminClearSelectionBtn.addEventListener('click', function () {
            state.adminSelectedKeys.clear();
            renderAdminDevices();
          });
          els.adminOpenMergeBtn.addEventListener('click', function () {
            const selected = state.adminDevices.filter(function (d) {
              return state.adminSelectedKeys.has(adminDeviceKey(d));
            });
            const ownerIds = new Set(selected.map(function (d) { return d.userId || ''; }));
            const ownerId = ownerIds.size === 1 ? Array.from(ownerIds)[0] : '__mixed__';
            openMergeModal(selected, ownerId);
          });
          els.adminAuditSearchInput.addEventListener('input', renderAuditLogs);
          els.adminAuditRefreshBtn.addEventListener('click', function () {
            loadAuditLogs().catch(function (err) { showToast(err.message, 'error'); });
          });

          els.modalRoot.addEventListener('click', function (ev) {
            if (ev.target === els.modalRoot) closeModal();
          });
          document.addEventListener('keydown', function (ev) {
            if (ev.key === 'Escape' && !els.modalRoot.classList.contains('hidden')) {
              closeModal();
            }
          });
        }

        async function boot() {
          bindEvents();
          const exchanged = await handleOidcCallbackIfPresent();
          if (!exchanged) loadStoredAuth();
          if (state.accessToken) {
            await enterAuthenticatedApp();
          } else {
            renderAuthView();
          }
        }

        boot();
      })();
    </script>
  </body>
</html>`;
}
