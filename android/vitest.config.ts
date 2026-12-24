import { defineConfig } from 'vitest/config';
import viteConfig from './vite.config';

export default defineConfig({
  ...viteConfig,
  test: {
    setupFiles: ['./test-support/vitest.setup.ts'],
    // wrtc native media requires process isolation, not worker-thread isolation.
    // `rtc-bridge.test.ts` is the only suite that imports the real
    // @roamhq/wrtc native addon; running it in a worker thread aborts the
    // whole runner (node_webrtc::PeerConnectionFactory::GetOrCreateDefault).
    poolMatchGlobs: [['**/src/server/rtc-bridge.test.ts', 'forks']],
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/protected/**',
      '**/generated/**',
      '**/playground/**',
      'scripts/bump-build-version.test.mjs',
      'scripts/platform-native-runner.test.mjs',
      'scripts/prepare-daemon-npm-package.test.mjs',
      'scripts/prepare-daemon-platform-release.test.mjs',
      'scripts/prepare-global-daemon-release.test.mjs',
      'scripts/prepare-relay-server-npm-package.test.mjs',
      'scripts/prepare-update-bundle.test.mjs',
      'scripts/run-prebuild-gates.test.mjs',
      'scripts/verify-update-manifest-version.test.mjs',
    ],
  },
});
