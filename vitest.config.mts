import { defineConfig, mergeConfig } from 'vitest/config';
import coverage from './vitest.coverage.mts';
import shared from './vitest.shared.mts';

/**
 * Root config: declares every test project (Vitest 4 `projects` model).
 * Select with `--project <name>` (globs allowed: `--project 'e2e-*'`);
 * a bare `vitest run` executes everything, which expects `yarn build`
 * to have run first (e2e resolves workspace packages from dist).
 *
 * `coverage` and `reporters` are root-only by design — projects share
 * the run's coverage instance. The coverage directory is overridden per
 * CI step (`--coverage.reportsDirectory=coverage-e2e` on the e2e step)
 * so Codecov/Codacy keep their historical upload paths.
 */
export default defineConfig({
  test: {
    projects: [
      mergeConfig(shared, {
        test: {
          name: 'unit',
          // groupOrder sequences project groups in a full `vitest run`;
          // projects with different maxWorkers must not share a group.
          sequence: { groupOrder: 0 },
          include: ['packages/**/*.spec.ts'],
          exclude: [
            '**/*.e2e-spec.ts',
            '**/*.emulator-spec.ts',
            '**/node_modules/**',
            '**/dist/**',
          ],
        },
      }),
      mergeConfig(shared, {
        test: {
          name: 'e2e-packages',
          sequence: { groupOrder: 1 },
          include: ['packages/**/*.e2e-spec.ts'],
          exclude: ['**/node_modules/**', '**/dist/**'],
          testTimeout: 30_000,
          hookTimeout: 30_000,
          // 4 parallel app boots is the sweet spot for plain runs; at
          // cpus-1 the boots contend for CPU hard enough to produce
          // load-induced timing failures. The coverage script overrides
          // this to 1: instrumented boots are heavier, and serial
          // execution removes every cross-process variable while the
          // rotating-404 flake (CHANGELOG "Known flaky failure") is
          // under investigation.
          maxWorkers: 4,
        },
      }),
      'examples/sample-server/vitest.e2e.config.mts',
      'examples/sample-server-auth/vitest.e2e.config.mts',
      'examples/sample-code-review/apps/api/vitest.e2e.config.mts',
    ],
    coverage,
  },
});
