import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Platform Admin SPA — served at /cpanel via nginx subfolder.
// Vite base is '/cpanel/' so assets resolve at /cpanel/assets/*; nginx maps /cpanel/* to the dist root.
// React Router basename="/cpanel" keeps all routes under /cpanel.
export default defineConfig({
  base: '/cpanel/',
  plugins: [react()],
  server: {
    port: 5174,
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
});
