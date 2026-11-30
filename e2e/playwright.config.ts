import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  globalSetup: './global-setup.ts',
  // Tous les agents connectés et disponibles sonnent : un seul test (donc un seul appel) à la fois
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    browserName: 'chromium',
    headless: true,
    trace: 'retain-on-failure',
    launchOptions: {
      args: [
        // Micro simulé, sans fenêtre d'autorisation
        '--use-fake-ui-for-media-stream',
        '--use-fake-device-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
        // Candidats ICE en adresses IP (et non en noms .local) : Asterisk, dans Docker, peut les joindre
        '--disable-features=WebRtcHideLocalIpsWithMdns',
      ],
    },
  },
});
