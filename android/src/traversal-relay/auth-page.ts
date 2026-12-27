function escapeHtmlText(value: string): string {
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

function sanitizeRedirectUrl(rawUrl: string): string {
  const trimmed = String(rawUrl ?? '').trim();
  const isHttp = /^https?:\/\//i.test(trimmed);
  const isRelative = trimmed.startsWith('/') && !trimmed.startsWith('//');
  return isHttp || isRelative ? trimmed : '/';
}

export function buildCasdoorRedirectPage(targetUrl: string, fallbackMessage?: string): string {
  const safeTarget = sanitizeRedirectUrl(targetUrl);
  const escapedTarget = escapeHtmlText(safeTarget);
  const message = fallbackMessage?.trim()
    ? fallbackMessage.trim()
    : '正在跳转到统一账号登录中心…';
  const escapedMessage = escapeHtmlText(message);
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="refresh" content="0;url=${escapedTarget}" />
    <title>ZTerm Relay 登录跳转</title>
    <style>
      :root { color-scheme: dark; }
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #0b1220;
        color: #e5eefb;
        font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        padding: 24px;
        box-sizing: border-box;
      }
      .card {
        max-width: 440px;
        width: 100%;
        background: #111a2d;
        border: 1px solid #1e2d4a;
        border-radius: 16px;
        padding: 28px 24px;
        text-align: center;
        box-shadow: 0 18px 44px rgba(0, 0, 0, 0.35);
      }
      h1 { margin: 0 0 10px; font-size: 20px; font-weight: 700; }
      p { margin: 0 0 20px; font-size: 14px; color: #9fb2d1; line-height: 1.6; }
      a.btn {
        display: inline-block;
        padding: 11px 20px;
        border-radius: 10px;
        background: #4b81c7;
        color: #ffffff;
        text-decoration: none;
        font-size: 14px;
        font-weight: 600;
      }
      a.btn:hover { background: #5a8fd4; }
    </style>
  </head>
  <body>
    <main class="card">
      <h1>ZTerm Relay</h1>
      <p>${escapedMessage}</p>
      <a class="btn" href="${escapedTarget}" rel="noopener noreferrer">如果未自动跳转，请点击这里</a>
    </main>
    <script>
      window.location.replace(${safeInlineJson(safeTarget)});
    </script>
  </body>
</html>`;
}

export function buildAuthPage(mode: 'login' | 'register', routePath: (path: string) => string, basePath: string) {
  const pageTitle = mode === 'login' ? 'ZTerm Relay Login' : 'ZTerm Relay Register';
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${pageTitle}</title>
    <style>
      :root { color-scheme: dark; }
      body { margin:0; font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background:#0b1220; color:#e5eefb; }
      .wrap { max-width: 980px; margin: 0 auto; padding: 32px 18px 56px; }
      .hero { display:flex; justify-content:space-between; gap:16px; flex-wrap:wrap; align-items:flex-start; margin-bottom: 24px; }
      .hero h1 { margin:0; font-size:28px; }
      .hero p { margin:8px 0 0; color:#93a4bf; line-height:1.6; }
      .tabs { display:flex; gap:8px; margin-top: 10px; }
      .tab { padding:10px 14px; border-radius: 10px; background:#162033; color:#dce8fb; text-decoration:none; }
      .tab.active { background:#2c486d; }
      .grid { display:grid; grid-template-columns: minmax(300px, 380px) 1fr; gap:18px; }
      .card { background:#111a2d; border:1px solid #1d2a45; border-radius:16px; padding:18px; box-shadow:0 16px 40px rgba(0,0,0,.25); }
      label { display:block; font-size:13px; color:#9fb2d1; margin-bottom:8px; }
      input { width:100%; box-sizing:border-box; padding:12px 14px; border-radius:12px; border:1px solid #2a3a5c; background:#0b1322; color:#f3f7ff; margin-bottom:12px; }
      button { width:100%; padding:12px 14px; border:none; border-radius:12px; background:#4b81c7; color:white; font-weight:700; cursor:pointer; }
      button.secondary { background:#26354f; }
      .stack { display:flex; flex-direction:column; gap:12px; }
      .hint { font-size:12px; color:#8da0bd; line-height:1.6; }
      .status { padding:10px 12px; border-radius:12px; background:#0b1322; color:#b9c7de; white-space:pre-wrap; word-break:break-word; min-height:44px; }
      .device-list { display:flex; flex-direction:column; gap:10px; margin-top:12px; }
      .device { background:#0b1322; border:1px solid #223152; border-radius:12px; padding:12px; }
      .device h3 { margin:0 0 8px; font-size:15px; }
      .meta { display:grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap:6px 12px; font-size:12px; color:#9fb2d1; }
      code { color:#cfe0ff; }
      @media (max-width: 860px) { .grid { grid-template-columns: 1fr; } }
    </style>
  </head>
  <body>
    <div class="wrap">
      <div class="hero">
        <div>
          <h1>${pageTitle}</h1>
          <p>这是 zterm traversal/turn 控制面。主登录通常由客户端完成；此页面用于注册、登录与实时查看当前用户名下设备绑定状态。</p>
        </div>
        <div class="tabs">
          <a class="tab ${mode === 'login' ? 'active' : ''}" href="${routePath('/login')}">登录</a>
          <a class="tab ${mode === 'register' ? 'active' : ''}" href="${routePath('/register')}">注册</a>
        </div>
      </div>

      <div class="grid">
        <div class="card">
          <div class="stack">
            <div>
              <label>用户名</label>
              <input id="username" autocomplete="username" />
            </div>
            <div>
              <label>密码</label>
              <input id="password" type="password" autocomplete="current-password" />
            </div>
            <div>
              <label>设备 ID（用于实时 presence，可留空只查看）</label>
              <input id="deviceId" placeholder="例如 tablet-jason / macbook-jason" />
            </div>
            <div>
              <label>设备名称</label>
              <input id="deviceName" placeholder="例如 Jason iPad" />
            </div>
            <div>
              <label>平台</label>
              <input id="platform" placeholder="android / ios / mac / windows" />
            </div>
            <div>
              <label>App Version</label>
              <input id="appVersion" placeholder="0.1.1" />
            </div>
            ${mode === 'register' ? '<button id="submit">注册并登录</button>' : '<button id="submit">登录</button>'}
            <button class="secondary" id="connectDevices">连接设备列表流</button>
            <div class="hint">API base: <code>${basePath || '/'}</code><br/>登录后会通过 <code>/ws/devices</code> 实时推送同用户名下设备列表。</div>
            <div id="status" class="status">尚未登录</div>
          </div>
        </div>

        <div class="card">
          <h2 style="margin-top:0; font-size:18px;">设备列表</h2>
          <div class="hint">client 登录后会实时上报 device presence；daemon 连接时会绑定 deviceId + hostId。</div>
          <div id="userInfo" class="status" style="margin-top:12px;">未连接</div>
          <div id="devices" class="device-list"></div>
        </div>
      </div>
    </div>

    <script>
      const mode = ${JSON.stringify(mode)};
      const basePath = ${JSON.stringify(basePath)};
      const tokenKey = 'ztermRelayAccessToken';
      const userKey = 'ztermRelayUser';
      const els = {
        username: document.getElementById('username'),
        password: document.getElementById('password'),
        deviceId: document.getElementById('deviceId'),
        deviceName: document.getElementById('deviceName'),
        platform: document.getElementById('platform'),
        appVersion: document.getElementById('appVersion'),
        submit: document.getElementById('submit'),
        connectDevices: document.getElementById('connectDevices'),
        status: document.getElementById('status'),
        userInfo: document.getElementById('userInfo'),
        devices: document.getElementById('devices'),
      };
      let accessToken = localStorage.getItem(tokenKey) || '';
      let deviceSocket = null;
      const cachedUserRaw = localStorage.getItem(userKey);
      ${'if'} (cachedUserRaw) {
        try {
          const cachedUser = JSON.parse(cachedUserRaw);
          els.userInfo.textContent = JSON.stringify(cachedUser, null, 2);
          ${'if'} (cachedUser.username) {
            els.username.value = cachedUser.username;
          }
        } catch {}
      }

      function endpoint(path) {
        return (basePath || '') + path;
      }

      function setStatus(text) {
        els.status.textContent = text;
      }

      function saveAuth(payload) {
        accessToken = payload.accessToken || '';
        localStorage.setItem(tokenKey, accessToken);
        localStorage.setItem(userKey, JSON.stringify(payload.user || null));
        els.userInfo.textContent = JSON.stringify(payload.user || null, null, 2);
      }

      function renderDevices(devices) {
        els.devices.innerHTML = '';
        ${'if'} (!devices || devices.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'device';
          empty.textContent = '当前没有设备';
          els.devices.appendChild(empty);
          return;
        }
        for (const device of devices) {
          const item = document.createElement('div');
          item.className = 'device';
          const title = document.createElement('h3');
          title.textContent = (device.deviceName || '(未命名设备)') + ' · ' + device.deviceId;
          const meta = document.createElement('div');
          meta.className = 'meta';
          const rows = [
            ['platform', device.platform || '-'],
            ['appVersion', device.appVersion || '-'],
            ['online', String(Boolean(device.online))],
            ['client', device.client?.connected ? 'connected' : 'offline'],
            ['daemon', device.daemon?.connected ? ('connected (' + (device.daemon?.hostId || '-') + ')') : 'offline'],
            ['daemonVersion', device.daemon?.version || '-'],
            ['updatedAt', device.updatedAt || '-'],
            ['lastSeenAt', device.lastSeenAt || '-'],
          ];
          for (const [key, value] of rows) {
            const row = document.createElement('div');
            row.innerHTML = '<strong>' + key + '</strong>: ' + value;
            meta.appendChild(row);
          }
          item.appendChild(title);
          item.appendChild(meta);
          els.devices.appendChild(item);
        }
      }

      async function authRequest(path, payload) {
        const response = await fetch(endpoint(path), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await response.json();
        ${'if'} (!response.ok || !data.ok) {
          throw new Error(data.message || ('HTTP ' + response.status));
        }
        return data;
      }

      async function fetchDevices() {
        ${'if'} (!accessToken) {
          throw new Error('请先登录');
        }
        const response = await fetch(endpoint('/api/devices'), {
          headers: { authorization: 'Bearer ' + accessToken },
        });
        const data = await response.json();
        ${'if'} (!response.ok || !data.ok) {
          throw new Error(data.message || ('HTTP ' + response.status));
        }
        renderDevices(data.devices || []);
      }

      function connectDevicesSocket() {
        ${'if'} (!accessToken) {
          setStatus('请先登录');
          return;
        }
        ${'if'} (deviceSocket && deviceSocket.readyState < 2) {
          setStatus('设备流已连接');
          return;
        }
        const url = new URL(((location.protocol === 'https:') ? 'wss://' : 'ws://') + location.host + endpoint('/ws/devices'));
        url.searchParams.set('token', accessToken);
        ${'if'} (els.deviceId.value.trim()) url.searchParams.set('deviceId', els.deviceId.value.trim());
        ${'if'} (els.deviceName.value.trim()) url.searchParams.set('deviceName', els.deviceName.value.trim());
        ${'if'} (els.platform.value.trim()) url.searchParams.set('platform', els.platform.value.trim());
        ${'if'} (els.appVersion.value.trim()) url.searchParams.set('appVersion', els.appVersion.value.trim());
        deviceSocket = new WebSocket(url);
        deviceSocket.onopen = () => {
          setStatus('设备流已连接');
          deviceSocket.send(JSON.stringify({
            type: 'devices-request',
            payload: {
              deviceId: els.deviceId.value.trim(),
              deviceName: els.deviceName.value.trim(),
              platform: els.platform.value.trim(),
              appVersion: els.appVersion.value.trim(),
            },
          }));
        };
        deviceSocket.onmessage = (event) => {
          try {
            const data = JSON.parse(event.data);
            ${'if'} (data.type === 'devices-snapshot' || data.type === 'device-updated') {
              renderDevices(data.payload?.devices || []);
              return;
            }
            ${'if'} (data.type === 'relay-error') {
              setStatus(data.reason || '设备流错误');
            }
          } catch (error) {
            setStatus('设备流消息解析失败: ' + error.message);
          }
        };
        deviceSocket.onerror = () => setStatus('设备流连接失败');
        deviceSocket.onclose = () => setStatus('设备流已关闭');
      }

      els.submit.onclick = async () => {
        try {
          setStatus(mode === 'register' ? '注册中…' : '登录中…');
          ${'if'} (mode === 'register') {
            await authRequest('/api/auth/register', {
              username: els.username.value,
              password: els.password.value,
            });
          }
          const login = await authRequest('/api/auth/login', {
            username: els.username.value,
            password: els.password.value,
          });
          saveAuth(login);
          setStatus('登录成功');
          renderDevices(login.devices || []);
          connectDevicesSocket();
        } catch (error) {
          setStatus(error.message || String(error));
        }
      };

      els.connectDevices.onclick = async () => {
        try {
          await fetchDevices();
          connectDevicesSocket();
        } catch (error) {
          setStatus(error.message || String(error));
        }
      };
    </script>
  </body>
</html>`;
}
