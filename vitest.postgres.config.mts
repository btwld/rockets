import { defineConfig, mergeConfig } from 'vitest/config';

import shared from './vitest.shared.mts';

/**
 * Specs that need a real Postgres (`*.postgres-spec.ts`). They read
 * `ROCKETS_TEST_POSTGRES_URL` and throw when it is missing: a skipped
 * suite would look like a passing one. One worker: the specs share the
 * database.
 */
export default mergeConfig(
  shared,
  defineConfig({
    test: {
      name: 'postgres',
      include: ['packages/**/*.postgres-spec.ts'],
      testTimeout: 60_000,
      hookTimeout: 60_000,
      maxWorkers: 1,
    },
  }),
);
