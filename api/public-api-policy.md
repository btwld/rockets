# Public API Policy

The `exports` maps in the publishable package manifests define the only
supported import paths. Deep paths under `src/` or `dist/` are internal unless
a manifest exposes them explicitly.

[`public-api-reports.json`](public-api-reports.json) is generated from a fresh
build and records, for every TypeScript entry point, every exported name,
whether it exists at runtime, its declaration signature, and the same-package
declarations reachable through that signature. CI byte-compares it, so the
published surface cannot change unreviewed.

Only `0.x` alphas are published, so today this is a design gate
rather than a consumer-compatibility gate: it forces the 1.0 surface to be a
decision instead of an accident, while changing it is still free. The
consumer-migration obligations below apply from 1.0 onward.

## Compatibility decisions

- The unused pre-1.0 aliases `RocketsAuthUserMetadataCreateDtoInterface` and
  `ROCKETS_MODULE_OPTIONS_DEFAULT_SETTINGS_TOKEN` are removed. Use
  `RocketsAuthUserMetadataCreatableInterface` and `ROCKETS_CORE_SETTINGS_TOKEN`,
  respectively.
- `ExceptionsFilter` remains the supported server compatibility name because
  the reference applications actively consume it. Its canonical implementation
  is `RocketsCoreExceptionsFilter`.
- Runtime helpers have one implementation owner. Core owns the error-logging
  helpers; server and auth preserve their root export names by re-exporting
  core's declarations and runtime values.
- `ErrorDetails` fields stay mutable. `@concepta/rockets-auth` published the
  shape without `readonly` before core became the single owner, so restoring
  `readonly` would narrow an already-published type.
- `@concepta/rockets` is a curated facade, not an `export *` of core; its README
  lists the seams that stay core-only. Do not widen it to equalize package
  counts — adding a name is a commitment just as removing one is.
- `@concepta/rockets-repository-typeorm` intentionally re-exports its upstream
  package verbatim. That is a deliberately large commitment, and the report
  captures it.
- Source-only re-export shims are not public subpaths. Keep one while live code
  or fixtures use it as an internal boundary; delete it when nothing consumes
  it. Pre-1.0 status alone is not a reason to remove a shim.
- `RoutePolicy` gains optional `requireAuthGuard` (issue #126). It is
  on by default at runtime: omitting `routePolicy` now fails the boot
  unless a recognised authentication guard is present. The type change
  is additive — existing policy objects still type-check. An
  unauthenticated app must write `{ requireAuthGuard: false }`.
  `RoutePolicyViolation.rule` adds `'requireAuthGuard'` for that
  app-wide miss. `DEFAULT_ROUTE_POLICY` stays unexported.

- The upstream v8 line moves to `8.0.0-alpha.16`, and these breaks land with
  it, without aliases:
  - Repository adapters implement `register(entities)` and return a
    `DynamicRepositoryModule` with `transactionFactories`;
    `RepositoryBootstrap`, `forRoot` / `forFeature` on adapters, and the
    re-exported `TypeOrmRepositoryModule` are gone. `defineTypeOrmRepository`
    and `defineFirestoreRepository` keep their call shape.
  - TypeORM transaction keys become `typeorm-<family>:<data source>`
    (`typeorm-sqlite:default`, `typeorm-postgres:default`).
  - Access control uses CASL grants: `accessControl.settings.grants`, keyed
    `role:<name>`, replaces `service` + `settings.rules`;
    `AccessControlServiceInterface` and the `accesscontrol` library are gone.
    Grant decorators carry their own guard, so `requireAclGuard`,
    `RoutePolicy.aclGuards`, `RouteAuditReport.aclGuards` and
    `ResourceAclPlan.hasGrants` are removed. `requireAcl` is on whenever
    `accessControl` is set; `AccessControlExempt` and
    `RouteAuditEntry.aclExempt` are new. Soft delete and restore grant their own
    actions.
  - The actor is upstream's: `{ kind: 'role', roles, userId }`; `ActorType`,
    `WithActor`, `ActorContext` and `ActorOverlay` are removed (upstream's
    `AccessContextOverlay` defines `ActorCtx`). Read the user id with the new
    `getActorUserId(ctx)`, not `actor.id`.
  - `@concepta/rockets-repository-typeorm` re-exports upstream's dialect
    subpaths (`/sqlite`, `/postgres`, `/mysql`, `/mariadb`, `/oracle`,
    `/sqlserver`); the base entities (`AuditSqliteEntity`,
    `CommonPostgresEntity`, …) move from the main entry to their subpath.
  - Generated writes on an entity with a version column default to a
    transaction, for zod and class-based resources.
  - A federated identity entity needs a `userId` column.
  - Writes naming a property that is not a column answer `400`.

- `EntityHookBase` gains `beforeFind`, `beforeCount`, `beforeUpsert` and
  `beforeCreateMany` with their `after*` counterparts, for the same reason
  as the pair below: each is a live upstream channel on a method the
  repository contract exposes, and leaving it unsurfaced made a
  hand-written call quietly unprotected. `beforeDeleteMany` stays out —
  its payload is rows already fetched. Same compatibility note as below:
  `PassthroughEntityHookBase` covers the new methods, so only a consumer
  extending the abstract base directly implements them.

- `EntityHookBase` gains `beforeReplace` / `afterReplace`. `replace` is a
  write like `update`, and without the channel the stamp hooks could not see
  a PUT body — an owner or tenant column in it reached the row unchecked.
  Subclasses of `PassthroughEntityHookBase` (every hook in this repository,
  and what the docs tell consumers to extend) are unaffected: the
  passthroughs cover the new pair. A consumer extending the abstract
  `EntityHookBase` directly must implement both. Deliberate: the
  alternative was leaving a documented protection that did not hold.

- The upstream v8 line moves to `8.0.0-alpha.13`. Re-exported upstream
  declarations change with it: `WhereClause` adds `WhereNever`,
  `Where.never()` is new and `Where.or()` returns `WhereCompound | WhereNever`
  (an empty `or()` is the "match nothing" sentinel), `defineOverlay` takes an
  optional options argument, and the TypeORM re-exports gain
  `TypeOrmRepository.neverWhere()` and
  `TypeOrmTransactionFactory.supportsConcurrentTransactions`. Code that
  narrows the `Where.or()` result to `WhereCompound`, or a third-party adapter
  that translates `WhereClause`, must handle the new member; the adapter
  migration rule is in `CONFIGURATION.md` §8.
- `@concepta/rockets-core` exports `UserMetadataRepository<Row>`, the one
  user-metadata writer. Core's `UpsertUserMetadataHandler` and auth's
  `USER_METADATA_REPOSITORY_TOKEN` binding both delegate to it, and auth
  can only reach it through a published entry. It is generic over a row
  with `id` and `userId`, so core's audited row and auth's minimal row
  keep their own contracts. Additive; `@concepta/rockets` does not
  re-export it.

- The Node floor moves to `^22.14.0 || >=24.11.0` in every package's
  `engines`. No exported name or signature changes. Consumers on Node 20, 23,
  22.0–22.13 or 24.0–24.10 must upgrade Node first: Yarn 1 refuses the install,
  npm warns (or refuses with `engine-strict`), and Yarn 4 does not check.

- The `typeorm` peer of `@concepta/rockets-repository-typeorm` is
  `^0.3.31 || ^1.1.0`. SQLite apps replace `sqlite3` with `better-sqlite3@12`
  and `type: 'sqlite'` with `type: 'better-sqlite3'`; the old driver is
  refused. No exported name or signature changes.

- Scope hooks state their entity's row scope. `EntityHookOptions` and
  `EntityHookBinding` gain an optional `rowScope`, and `defineHook` an optional
  third argument. `withoutRowScope` and `EntityRelation` are added, core-only.
  `RocketsRepositoryAdapterInterface` gains an optional `relationsOf`: an
  adapter without it still type-checks, but a relation from its entities into
  a scoped entity stops the boot. Both root modules gain an optional `federation`.
  `TypeOrmRepositoryAdapter` and `FirestoreRepositoryAdapter` become interfaces
  that declare `relationsOf`. Exposed to-one relations are inferred as
  nullable, so code that reads them needs a null check. The steps are in the
  root `CHANGELOG.md`.

- Tenant claims move from the actor to upstream's row scope.
  `RocketsActorOptions` and `Actor.metadata` are removed without an alias, and
  the `rowScope` option (`RocketsRowScopeResolver`) replaces
  `actor: { metadata }` on both modules: upstream's actor has no `metadata`,
  and `RowScopeCtx` exists for these values. `TenantIdsResolver` takes one
  object, `{ scope, actor }` (`TenantIdsResolverInput`), so
  `resolve: (actor) => …` must become `resolve: ({ scope, actor }) => …`.
  Check resolvers that TypeScript does not: one left unchanged reads
  `actor.id` as `undefined`, and a lookup by it can return every tenant.
  Core also exports `getRowScope`, which replaces `getActor(ctx)?.metadata` in
  a hand-written hook, and re-exports `RowScopeCtx` for apps and jobs that
  attach it themselves. All of these stay core-only; `@concepta/rockets` does
  not widen. The steps are in the root `CHANGELOG.md`.

- Relations are never eager. `RocketsRelationFieldMeta.eager` is removed
  without an alias: upstream's repositories stop loading eager relations, so
  an eager relation would leave an optional response field silently empty.
  `expose: true` now implies `include: 'default'` and rejects
  `include: 'never'`. A resource that joins relations re-reads update and
  replace results before its own hooks run: one more query per write, and
  read hooks run again. `AfterCreateReloadHook.for` and `PathScopeGuard.for`
  gain an optional trailing `joins` / `parentJoins`, so existing calls still
  type-check. `EntityHookBase.afterFindAndCount` and its `defineHook`
  counterpart take and return `[rows, total]`, the tuple the repository
  passes at runtime; the `{ data, total }` type never matched it.

- Firestore entities declare their columns. `defineFirestoreEntity` and the
  `@concepta/rockets-repository-firestore/zod` entry point are added;
  `FIRESTORE_BACKEND` and the two soft-delete field constants are removed
  without aliases, since nothing guesses columns any more. `FirestoreBackend`
  gains a required `identity`, so a custom backend must name its database.
  It and `FirestoreTransactionHandle` also gain a required `replaceFields`:
  `replace` uses it to keep the stored fields an entity does not declare.
  `DefineFirestoreRepositoryOptions` and `AdminFirestoreBackend` take an
  optional `databaseId`, and `FirestoreRepositoryOptions` an optional
  `defaults`.

- RFC #104 (schema engine, pre-1.0): every request/response contract is a
  named zod schema; the class-DTO surface (`createPaginatedDto`, `FreeFormJson`,
  `whitelistedFromDto`, `compileDtoClass` / `namedZodDto`, `MeController`, the
  `UserUpdateDto` / `UserResponseDto` and `RocketsAuth*Dto` classes, the
  `standard-schema` subpaths) is removed rather than deprecated, and
  `class-validator` / `class-transformer` / `nestjs-zod` are no longer peers.
  Migration notes live in the root `CHANGELOG.md` (stages 1–6).
- RFC #104 also renames OpenAPI components that generated clients depend
  on: `AuthenticationResponseDto` → `AuthenticationResponse`, `UserDto` /
  `RoleDto` → `RocketsAuthUserDto` / `RocketsAuthRoleDto`, one
  `<Resource>PaginatedDto` per list instead of the shared
  `CrudResponsePaginatedDto`, and `CrudInvalidResponseDto` removed. Wire
  shapes are unchanged; the note for consumers is in
  `packages/rockets-server-auth/CHANGELOG.md`.
- The `AuthAttemptResult` success variant gains optional
  `cookie: { name, value } | null` (`AuthCookieCredential` is reachable
  through it, not exported by name). Additive: existing adapters still
  type-check. A cookie adapter declares itself with a static class
  property, `static readonly usesCookieCredential = true`, which core
  reads from the resolved adapter instances. Behavior change: `CsrfGuard` now
  checks every state-changing request a reported cookie authenticated,
  not only `@AuthSession()` routes, and binds the token to that cookie; a
  declared cookie adapter fails the boot (`requireCsrf`) unless the
  built-in `CsrfGuard` runs globally after `AuthServerGuard`, and
  `AuthServerGuard` rejects unverifiable cookie writes.

## Updating the report

1. Review the consumer and compatibility impact.
2. Update the relevant README, and add a migration note when consumers must
   change code.
3. Run `yarn api:report:update`; it rebuilds before replacing the report.
4. Review the JSON diff as part of the change — generation is not approval.

The report is a review tripwire, not proof of semantic compatibility. A diff
can reflect a compiler or declaration-spelling change, while assignability and
runtime behavior still require the typecheck and packed-consumer gates.
