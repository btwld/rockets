// Thin wrapper over the upstream TypeORM implementation of the dynamic
// repository contract. Re-exports everything from
// `@concepta/nestjs-repository-typeorm` so consumers depend on a single
// `@concepta/*` package. Each database's adapter is at its own subpath
// (`/sqlite`, `/postgres`, `/mysql`, `/mariadb`, `/oracle`, `/sqlserver`),
// as upstream ships it. The Rockets-specific addition — the zod
// `SchemaEntityCompiler` — lives at the `/zod` subpath.
export * from '@concepta/nestjs-repository-typeorm';
export {
  defineTypeOrmRepository,
  type TypeOrmRepositoryAdapter,
} from './define-typeorm-repository';
export {
  assertSingleTypeOrmInstance,
  hasSingleTypeOrmInstance,
  resolvedTypeOrmRoots,
} from './assert-single-typeorm';
