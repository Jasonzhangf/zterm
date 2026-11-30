import { existsSync, readFileSync } from 'fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';
import { buildDisplayVersion, computeNormalVersionCode } from './scripts/app-version.mjs';

const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf-8')) as { version: string };
const appPackageName = 'com.zterm.android';
const buildMetaPath = resolve(__dirname, '.build-meta.json');
const envBuildNumber = process.env.ZTERM_BUILD_NUMBER
  ? Number.parseInt(process.env.ZTERM_BUILD_NUMBER, 10)
  : undefined;
const buildMeta = existsSync(buildMetaPath)
  ? (JSON.parse(readFileSync(buildMetaPath, 'utf-8')) as { buildNumber?: number; versionSuffix?: string })
  : { buildNumber: 1000 };
const appBuildNumber = String(
  Math.max(1000, Math.floor(envBuildNumber ?? buildMeta.buildNumber ?? 1000)),
).padStart(4, '0');
const appDisplayVersion = buildDisplayVersion(
  pkg.version,
  Number.parseInt(appBuildNumber, 10),
  false,
  typeof buildMeta.versionSuffix === 'string' ? buildMeta.versionSuffix : '',
);
const isVitest = process.env.VITEST === 'true';
const appVersionCode = computeNormalVersionCode(Number.parseInt(appBuildNumber, 10));
const enableSourcemap = process.env.ZTERM_BUILD_SOURCEMAP === 'true';

export default defineConfig({
  root: __dirname,
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(appDisplayVersion),
    __APP_BASE_VERSION__: JSON.stringify(pkg.version),
    __APP_BUILD_NUMBER__: JSON.stringify(appBuildNumber),
    __APP_VERSION_CODE__: JSON.stringify(String(appVersionCode)),
    __APP_PACKAGE_NAME__: JSON.stringify(appPackageName),
  },
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      '@': resolve(__dirname, 'src'),
      ...(isVitest
        ? {
            react: resolve(__dirname, 'node_modules/react'),
            'react-dom': resolve(__dirname, 'node_modules/react-dom'),
            ...(existsSync(resolve(__dirname, '../node_modules/@testing-library/react'))
              ? {
                  '@testing-library/react': resolve(
                    __dirname,
                    '../node_modules/@testing-library/react',
                  ),
                }
              : {}),
          }
        : {}),
    },
    extensions: ['.ts', '.tsx', '.mjs', '.js', '.mts', '.jsx', '.json'],
  },
  server: {
    host: true,
    port: 3000,
    ws: isVitest ? false : undefined,
  },
  build: {
    outDir: 'dist',
    sourcemap: enableSourcemap,
    emptyOutDir: true,
  },
});
