import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import workspaceCore from '../scripts/vite-workspace-core';

export default defineConfig({
  base: './',
  plugins: [react(), workspaceCore()],
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
