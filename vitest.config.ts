import { defineConfig } from 'vitest/config';

// One Vitest run covers every package; core tests must not need a DOM,
// so the default environment is plain Node.
export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'worlds/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    environment: 'node',
  },
});
