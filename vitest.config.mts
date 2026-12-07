import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./src/shared/zodSetup.ts'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Testy integracyjne uruchamiają prawdziwe Chromium – pliki wykonywane
    // sekwencyjnie, żeby nie konkurować o zasoby.
    fileParallelism: false,
    projects: [
      { extends: true, test: { name: 'unit', include: ['tests/unit/**/*.test.ts'] } },
      { extends: true, test: { name: 'integration', include: ['tests/integration/**/*.test.ts'] } },
      { extends: true, test: { name: 'e2e', include: ['tests/e2e/**/*.test.ts'], testTimeout: 120_000, fileParallelism: false } },
      { extends: true, test: { name: 'packaged', include: ['tests/packaged/**/*.test.ts'], testTimeout: 120_000 } },
    ],
  },
});
