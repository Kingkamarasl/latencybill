import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Platform Admin SPA — path-based under /admin on the same host as the API
// (single-host decision; no admin subdomain).
export default defineConfig({
  base: '/admin/',
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
});
