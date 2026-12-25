import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // The Cloudflare neuron meter asks Cloudflare's analytics API for the
    // account's own count in the background; that call would land in every
    // test's fetch mock. Its own tests switch it back on.
    //
    // The proxy vars are cleared and system-proxy detection skipped for the
    // same reason: an ambient HTTPS_PROXY (or a macOS system proxy) makes
    // proxyFetch route through undici's own fetch, which bypasses the suite's
    // globalThis.fetch stubs and sends the tests to the real internet. Suites
    // that exercise the proxy path stub these env vars themselves.
    env: {
      CLOUDFLARE_NEURON_ANALYTICS: '0',
      PROXY_URL: '',
      ALL_PROXY: '',
      HTTPS_PROXY: '',
      HTTP_PROXY: '',
      FREEAPI_SKIP_SYSTEM_PROXY: '1',
    },
    include: ['src/__tests__/**/*.test.ts'],
    coverage: {
      enabled: process.env.COVERAGE === '1',
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/__tests__/**', 'src/db/migrate/**', 'src/scripts/**', 'src/index.ts'],
      reporter: ['text', 'text-summary'],
    },
  },
});
