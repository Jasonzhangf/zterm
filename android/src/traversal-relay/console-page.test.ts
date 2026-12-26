import { describe, expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import { buildAuthPage, buildCasdoorRedirectPage } from './auth-page';
import { buildConsolePage } from './console-page';

function extractInlineScript(html: string): string {
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  expect(match, 'expected inline <script> block').not.toBeNull();
  return match![1];
}

describe('buildConsolePage', () => {
  const baseOptions = {
    basePath: '/relay',
    casdoorEndpoint: 'https://auth.codewhisper.cc',
    casdoorClientId: 'zterm-relay-client',
    casdoorOrg: 'zterm',
    routePath: (path: string) => `/relay${path}`,
  };

  it('produces a valid self-contained dark-mode SPA with zero external CDN dependencies', () => {
    const html = buildConsolePage(baseOptions);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('ZTerm Relay 控制台');
    expect(html).toContain('#0b1220');
    expect(html).toContain('#111a2d');
    expect(html).toContain('#4b81c7');
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+href=["']https?:\/\//i);

    const script = extractInlineScript(html);
    expect(() => new Function(script)).not.toThrow();
    expect(script).not.toMatch(/\.innerHTML\s*=/);
    expect(script).not.toMatch(/__policy(?:Once|Cond|Else)\w*/);
    expect(script).not.toMatch(/\?\s*\(\(\)\s*=>/);
  });

  it('escapes hostile XSS payloads in options and rejects javascript: URLs', () => {
    const html = buildConsolePage({
      basePath: '/relay"><img src=x onerror=alert(1)>',
      casdoorEndpoint: 'javascript:alert(1)',
      casdoorClientId: '</script><script>alert(1)</script>',
      casdoorOrg: 'zterm"><svg onload=alert(1)>',
      routePath: (path) => `/relay${path}`,
      redirectUri: 'javascript:evil()',
    });

    expect(html).not.toContain('<img src=x onerror=alert(1)>');
    expect(html).not.toContain('<svg onload=alert(1)>');
    expect(html).not.toContain('</script><script>alert(1)</script>');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e');

    const script = extractInlineScript(html);
    expect(() => new Function(script)).not.toThrow();
  });

  it('includes OIDC PKCE S256 login, token exchange, refresh, password fallback, and signup', () => {
    const html = buildConsolePage(baseOptions);
    const script = extractInlineScript(html);

    expect(script).toContain('crypto.subtle.digest');
    expect(script).toContain('SHA-256');
    expect(script).toContain('code_challenge');
    expect(script).toContain('code_challenge_method');
    expect(script).toContain('S256');
    expect(script).toContain('/login/oauth/authorize');
    expect(script).toContain('/api/auth/oidc/exchange');
    expect(script).toContain('/api/auth/refresh');
    expect(script).toContain('/api/auth/login');
    expect(script).toContain('history.replaceState');
    expect(html).toContain('https://auth.codewhisper.cc/signup/zterm');
    expect(html).toContain('账号密码登录 (兼容)');
  });

  it('wires device quota, live WS stream, edit, delete (4010 warning), and merge flows', () => {
    const html = buildConsolePage(baseOptions);
    const script = extractInlineScript(html);

    expect(script).toContain('DEVICE_QUOTA_EXCEEDED');
    expect(script).toContain('/ws/devices');
    expect(script).toContain('/api/devices');
    expect(script).toContain('/api/devices/merge');
    expect(script).toContain('PATCH');
    expect(script).toContain('DELETE');
    expect(script).toContain('4010');
    expect(html).toContain('合并选中设备');
    expect(script).toContain('deviceName');
    expect(script).toContain('alias');
    expect(script).toContain('note');
    expect(script).toContain('hostId');
  });

  it('gates admin operations tab to role === admin and includes Casdoor admin link + ops APIs', () => {
    const html = buildConsolePage(baseOptions);
    const script = extractInlineScript(html);

    expect(script).toContain("state.user.role === 'admin'");
    expect(script).toContain('/api/admin/users');
    expect(script).toContain('/quota');
    expect(script).toContain('/kick');
    expect(script).toContain('/api/admin/devices');
    expect(script).toContain('/api/admin/audit-logs');
    expect(html).toContain('href="https://auth.codewhisper.cc"');
    expect(html).toContain('打开 Casdoor 管理后台');
    expect(html).toContain('管理运营');
  });

  it('encodes special characters in Casdoor signup URL', () => {
    const html = buildConsolePage({
      ...baseOptions,
      casdoorEndpoint: 'https://auth.codewhisper.cc/',
      casdoorOrg: 'zterm team',
    });
    expect(html).toContain('href="https://auth.codewhisper.cc/signup/zterm%20team"');
  });
});

describe('auth-page helpers', () => {
  it('preserves backward-compatible buildAuthPage for login and register', () => {
    const loginHtml = buildAuthPage('login', (p) => `/relay${p}`, '/relay');
    const registerHtml = buildAuthPage('register', (p) => `/relay${p}`, '/relay');
    expect(loginHtml).toContain('ZTerm Relay Login');
    expect(registerHtml).toContain('ZTerm Relay Register');
    expect(loginHtml).toContain('/api/auth/login');
    expect(registerHtml).toContain('/api/auth/register');
    expect(() => new Function(extractInlineScript(loginHtml))).not.toThrow();
    expect(() => new Function(extractInlineScript(registerHtml))).not.toThrow();
  });

  it('builds a safe, escaped Casdoor redirect page and executes location.replace', () => {
    const target = 'https://auth.codewhisper.cc/login/oauth/authorize?client_id=abc&state=123';
    const html = buildCasdoorRedirectPage(target, '跳转中 <script>alert(1)</script>');
    expect(html).toContain('http-equiv="refresh"');
    expect(html).toContain('href="https://auth.codewhisper.cc/login/oauth/authorize?client_id=abc&amp;state=123"');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const script = extractInlineScript(html);
    expect(() => new Function(script)).not.toThrow();
    let replacedUrl = '';
    runInNewContext(script, {
      window: {
        location: {
          replace(url: string) {
            replacedUrl = url;
          },
        },
      },
    });
    expect(replacedUrl).toBe(target);
  });

  it('sanitizes javascript: URLs in buildCasdoorRedirectPage to /', () => {
    const html = buildCasdoorRedirectPage('javascript:alert(1)');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('content="0;url=/"');
    expect(html).toContain('href="/"');
  });

  it('reads entries from /api/admin/audit-logs response payload', () => {
    const html = buildConsolePage({
      basePath: '/relay',
      casdoorEndpoint: 'https://auth.codewhisper.cc',
      casdoorClientId: 'zterm-relay',
      casdoorOrg: 'zterm',
      routePath: (p) => `/relay${p}`,
    });
    expect(html).toContain('Array.isArray(data.entries)');
  });
});
