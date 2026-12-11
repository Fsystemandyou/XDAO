import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // @xdao/shared is TypeScript source inside this repository: compile it with the app.
  optimizeDeps: { exclude: ['@xdao/shared'] },
  server: {
    port: 5173,
    proxy: { '/api': 'http://127.0.0.1:8080' },
  },
});
