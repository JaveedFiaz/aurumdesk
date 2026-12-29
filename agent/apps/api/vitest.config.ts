import { defineConfig } from 'vitest/config';

// The integration files share one database, so files run one after another.
export default defineConfig({ test: { include: ['tests/**/*.spec.ts'], fileParallelism: false, testTimeout: 15_000 } });
