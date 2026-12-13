import type { CoverageOptions } from 'vitest/node';

// Only the unit scripts set thresholds. All three runs measure the same files.
const coverage: CoverageOptions = {
  provider: 'v8',
  // Vitest rejects duplicate CLI options. Keep the E2E default overridable.
  reportsDirectory:
    process.env.ROCKETS_E2E_COVERAGE === '1' ? 'coverage-e2e' : 'coverage',
  reporter: ['text', 'text-summary', 'json', 'json-summary', 'lcov'],
  include: ['packages/**/*.ts'],
  exclude: [
    '**/*.d.ts',
    '**/*.interface.ts',
    '**/*.spec.ts',
    '**/*.e2e-spec.ts',
    '**/*.emulator-spec.ts',
    '**/*.factory.ts',
    '**/*.seeder.ts',
    '**/*.seeding.ts',
    '**/node_modules/**',
    '**/dist/**',
    '**/__mocks__/**',
    '**/__stubs__/**',
    '**/__fixtures__/**',
    '**/__e2e__/**',
  ],
};

export default coverage;
