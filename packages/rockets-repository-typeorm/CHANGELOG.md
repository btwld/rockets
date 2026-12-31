# Changelog

## Unreleased

### Changed

- `defineTypeOrmRepository` returns an adapter with `relationsOf`, which core uses
  to apply a related entity's row scope. Its repositories also load the
  primary key whenever a read joins a relation and picks columns, which
  TypeORM needs to page that read.
- **Breaking:** an empty filter (`Where.or()` with
  no arguments, a compound with no conditions, `Where.never()`) matches no
  rows. One case is left: `findAndCount` with a federated join still ignores
  a hand-built empty compound, so use `Where.never()` there.
- **Breaking:** Concepta `8.0.0-alpha.16`. `defineTypeOrmRepository`
  returns an adapter with `register(entities)`; the re-exported
  `TypeOrmRepositoryModule` is gone. It accepts `postgres`, `mysql`,
  `mariadb`, `oracle`, `mssql` and `better-sqlite3`. Base entities
  (`AuditSqliteEntity`, `CommonPostgresEntity`, …) move to the new dialect
  subpaths (`/sqlite`, `/postgres`, `/mysql`, `/mariadb`, `/oracle`,
  `/sqlserver`). Transaction keys are `typeorm-<family>:<data source>`.
- **Breaking:** Node `^22.14.0 || >=24.11.0` is the minimum supported runtime
  (was `>=20.19.0`). Upgrade Node before updating.
- **Breaking:** `typeOrmZodEntityCompiler` no longer marks relations
  eager, including exposed ones. Core joins them on list and read.
- **Breaking:** the `typeorm` peer is `^0.3.31 || ^1.1.0` (was `^0.3.0`),
  the range `@concepta/nestjs-repository-typeorm`
  `8.0.0-alpha.16` accepts.

### Documentation

- SQLite examples use `better-sqlite3@12` and `type: 'better-sqlite3'`.
  Concepta `8.0.0-alpha.16` accepts no other SQLite driver.

## 0.1.0-alpha.4 - 2026-12-29

### Release preparation

- No changes in this package; released in lockstep with
  `@concepta/rockets-core` `0.1.0-alpha.4`.

## 0.1.0-alpha.3 - 2026-09-23

### Release preparation

- No changes in this package; released in lockstep with
  `@concepta/rockets-core` `0.1.0-alpha.3`.

## 0.1.0-alpha.2 - 2026-09-17

### Documentation

- This package's README examples are complete files, compiled, booted and
  probed by `yarn docs:check`; the published `0.1.0-alpha.1` tarball carried
  the previous text, which npm cannot replace in place.

## 0.1.0-alpha.1 - 2026-09-16

### Release preparation

- Package manifest set to `0.1.0-alpha.1`; registry publication is
  pending.

### Added

- `defineTypeOrmRepository()`, the adapter-owned `RepositoryBootstrap` that
  combines connection options with the Rockets planner's entity list.

### Changed

- `nestjs-zod` is no longer an optional peer (RFC #104, stage 6).
- Upstream `@concepta/nestjs-repository-typeorm` `8.0.0-alpha.9` (RFC #104,
  stage 4). The zod entity compiler no longer maps `z.iso.datetime()` to a
  datetime column: an ISO-string field is a varchar; `z.date()` / `f.date()` /
  the audit helpers are the datetime columns. `SchemaPersistenceRow<S>` is
  `z.output<S>`.
- `@nestjs/typeorm` is now a required peer dependency, because
  `defineTypeOrmRepository()` builds the TypeORM root module directly.
- Node.js 20.19 is the minimum supported runtime: the build is CommonJS and
  loads the ESM Nest 12 / `@concepta/nestjs-*` 8 line through `require(esm)`
  (Node 20.18 fails with `ERR_REQUIRE_ESM`; `engines` says `>=20.19.0`).
