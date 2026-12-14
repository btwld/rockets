# Changelog

## Unreleased

### Added

- `defineTypeOrmRepository` supplies its optional schema compiler on
  demand. Relation targets for the new `defineResource` form resolve inside
  the app’s registration plan. Standalone compiler calls retain their
  existing registry.
- `defineTypeOrmRepository` reports `storedFields` from TypeORM's entity
  metadata: top-level properties, with embedded objects and column
  `insert`, `update` and `select` options applied. A record over a mapped
  class now fails at boot when a generated input is not saved by its
  operation, or a required output is neither loaded nor a getter.
- `defineTypeOrmRepository` sets `sharedConnection` for SQLite-family
  drivers, which share one query runner. Overlapping generated record
  writes there return 409 instead of sharing a transaction.
- `storedFields` reports a top-level `@VersionColumn()` as `version`, so a
  mapped-class record can require `If-Match` on update and delete.
- Over SQLite, generated record deletes join the one-write-at-a-time
  guard with creates and updates.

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
