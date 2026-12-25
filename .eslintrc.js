module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    sourceType: 'module',
    tsconfigRootDir: __dirname,
    project: ['./tsconfig.eslint.json'],
  },
  plugins: [
    'import',
    'tsdoc',
  ],
  extends: [
    '@concepta/eslint-config/nest',
    'plugin:jsdoc/recommended-typescript',
  ],
  ignorePatterns: [
    'packages/*/dist/**',
    '**/node_modules/**',
    '**/.eslintrc.js',
    '**/.eslintrc.spec.js',
    '**/*.json',
    '**/commitlint.config.js',
  ],
  settings: {
    jsdoc: {
      mode: 'typescript',
    },
  },
  rules: {
    'import/no-extraneous-dependencies': 'error',
    '@darraghor/nestjs-typed/param-decorator-name-matches-route-param': 'off',
    'jsdoc/tag-lines': ['error', 'any', { startLines: 1 }],
    'tsdoc/syntax': 'error',
    '@typescript-eslint/no-unused-vars': [
      'error',
      {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
        destructuredArrayIgnorePattern: '^_',
        ignoreRestSiblings: true,
      },
    ],
  },
  overrides: [
    {
      files: ['*.ts'],
      rules: {
        'jsdoc/require-jsdoc': 'off',
        'jsdoc/require-param': 'off',
        'jsdoc/require-returns': 'off',
      },
    },
    {
      files: ['*.spec.ts', '*.fixture.ts'],
      rules: {
        '@darraghor/nestjs-typed/controllers-should-supply-api-tags': 'off',
        '@darraghor/nestjs-typed/api-method-should-specify-api-response': 'off',
        'plugin:jsdoc/recommended-typescript': 'off',
        'jsdoc/tag-lines': 'off',
        'tsdoc/syntax': 'off',
      },
    },
    {
      files: [
        '**/patch-concepta-common.ts',
        'packages/rockets-server-auth/src/__fixtures__/stubs/nestjs-federated-stub.ts',
        'packages/rockets-server-auth/src/__fixtures__/stubs/nestjs-invitation-stub.ts',
      ],
      rules: {
        'tsdoc/syntax': 'off',
      },
    },
    {
      files: [
        'packages/rockets-core/src/infrastructure/resource/aggregate-resources.ts',
        'packages/rockets-server/src/infrastructure/resource/aggregate-resources.ts',
      ],
      rules: {
        // `args.resources` trips tsdoc/syntax (no dotted @param names); prose stays on @param args.
        'jsdoc/check-param-names': 'off',
      },
    },
    {
      files: ['examples/sample-server-auth/**/*.ts'],
      rules: {
        '@darraghor/nestjs-typed/api-property-matches-property-optionality': 'off',
        '@darraghor/nestjs-typed/api-property-returning-array-should-set-array': 'off',
        '@darraghor/nestjs-typed/api-enum-property-best-practices': 'off',
        '@darraghor/nestjs-typed/all-properties-are-whitelisted': 'off',
        '@darraghor/nestjs-typed/all-properties-have-explicit-defined': 'off',
        '@darraghor/nestjs-typed/should-specify-forbid-unknown-values': 'off',
      },
    },
    // ARCH RULE: rockets-core is shared infrastructure — no controllers
    // (presentation belongs in `rockets-server` / `rockets-server-auth`)
    // and no JWT- or auth-issuance helpers (those live in server-auth).
    // This selector catches the most common drift: someone adds an
    // @Controller class to core "just to expose an internal endpoint"
    // and the core package starts pulling presentation deps.
    {
      files: ['packages/rockets-core/src/**/*.ts'],
      excludedFiles: [
        'packages/rockets-core/src/**/*.spec.ts',
        'packages/rockets-core/src/**/*.e2e-spec.ts',
        'packages/rockets-core/src/**/*.postgres-spec.ts',
        'packages/rockets-core/src/**/*.typetest.ts',
        'packages/rockets-core/src/**/__tests__/**',
        'packages/rockets-core/src/**/__fixtures__/**',
        'packages/rockets-core/src/**/__e2e__/**',
      ],
      rules: {
        'no-restricted-syntax': [
          'error',
          {
            selector:
              "Decorator[expression.callee.name='Controller'], Decorator[expression.callee.name='UseGuards'][expression.arguments.0.name=/Jwt/]",
            message:
              'rockets-core hosts shared infrastructure only. Controllers ' +
              'and JWT-bound guards belong in rockets-server or ' +
              'rockets-server-auth. Exception: generated operationResource ' +
              'controllers (issue #43; see CONFIGURATION.md §6a) — use a ' +
              'file-level eslint-disable for that adapter only.',
          },
        ],
        'no-restricted-imports': [
          'error',
          {
            paths: [
              {
                name: '@concepta/rockets',
                message:
                  'rockets-core must not depend on rockets-server (would create a cycle).',
              },
              {
                name: '@concepta/rockets-auth',
                message:
                  'rockets-core must not depend on rockets-server-auth (would create a cycle).',
              },
            ],
          },
        ],
      },
    },
    // AGENTS.md rule 2: feature packages consume the persistence contract
    // through rockets-core's re-exports; only core and adapter packages
    // import @concepta/nestjs-repository directly.
    {
      // Every feature package, not a hand-maintained list: core owns the
      // re-exports and the adapter packages ARE the implementation, so only
      // those are excluded. A new package inherits the rule for free.
      files: ['packages/*/src/**/*.ts'],
      excludedFiles: [
        'packages/rockets-core/src/**',
        'packages/rockets-repository-*/src/**',
        'packages/*/src/**/*.spec.ts',
        'packages/*/src/**/*.e2e-spec.ts',
        'packages/*/src/**/*.postgres-spec.ts',
        'packages/*/src/**/__fixtures__/**',
        'packages/*/src/**/__e2e__/**',
      ],
      rules: {
        'no-restricted-imports': [
          'error',
          {
            // `patterns`, not `paths`: `paths` matches the exact specifier
            // only, so a deep import slipped straight through.
            patterns: [
              {
                group: [
                  '@concepta/nestjs-repository',
                  '@concepta/nestjs-repository/*',
                ],
                message:
                  'Import the repository contract (RepositoryInterface, Where, ' +
                  'getDynamicRepositoryToken, TransactionScope, …) from ' +
                  '@concepta/rockets-core (AGENTS.md rule 2).',
              },
            ],
          },
        ],
      },
    },
  ],
};
