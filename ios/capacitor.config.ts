import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.zterm.ios',
  appName: 'zterm',
  webDir: '../android/dist',
  ios: {
    path: '.',
    contentInset: 'automatic',
  },
};

export default config;
