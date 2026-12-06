import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Tenant dashboard — served at /cpanel/tenant via the cpanel nginx container.
export default defineConfig({
  base: '/cpanel/tenant/',
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
});
