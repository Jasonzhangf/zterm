import { JSDOM } from 'jsdom';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { buildDisplayVersion, computeNormalVersionCode } from '../../android/scripts/app-version.mjs';
import androidConfig from '../../android/vite.config';
import { verifyWeb, webDirectory } from './verify-web.mjs';

const { app } = JSON.parse(readFileSync(new URL('../AppScope/app.json5', import.meta.url), 'utf8'));
const { version: baseVersion } = JSON.parse(readFileSync(new URL('../../android/package.json', import.meta.url), 'utf8'));
const { buildNumber } = JSON.parse(readFileSync(new URL('../../android/.build-meta.json', import.meta.url), 'utf8'));
const expectedVersionName = buildDisplayVersion(baseVersion, buildNumber);
const expectedVersionCode = computeNormalVersionCode(buildNumber);
if (typeof app.bundleName !== 'string' || !app.bundleName || app.versionName !== expectedVersionName || app.versionCode !== expectedVersionCode) {
  throw new Error(`Harmony AppScope version is stale; run harmony/scripts/build-hap.sh (expected ${expectedVersionName}/${expectedVersionCode}).`);
}

// Resolve only these platform boundaries; Android's own build keeps its owners.
const platformModules = new Map([
  ['hooks/useAppUpdate', 'harmony-update.ts'],
  ['components/settings/AppUpdateSection', 'harmony-update-section.tsx'],
  ['components/settings/AndroidHostSettingsSection', 'harmony-host-unavailable.tsx'],
  ['lib/android-permission-checklist', 'harmony-permissions.ts'],
].map(([source, replacement]) => [
  fileURLToPath(new URL(`../../android/src/${source}`, import.meta.url)),
  fileURLToPath(new URL(replacement, import.meta.url)),
]));

// Public entry: pnpm --dir android exec vite build --config ../harmony/scripts/vite.config.ts
// Keep the production entry, aliases, React plugin and workspace WASM owner.
export default {
  ...androidConfig,
  base: './',
  define: {
    ...androidConfig.define,
    __APP_VERSION__: JSON.stringify(app.versionName),
    __APP_BASE_VERSION__: JSON.stringify(app.versionName),
    __APP_BUILD_NUMBER__: JSON.stringify(String(buildNumber)),
    __APP_VERSION_CODE__: JSON.stringify(String(app.versionCode)),
    __APP_PACKAGE_NAME__: JSON.stringify(app.bundleName),
  },
  build: { ...androidConfig.build, outDir: webDirectory },
  plugins: [
    {
      name: 'harmony-platform-boundaries',
      enforce: 'pre' as const,
      resolveId(source: string, importer?: string) {
        if (!importer || !source.startsWith('.')) return;
        return platformModules.get(resolve(dirname(importer), source).replace(/\.(tsx?|jsx?)$/, ''));
      },
    },
    ...androidConfig.plugins,
    {
      name: 'harmony-local-web-assets',
      apply: 'build' as const,
      transformIndexHtml: {
        order: 'pre' as const,
        handler(html: string) {
          const dom = new JSDOM(html);
          try {
            const icon = dom.window.document.querySelector('link[rel="icon"]');
            if (icon?.getAttribute('href') !== '/vite.svg') {
              throw new Error('Harmony favicon mapping requires the current /vite.svg template; review the upstream HTML change.');
            }
            // The upstream template references a missing Vite favicon. Use the
            // existing brand asset; Vite owns the final relative URL rewrite.
            icon.setAttribute('href', '/assets/logo.png');
            icon.setAttribute('type', 'image/png');
            return dom.serialize();
          } finally {
            dom.window.close();
          }
        },
      },
      async writeBundle() {
        writeFileSync(
          join(webDirectory, 'web-meta.json'),
          `${JSON.stringify({
            versionName: app.versionName,
            versionCode: app.versionCode,
            buildNumber,
          })}\n`,
        );
        console.log('Harmony Web assets verified:', await verifyWeb());
      },
    },
  ],
};
