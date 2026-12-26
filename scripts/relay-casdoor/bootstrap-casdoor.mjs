#!/usr/bin/env node
// Idempotently bootstrap ZTerm's Casdoor org, app, webhook, and super-admin user.
// Zero external dependencies (Node 22 built-in fetch). Never logs secrets.

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has('--dry-run');

if (args.has('--help') || args.has('-h')) {
  process.stdout.write(
    [
      'Usage: bootstrap-casdoor.mjs [--dry-run] [--help]',
      '',
      'Required env vars (when not --dry-run):',
      '  CASDOOR_ADMIN_USER',
      '  CASDOOR_ADMIN_PASSWORD',
      '  ZTERM_RELAY_CLIENT_ID',
      '  ZTERM_RELAY_CLIENT_SECRET',
      '  ZTERM_CASDOOR_WEBHOOK_SECRET',
      '  ZTERM_JASON_PASSWORD',
      '',
      'Optional env vars:',
      '  CASDOOR_ENDPOINT            (default: http://127.0.0.1:8000)',
      '  CASDOOR_ADMIN_ORG           (default: built-in)',
      '  CASDOOR_ADMIN_APP           (default: app-built-in)',
      '  ZTERM_CASDOOR_ORG           (default: zterm)',
      '  ZTERM_CASDOOR_APP           (default: zterm-relay)',
      '  ZTERM_CASDOOR_WEBHOOK_URL   (default: http://127.0.0.1:19090/relay/api/internal/casdoor-webhook)',
      '  ZTERM_JASON_EMAIL           (default: 2094423@qq.com)',
      '  ZTERM_JASON_FORCE_PASSWORD  (set to "true" to reset existing jason password)',
      '',
    ].join('\n'),
  );
  process.exit(0);
}

const REQUIRED_ENV = [
  'CASDOOR_ADMIN_USER',
  'CASDOOR_ADMIN_PASSWORD',
  'ZTERM_RELAY_CLIENT_ID',
  'ZTERM_RELAY_CLIENT_SECRET',
  'ZTERM_CASDOOR_WEBHOOK_SECRET',
  'ZTERM_JASON_PASSWORD',
];

function readEnv(name, fallback = '') {
  const value = process.env[name];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : fallback;
}

const missing = REQUIRED_ENV.filter((name) => !readEnv(name));
if (!DRY_RUN && missing.length > 0) {
  process.stderr.write(
    `[bootstrap-casdoor] ERROR: Missing required environment variables: ${missing.join(', ')}\n`,
  );
  process.exit(1);
}

const config = {
  endpoint: readEnv('CASDOOR_ENDPOINT', 'http://127.0.0.1:8000').replace(/\/+$/, ''),
  adminOrg: readEnv('CASDOOR_ADMIN_ORG', 'built-in'),
  adminApp: readEnv('CASDOOR_ADMIN_APP', 'app-built-in'),
  adminUser: readEnv('CASDOOR_ADMIN_USER'),
  adminPassword: readEnv('CASDOOR_ADMIN_PASSWORD'),
  orgName: readEnv('ZTERM_CASDOOR_ORG', 'zterm'),
  appName: readEnv('ZTERM_CASDOOR_APP', 'zterm-relay'),
  clientId: readEnv('ZTERM_RELAY_CLIENT_ID'),
  clientSecret: readEnv('ZTERM_RELAY_CLIENT_SECRET'),
  webhookName: 'zterm-relay-revocation',
  webhookUrl: readEnv(
    'ZTERM_CASDOOR_WEBHOOK_URL',
    'http://127.0.0.1:19090/relay/api/internal/casdoor-webhook',
  ),
  webhookSecret: readEnv('ZTERM_CASDOOR_WEBHOOK_SECRET'),
  jasonUsername: 'jason',
  jasonEmail: readEnv('ZTERM_JASON_EMAIL', '2094423@qq.com'),
  jasonPassword: readEnv('ZTERM_JASON_PASSWORD'),
  forceJasonPassword: readEnv('ZTERM_JASON_FORCE_PASSWORD') === 'true',
  newAdminPassword: readEnv('CASDOOR_NEW_ADMIN_PASSWORD'),
};

const REDIRECT_URIS = [
  'https://relay.codewhisper.cc/relay/console',
  'https://relay.codewhisper.cc:18443/relay/console',
  'https://claw.codewhisper.cc:18443/relay/console',
  'http://127.0.0.1:19090/relay/console',
];

const GRANT_TYPES = ['authorization_code', 'password', 'refresh_token'];

const WEBHOOK_EVENTS = ['update-user', 'delete-user', 'logout'];

const SIGNUP_ITEMS = [
  { name: 'Username', visible: true, required: true, prompted: false, rule: 'None' },
  { name: 'Password', visible: true, required: true, prompted: false, rule: 'None' },
  { name: 'Email', visible: true, required: true, prompted: false, rule: 'None' },
  { name: 'Invitation code', visible: true, required: true, prompted: false, rule: 'None' },
];

function buildOrgPayload(existing) {
  const base = existing || {};
  return {
    ...base,
    owner: 'admin',
    name: config.orgName,
    createdTime: base.createdTime || new Date().toISOString(),
    displayName: 'ZTerm',
    defaultAvatar: base.defaultAvatar || '',
    language: 'zh',
    passwordType: base.passwordType || 'bcrypt',
    enableSoftDeletion: true,
    isDefaultAvatar: true,
  };
}

function buildAppPayload(existing) {
  const base = existing || {};
  return {
    ...base,
    owner: 'admin',
    name: config.appName,
    createdTime: base.createdTime || new Date().toISOString(),
    displayName: 'ZTerm Relay',
    organization: config.orgName,
    cert: base.cert || 'cert-built-in',
    enablePassword: true,
    enableSignUp: true,
    enableSigninSession: true,
    enableAutoSignin: false,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    redirectUris: REDIRECT_URIS,
    grantTypes: GRANT_TYPES,
    tokenFormat: 'JWT',
    expireInHours: 168,
    refreshExpireInHours: 720,
    signupItems: SIGNUP_ITEMS,
  };
}

function buildWebhookPayload(existing) {
  const base = existing || {};
  return {
    ...base,
    owner: config.orgName,
    name: config.webhookName,
    createdTime: base.createdTime || new Date().toISOString(),
    organization: config.orgName,
    url: config.webhookUrl,
    method: 'POST',
    contentType: 'application/json',
    isEnabled: true,
    isUserExtended: true,
    singleOrgOnly: true,
    events: WEBHOOK_EVENTS,
    headers: [{ name: 'X-ZTerm-Webhook-Secret', value: config.webhookSecret }],
  };
}

function buildJasonUserPayload(existing) {
  const isNew = !existing;
  const base = existing || {};
  const payload = {
    ...base,
    owner: config.orgName,
    name: config.jasonUsername,
    createdTime: base.createdTime || new Date().toISOString(),
    updatedTime: new Date().toISOString(),
    type: base.type || 'normal-user',
    displayName: 'Jason',
    email: config.jasonEmail,
    emailVerified: true,
    isAdmin: true,
    isForbidden: false,
    isDeleted: false,
    signupApplication: config.appName,
    language: base.language || 'zh',
  };
  if (isNew || config.forceJasonPassword) {
    payload.password = config.jasonPassword;
  }
  return {
    payload,
    passwordAction: isNew ? 'set-on-create' : config.forceJasonPassword ? 'updated' : 'preserved',
  };
}

function redactedSummary(actions) {
  return {
    ok: true,
    dryRun: DRY_RUN,
    endpoint: config.endpoint,
    organization: {
      name: config.orgName,
      displayName: 'ZTerm',
      language: 'zh',
      action: actions.organization,
    },
    application: {
      name: config.appName,
      organization: config.orgName,
      clientIdSet: Boolean(config.clientId),
      clientSecretSet: Boolean(config.clientSecret),
      enablePassword: true,
      enableSignUp: true,
      grantTypes: GRANT_TYPES,
      redirectUris: REDIRECT_URIS,
      requiredSignupItems: SIGNUP_ITEMS.map((item) => item.name),
      action: actions.application,
    },
    webhook: {
      name: config.webhookName,
      organization: config.orgName,
      url: config.webhookUrl,
      events: WEBHOOK_EVENTS,
      secretHeaderConfigured: Boolean(config.webhookSecret),
      action: actions.webhook,
    },
    adminUser: {
      owner: config.orgName,
      name: config.jasonUsername,
      displayName: 'Jason',
      email: config.jasonEmail,
      emailVerified: true,
      isAdmin: true,
      passwordAction: actions.passwordAction,
      action: actions.adminUser,
    },
    builtInAdminPasswordRotated: actions.builtInAdminPasswordRotated,
  };
}

function extractCookies(response) {
  const raw =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [];
  return raw
    .map((entry) => entry.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

async function requestJson(path, { method = 'GET', body, cookie = '' } = {}) {
  const headers = { Accept: 'application/json' };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${config.endpoint}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`Casdoor ${method} ${path} returned non-JSON HTTP ${response.status}`);
  }
  return { response, json };
}

function assertCasdoorOk(label, { response, json }) {
  if (!response.ok || !json || json.status !== 'ok') {
    const msg = json && typeof json.msg === 'string' ? json.msg : `HTTP ${response.status}`;
    throw new Error(`${label} failed: ${msg}`);
  }
  return json;
}

async function getResource(path, cookie) {
  const result = await requestJson(path, { method: 'GET', cookie });
  if (!result.response.ok || !result.json || result.json.status !== 'ok') {
    return null;
  }
  return result.json.data || null;
}

async function upsertResource({ label, existing, addPath, updatePath, payload, cookie }) {
  if (!existing) {
    assertCasdoorOk(`add ${label}`, await requestJson(addPath, { method: 'POST', body: payload, cookie }));
    return 'created';
  }
  assertCasdoorOk(
    `update ${label}`,
    await requestJson(updatePath, { method: 'POST', body: payload, cookie }),
  );
  return 'updated';
}

async function main() {
  if (DRY_RUN) {
    process.stdout.write(
      `${JSON.stringify(
        redactedSummary({
          organization: 'dry-run',
          application: 'dry-run',
          webhook: 'dry-run',
          adminUser: 'dry-run',
          passwordAction: config.forceJasonPassword ? 'would-update' : 'set-on-create-or-preserve',
          builtInAdminPasswordRotated: Boolean(config.newAdminPassword),
        }),
        null,
        2,
      )}\n`,
    );
    return;
  }

  const loginRes = await requestJson('/api/login', {
    method: 'POST',
    body: {
      organization: config.adminOrg,
      application: config.adminApp,
      username: config.adminUser,
      password: config.adminPassword,
      type: 'login',
    },
  });
  assertCasdoorOk('admin login', loginRes);
  const cookie = extractCookies(loginRes.response);
  if (!cookie) {
    throw new Error('Casdoor admin login succeeded without returning a session cookie');
  }

  const orgId = encodeURIComponent(`admin/${config.orgName}`);
  const existingOrg = await getResource(`/api/get-organization?id=${orgId}`, cookie);
  const orgAction = await upsertResource({
    label: `organization ${config.orgName}`,
    existing: existingOrg,
    addPath: '/api/add-organization',
    updatePath: `/api/update-organization?id=${orgId}`,
    payload: buildOrgPayload(existingOrg),
    cookie,
  });

  const appId = encodeURIComponent(`admin/${config.appName}`);
  const existingApp = await getResource(`/api/get-application?id=${appId}`, cookie);
  const appAction = await upsertResource({
    label: `application ${config.appName}`,
    existing: existingApp,
    addPath: '/api/add-application',
    updatePath: `/api/update-application?id=${appId}`,
    payload: buildAppPayload(existingApp),
    cookie,
  });

  const webhookId = encodeURIComponent(`${config.orgName}/${config.webhookName}`);
  const existingWebhook = await getResource(`/api/get-webhook?id=${webhookId}`, cookie);
  const webhookAction = await upsertResource({
    label: `webhook ${config.webhookName}`,
    existing: existingWebhook,
    addPath: '/api/add-webhook',
    updatePath: `/api/update-webhook?id=${webhookId}`,
    payload: buildWebhookPayload(existingWebhook),
    cookie,
  });

  const userId = encodeURIComponent(`${config.orgName}/${config.jasonUsername}`);
  const existingUser = await getResource(`/api/get-user?id=${userId}`, cookie);
  const { payload: jasonPayload, passwordAction } = buildJasonUserPayload(existingUser);
  const adminUserAction = await upsertResource({
    label: `user ${config.orgName}/${config.jasonUsername}`,
    existing: existingUser,
    addPath: '/api/add-user',
    updatePath: `/api/update-user?id=${userId}`,
    payload: jasonPayload,
    cookie,
  });

  let builtInAdminPasswordRotated = false;
  if (config.newAdminPassword && config.newAdminPassword !== config.adminPassword) {
    const form = new URLSearchParams({
      userOwner: config.adminOrg,
      userName: config.adminUser,
      oldPassword: config.adminPassword,
      newPassword: config.newAdminPassword,
    });
    const resp = await fetch(`${config.endpoint}/api/set-password`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });
    const text = await resp.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      throw new Error(`Casdoor /api/set-password returned non-JSON HTTP ${resp.status}`);
    }
    assertCasdoorOk('rotate built-in admin password', { response: resp, json });
    builtInAdminPasswordRotated = true;
  }

  process.stdout.write(
    `${JSON.stringify(
      redactedSummary({
        organization: orgAction,
        application: appAction,
        webhook: webhookAction,
        adminUser: adminUserAction,
        passwordAction,
        builtInAdminPasswordRotated,
      }),
      null,
      2,
    )}\n`,
  );
}

main().catch((err) => {
  process.stderr.write(`[bootstrap-casdoor] ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
