import { defineConfig } from 'vitest/config';
import androidConfig from '../../../android/vitest.config';

export default defineConfig({
  ...androidConfig,
  test: {
    ...androidConfig.test,
    include: ['../harmony/tests/web/*.test.tsx'],
    environmentOptions: { jsdom: { url: 'http://zterm.localhost/index.html' } },
  },
});
