import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['src/**/*.test.ts'] } },
      {
        test: {
          name: 'api',
          include: ['test/**/*.test.ts'],
          globalSetup: ['test/global-setup.ts'],
          // すべてのテストが 1 つの DB を使うため、ファイルを並列に動かさない
          fileParallelism: false,
          // 負荷の高いマシンでは数秒止まることがあるため、既定の 5 秒より長くする
          testTimeout: 20_000,
          hookTimeout: 20_000,
        },
      },
    ],
  },
});
