import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** API de développement (même valeur par défaut que client/src/lib/api.ts). */
const API = process.env.VITE_API_URL ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
    // Comme Caddy et nginx en production : manifeste PWA servi par l'API, à qui on indique son chemin public (logo)
    proxy: {
      '/manifest.webmanifest': { target: API, headers: { 'X-Forwarded-Prefix': '/api' } },
      '/api': { target: API, rewrite: (p) => p.replace(/^\/api/, '') },
    },
  },
});
