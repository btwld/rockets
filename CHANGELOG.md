# Changelog

All notable changes to this monorepo are documented in this file.
Per-package release notes live in `packages/*/CHANGELOG.md`.

## [Unreleased]

### Changed

- **Breaking: the row scope of an entity applies wherever it is read.**
  `OwnerScopeHook`, `TenantScopeHook` and zod's `f.owner()` now state their
  entity's row scope, which `defineResource` registers with Concepta's
  repository module. Relations into the entity, and calls other resources make
  with the caller's `ctx`, read the caller's rows. What changes for an app:
  - A to-one relation the caller cannot read is `null`; a to-many relation
    holds the readable rows. Exposed to-one relations are nullable in OpenAPI,
    so regenerate clients. An empty optional relation used to answer `500`.
    In a response schema you write by hand, make a to-one relation into a
    scoped entity `.nullable()`, or a row out of scope answers `500`.
  - On a public route of another resource, an owned or tenant entity gives no
    rows, since the request has no actor. Pass `withoutRowScope(ctx)` where
    the server means to read them.
  - Writing a foreign key that names no readable row answers `400`. A `PUT`
    or `PATCH` that sends back such a stored key gets it too.
  - A relation into a scoped entity is read by a second query. Sorting by it,
    combining it under `or` and testing it with `isNull` are refused. One
    read looks up at most 1000 distinct keys, also in jobs that pass no
    `ctx`; page it, or raise the new `federation: { maxKeys }` option. The
    foreign key must be a mapped column, and a plain `@ManyToMany` needs an
    entity with a one-column primary key registered for its junction table,
    or the boot stops.
  - Mark your own scope hooks with `rowScope: true` and give them a
    `beforeFind`; unmarked ones keep filtering their own routes only.
  - Admin services, handlers and hooks that read other callers' rows of a
    scoped entity pass `withoutRowScope(ctx)`. Left as they are, they return
    the caller's own rows only, with no error.
  - Custom repository adapters implement `relationsOf(entity, entities)`, or
    a relation into a scoped entity stops the boot. That includes Concepta's
    TypeORM modules passed directly: use `defineTypeOrmRepository`.

  See "Row scope on relations" in the `@concepta/rockets-core` README.
- **Breaking: an empty filter matches no rows.** `Where.or()` with no
  arguments, a hand-built compound with no conditions and `Where.never()`
  return nothing, alone or next to another predicate, on SQL and Firestore.
  Code that relied on an empty `or()` meaning "no filter" must leave the
  clause out. Custom adapters: see `CONFIGURATION.md` §8.
- **Breaking: the `typeorm` peer of `@concepta/rockets-repository-typeorm` is
  `^0.3.31 || ^1.1.0`** (was `^0.3.0`), the range
  `@concepta/nestjs-repository-typeorm` `8.0.0-alpha.16` accepts.
- **Breaking: Concepta `8.0.0-alpha.16`.** Every v8 module moves to
  `8.0.0-alpha.16`. `@concepta/rockets-core` peers on exactly that version of
  `@concepta/nestjs-core` and `@concepta/nestjs-repository`, so move both with
  it. The type changes are in `api/public-api-policy.md`. What changes for an
  app:
  - Repository adapters implement `register(entities)`;
    `RepositoryBootstrap` and the re-exported `TypeOrmRepositoryModule` are
    gone. `defineTypeOrmRepository` and `defineFirestoreRepository` keep their
    call shape; `defineTypeOrmRepository` accepts `postgres`, `mysql`,
    `mariadb`, `oracle`, `mssql` and `better-sqlite3` (move `type: 'sqlite'`
    to `better-sqlite3`), and base entities move to the dialect subpaths
    (`@concepta/rockets-repository-typeorm/sqlite`, …). TypeORM transaction
    keys become `typeorm-<family>:<data source>` (`typeorm-sqlite:default`,
    `typeorm-postgres:default`).
  - Access control uses CASL grants. Replace `service` and
    `settings: { rules }` with `settings: { grants }` keyed `role:<name>`
    (CONFIGURATION §5a).
    Each grant decorator carries its own guard, so `aclGuards` and
    `requireAclGuard` are gone, and `requireAcl` is on whenever
    `accessControl` is set, on `RocketsModule` or on `defineRocketsAuth`
    (setting both fails): an authenticated route needs a grant or
    `@AccessControlExempt`. Grants have no `own` or `any`: a ported
    `deleteOwn` covers every row, and a `CanAccess` service that read
    `possession` from its query must decide from the actor's roles instead.
    `acl: false` writes the exemption, and `/me` and the built-in auth and
    admin controllers carry it. Soft delete and restore grant their own
    actions. Field-level grants filter responses and refuse sorts, filters and
    writes on hidden fields with `403`. A sub-resource grant now answers `403`
    before the parent is read, and the parent's hooks see the actor the
    configured `actorResolver` builds.
  - The actor is upstream's `{ kind: 'role', roles, userId }`. Replace
    `actor.id` with `getActorUserId(ctx)`.
  - Generated writes on an entity with a version column, zod or
    hand-written class, run in a transaction by default. Without it, two
    overlapping writes on Postgres both passed the version check and one
    update was lost; a new Postgres suite (`yarn test:postgres`, run in CI)
    pins one `200` and one `409`.
  - A write naming a property that is not a column answers `400`
    (`UNKNOWN_COLUMN`). A TypeORM `findOne` with no `where` returns a row.
    A federated identity entity needs a `userId` column. Firestore refuses
    ordering by a nested path and hand-built soft-deleted rows, and its
    relations are declared with `defineFirestoreEntity({ relations })`.
- **Breaking: Firestore entities declare their stored fields.** The
  adapter listed prototype properties, which hold nothing for declared
  fields, and upstream's next release refuses unknown columns. Use
  `defineFirestoreEntity` for a hand-written class, or the new
  `@concepta/rockets-repository-firestore/zod` compiler for a zod resource.
  `defineFirestoreRepository({ databaseId })` opens a named database, and
  `FIRESTORE_BACKEND` is removed. `replace` keeps stored fields the entity
  does not declare. See the package CHANGELOG to migrate.
- **Breaking: Node `^22.14.0 || >=24.11.0` is the minimum.** Every package
  and the repository declare the same `engines.node` (it was `>=20.19.0`, and
  `>=20.19.0 <21 || >=22.12.0` in `@concepta/rockets-storage`). Node 20 is
  end-of-life. 22.14 is the first 22.x release with Node-API 10; nothing
  installed today needs it, but better-sqlite3 13 will. 24.11 is the minimum
  TypeORM 1.1 accepts on the 24 line. Upgrade Node before updating; no
  application code changes. CI runs on 22.14.0, 24 and 26, `build-gate`
  reports the result of the whole matrix as one check, and
  `release:packages` fails when a package's floor differs from the root's.
- **Breaking: relations load through explicit joins, never eagerly.**
  `RocketsRelationFieldMeta.eager` is removed and the TypeORM zod compiler
  no longer marks relations eager. Upstream's repositories stop loading
  eager relations, and because an exposed relation's response field is
  optional, the data would go missing with no error. `expose: true` now
  implies `include: 'default'`; `include: 'never'` with `expose` throws.
  Resources that join relations re-read update and replace results with
  those joins (one query, skipped on stores that cannot join),
  `reloadAfterCreate` reloads with the sub-resource's joins, and
  `PathScopeGuard` gives a hooked parent its joins. Without a create reload
  (`reloadAfterCreate`, or `AfterCreateReloadHook.for(entity, joins)` on a
  top-level resource) a create response leaves the relation out. A join reaches one
  level, so the sample's pet `tags` now load through `PetTagsLoadHook`,
  one query per read. `EntityHookBase.afterFindAndCount` now types the
  `[rows, total]` tuple the repository passes. To migrate, remove `eager`
  from relation meta and hand-written entity relations, and declare the
  relation on the resource.
- **Breaking: tenant claims travel in the row scope, not on the actor.** The
  `rowScope` option on `RocketsCoreModule` / `RocketsModule` replaces
  `actor: { metadata }`. It maps the authenticated user to flat values, and
  core attaches them to every request as upstream's `RowScopeCtx`: immutable,
  and `{}` when nobody is authenticated. `Actor.metadata` and
  `RocketsActorOptions` are removed; the actor is upstream's
  `{ kind: 'role', roles, userId }` (see the Concepta `8.0.0-alpha.16`
  entry above).
  `TenantScopeHook` and `TenantStampHook` now call `resolve({ scope, actor })`
  instead of `resolve(actor)`. Still fail-closed: no actor means no rows. To
  migrate:

  - `actor: { metadata: (user) => ({ dealerIds: … }) }` becomes
    `rowScope: (user) => ({ dealerIds: … })`. An option left as `actor` is a
    type error; where types are not checked it is ignored, and tenant-scoped
    lists come back empty.
  - `resolve: (actor) => ids(actor.metadata?.dealerIds)` becomes
    `resolve: ({ scope }) => ids(scope.dealerIds)`. A membership lookup by
    user id becomes `resolve: ({ actor }) => …`. Change every resolver, and
    check the ones TypeScript does not (plain JavaScript, `any`). Left as
    `(actor) => …`, one that reads `actor.id` gets `undefined`, and a lookup
    by an undefined id can match every membership and return every tenant.
  - `getActor(ctx)?.metadata?.dealerId` in your own hooks becomes
    `getRowScope(ctx).dealerId`, from `@concepta/rockets-core`.
  - A job or CLI entry point that set `metadata` on its own actor defines
    `RowScopeCtx` on its context instead.
  - An app that already attaches its own `RowScopeCtx` keeps working as long
    as it does not set `rowScope`. With both, every request fails.
- **SQLite examples, docs and tests run on `better-sqlite3` 12.** Concepta
  `8.0.0-alpha.16` accepts no other SQLite driver. To migrate, replace the
  `sqlite3` package with `better-sqlite3@12` and `type: 'sqlite'` with
  `type: 'better-sqlite3'`. Version 13 needs TypeORM 1.1.4. The driver is
  compiled per Node major, so reinstall after switching Node.

### Fixed

- `FirestoreRepository.updateWithPrecondition` now applies the same write
  scope, key check and soft-delete guard as `update`.
- Two overlapping writes to one versioned row no longer answer `500` on SQLite.
  They run one after the other: with the same `If-Match` one answers `200` and
  the other `409`, and without it both answer `200`.

### Removed

- `vitest.setup.preload-nest-core.mts`. It worked around
  `ERR_REQUIRE_CYCLE_MODULE` from a CommonJS `@nestjs/cqrs`; the pinned
  `12.0.0` is ESM, and the suites pass on 22.14.0 without the preload.

## [0.1.0-alpha.4] - 2026-12-29

Ships everything merged after `0.1.0-alpha.3`: three security fixes
(ACL grants without a guard, Firestore hooks, cookie CSRF) and the fixes
below. None of them is in the published `0.1.0-alpha.3` tarballs.

### Security

- **Disabling `accessControl.appGuard` no longer bypasses declared ACL
  grants (#143).** Grant metadata is inert unless a global authorization
  guard reads it. With `appGuard: false` and no replacement, planning and
  the bootstrap audit (`requireAclGuard`) now fail the boot instead of
  serving granted routes to every authenticated caller. A replacement
  `APP_GUARD` listed in `routePolicy.aclGuards` is accepted. **Breaking**
  for apps that relied on the bypass.
- **Firestore repositories run owner, tenant and write-stamp hooks
  (#142).** Firestore dynamic repositories were built without the
  upstream `HookResolverService`, so `OwnerStampHook`, `OwnerScopeHook`,
  `TenantStampHook` and `PathScopeHook` never ran: a caller could write
  another user's id and read or update every row. Direct
  `new FirestoreRepository(options, hookResolver)` callers must pass the
  resolver.
- **CSRF is enforced for the cookie that authenticated a write (#147).**
  `CsrfGuard` used to check only `@AuthSession()` routes, against the cookie
  its `sessionCookieName` named, so a cookie-authenticated write to an
  undecorated route needed no token. It now checks every state-changing
  request a cookie authenticated and binds the token to that cookie. A cookie
  adapter declares itself with `static readonly usesCookieCredential = true`
  and reports `cookie` on each success (`FirebaseSessionCookieAdapter` does).
  **Breaking:** an app with a declared cookie adapter fails the boot
  (`requireCsrf`) unless the built-in `CsrfGuard` runs globally after
  `AuthServerGuard`, and cookie writes through hand-registered guards answer
  `500`.

### Changed

- **Upgrade step for `@concepta/rockets-core`.** Install or pin its new
  required peer `@concepta/nestjs-core@8.0.0-alpha.12` in your application
  to avoid loading incompatible copies of Concepta core.
- **One user-metadata writer.** `UpsertUserMetadataHandler` (core) and
  `@concepta/rockets-auth`'s `USER_METADATA_REPOSITORY_TOKEN` binding
  both delegate to core's `UserMetadataRepository`, now exported from
  `@concepta/rockets-core`. Both drop the server-managed fields, pin the
  caller's `userId`, keep the existing row's primary key and forward
  `ctx` on every call. Top-level `undefined` is now stripped on create
  as well as on update; `null` is still written.

### Fixed

- **An operation's deadline covers the whole request (#148).** Request-scoped
  handler resolution and output validation ran outside `deadlineMs`, so a
  stalled provider or async validator held the response past it, and a handler
  could start after its request was cancelled. The deadline now covers
  resolution, dispatch and output validation; cancelled work never starts, and
  an async output refinement runs once.
- **Firestore `update`, `softDelete` and `restore` write only what changed
  (#145).** They wrote the caller's whole loaded entity back, so two readers
  editing different fields lost one edit. They now require the document to
  exist, and `lastUpdateTime` preconditions compare to the nanosecond. Details
  in the Firestore package changelog.
- **Storage sync prunes only inside `destinationPrefix` (#144).**
  `sync({ destinationPrefix, prune: true })` matched the raw string, so
  `'archive'` could delete an object named `archive` and siblings such as
  `archive-old/`. The prefix is now a directory, and an empty one is rejected
  before either store is listed.
- **`@concepta/rockets-auth` ships its default email templates (#149).** The
  default `fileName` paths pointed into `dist/`, and the tarball carried no
  `.hbs` file, so the OTP and invitation emails failed with `ENOENT` in an
  app installed from npm. The three templates now ship under `src/assets/`
  and the defaults point at them by absolute path, found from the package's
  own directory without a `require.resolve`, so an application bundled into
  a single file still boots. The OTP email also honours
  `settings.email.tokenUrlFormatter`, which was ignored. Details in the auth
  package changelog.

### Release verification

- `yarn release:consumer` now proves the ACL and Firestore fixes from the
  installed tarballs: the ACL guard opt-out fails the boot without a
  replacement and a registered replacement enforces requests; Firestore
  stamps writes and scopes reads and updates between two actors.
  `node scripts/verify-packed-consumer.mjs --published alpha --expect-version
  0.1.0-alpha.4` runs the same checks against the registry release after
  publishing and fails unless all seven installed packages resolve to that
  version.

### Documentation

- READMEs, guides and `SECURITY.md` name `0.1.0-alpha.4`. `CONTRIBUTING.md`
  describes the release as it is run today: `version:alpha` /
  `version:stable` do nothing since the version plan was removed,
  publishing needs an npm token for Yarn, and `latest` is moved to the
  newest alpha after each publish.

## [0.1.0-alpha.3] - 2026-09-23

### Changed

- **Authentication is asserted by default (issue #126).** Omitting
  `routePolicy` used to mean "check nothing", so an app that forgot its
  guard and an app that never wanted one booted identically. Core now
  merges `{ requireAuthGuard: true }` under whatever policy you pass —
  including `{}`. An app with no recognised authentication guard fails
  to boot. Opt out with `{ requireAuthGuard: false }`, which is
  greppable. Per-route `requireAuth` (audit every `@AuthPublic()`) stays
  opt-in; integrations still contribute their guard classes so
  `defineRocketsAuth` is recognised without copying route ids.

### Fixed

- **A hook's return value was discarded unless you wrote it as a
  function (issue #135).** Upstream merges a hook's result as
  `Object.assign(fresh, hookResult, originalPayload)` — the ORIGINAL is
  applied last, so it wins every field it already carries. A hook that
  returned a new object lost exactly the corrections it was written to
  make on a client-supplied field (a trimmed name, a sanitised price),
  while a field the payload did not carry survived. `defineHook` carried
  a private work-around; a hand-written `@EntityHook` class carried
  nothing, so the shape the README documents silently did nothing.
  `@EntityHook()` now owns the merge-back, at the one seam both
  authoring styles pass through. Mutating in place still works,
  returning a new object now works, and a partial return cannot drop a
  column. Seven `after*` channels had the same defect and the same fix —
  an `afterCreate` that reshaped the created row for the response was
  discarded too. `entity-hook-merge-back-parity.spec.ts` derives the
  channel list from upstream's real membrane behaviour, so an upstream
  change fails a test instead of quietly un-fixing a channel. The
  README's two wrong statements are corrected: the write `after*`
  channels do NOT use their return value as-is, and an `afterFind` that
  drops rows does not merely get them back — the merge is index-wise, so
  returning 2 of 3 rows yields a duplicated row. No generated route is
  affected; the CRUD list route reads through `findAndCount`.

- **A gate could pass on a dependency that was not installed (issue
  #128).** A `node_modules` directory above the repository satisfies
  Node's resolution for packages this repository never installed, so
  build, lint, typecheck, the full suites and the packed-consumer gate
  all passed after removing two dependencies that are load-bearing.
  `yarn check:governance` now fails when a declared runtime dependency
  is not installed inside the repository.

- **Hook channel parity watched the wrong artifact (issue #136).**
  `entity-hook-channel-parity.spec.ts` compared upstream to
  `PassthroughEntityHookBase.prototype`, so adding a passthrough method
  without the `LIFECYCLE_DECORATORS` map entry stayed green while the
  hook never fired. The suite now asserts set-equality across the
  decorator map, `EntityHookFns`, and the passthrough base.
  `@EntityHook()` throws on a lifecycle-shaped method with no decorator
  instead of silently skipping it. The replace-stamp e2e asserts the
  out-of-range tenant PUT is not `200` instead of treating a missing
  `tenantId` as success.

- **`find`, `count`, `upsert` and `createMany` had no hook channel.** The
  same shape as the `replace` bug below, found in the same audit: upstream
  runs a permeator channel for each of these contract methods, and the
  Rockets hook surface exposed none of them. So a service calling
  `repository.find({ ctx })` came back unscoped while the generated list
  route beside it was filtered — the fail-open the docs had to warn about —
  and a hand-written `upsert` / `createMany` wrote rows with no owner or
  tenant stamped. `beforeFind`, `beforeCount`, `beforeUpsert` and
  `beforeCreateMany` (with their `after*` counterparts) are now part of the
  lifecycle, `OwnerScopeHook` / `TenantScopeHook` / `PathScopeHook` filter
  the two read channels, and `OwnerStampHook` / `TenantStampHook` stamp the
  two write ones. Reach has one precondition, and it is the same one the
  hook resolver has always had: the `ctx` you forward carries the hook list
  of the resource it came from, so these channels fire for calls on THAT
  entity's repository — from its own hook, or from a custom handler for it.
  A call into a different entity's repository inherits the caller's hook
  list, not the callee's, and a call that omits `ctx` runs with every hook
  disabled — the deliberate escape hatch, not a gap.
  `beforeDeleteMany` is left out on purpose: its payload is rows already
  fetched, so scoping belongs to the fetch that produced them.

- **`replace` could reassign an owner or a tenant.** `OwnerStampHook` and
  `TenantStampHook` covered `beforeCreate` and `beforeUpdate`, and the hook
  base exposed no `beforeReplace` channel at all — upstream has one, Rockets
  did not surface it. A resource that opted into `replace` and listed the
  column in its replace schema therefore let a caller hand their row to
  someone else: `PUT /pets/:id` with `{ userId: <other> }` answered `200`
  and the row changed hands. Found by probing every generated operation with
  two users, not by reading. The channel is now part of the hook surface
  (`beforeReplace` / `afterReplace`, including `defineHook`), both stamp
  hooks cover it, and an e2e pins the behaviour for owner and tenant.
  Narrow by construction — `replace` is not a default operation and the zod
  layer never puts an owner column in an input projection — but the tenant
  hook's own documentation claimed `replace` coverage it did not have.

## [0.1.0-alpha.2] - 2026-09-17

### Added

- **`yarn docs:check` — README examples are compiled and booted, not
  trusted.** A consumer installs from npm and never opens `src/`, so a
  snippet naming a symbol that does not exist, or importing a file the
  README never shows, is a broken install with nothing to catch it. The
  gate extracts every fenced `ts` block whose first line is a path comment
  (`// src/app.module.ts`), writes the document's blocks as a project,
  type-checks it against the built packages, **starts the Nest application
  and sends it requests** — which is what caught that a bare
  `defineResource({ entity })` type-checks and then aborts the boot,
  because a generated CRUD body with no schema reaches no validation pipe.
  The probe runs the documented `bootstrap` export from `src/main.ts` —
  not the module alone — so seeding and Swagger mounting are covered, and
  it posts a body built from the app's own create schema before reading,
  because an entity that disagrees with its response schema only 500s once
  a row exists; the created row is then read back through the item routes.
  Probes run with the environment the document's own run step sets and sign
  a token with it, so a global guard does not hide every documented route —
  and a secret the gate invented would have passed routes that answer 401 to
  every reader. A request that stops at a guard, and a read after a write
  that collection rejected, are reported as unexercised instead of counted
  as proof. A document that serves documented routes where not one request
  reached a handler fails; one with no HTTP surface at all is reported.
  It also fails when an example imports a package the document's install
  commands never add, when a package README carries no complete file, and
  when its examples never reach a Nest module. `CONFIGURATION.md` and the
  example READMEs are scanned but hold only fragments today, so they are
  not yet verified. It runs inside `lint:all`, so CI covers it.

### Changed

- **Five guides, each one executed by the gate.** `guides/` covers starting
  a new project, a JWKS/OIDC adapter (Entra ID, Auth0, Keycloak),
  multi-tenant scoping end to end, unrestricted admin access on the same
  route, and database row-level security. Every TypeScript file in them is
  type-checked, booted and probed by `yarn docs:check`, which is how two
  defects in the guides themselves were caught before they shipped: reading
  `ctx.actor` instead of `getActor(ctx)` (the actor is an overlay, so the
  plain field is always undefined), and replacing a hook's `where` instead
  of combining it with `Where.and` (which silently drops the caller's own
  filters). `CONFIGURATION.md` gained a table of contents, and its `5a`/`5b`
  sections moved back into numerical order — the headings are unchanged, so
  every existing anchor still resolves.

- **The nested-resource example taught an API that does not exist.** The
  root README declared a sub-resource standalone with `parent`,
  `parentParam` and `parentFk` — none of which exist on
  `RocketsSubResourceInput`, and `defineSubResource()` is not standalone: it
  belongs in the parent's `subResources` map, keyed by a relation property
  of the parent entity. The real shape is now a compiled example in the core
  README, and the gate probes `/pets/:petId/tags` with the row its create
  step wrote.

- **Package READMEs are self-contained.** Every minimal example used to
  import files it never showed (`./pet.entity`,
  `./user/user-metadata.schema`, `./analytics-event.entity`, …), so no
  reader could follow one without opening the repository. The missing files
  are now part of the examples, the bootstrap snippets no longer use
  top-level `await` in a CommonJS file, and cross-repository links resolve
  from the npm package page instead of pointing at paths that are not in the
  tarball.

## [0.1.0-alpha.1] - 2026-09-16

### Versioning

- **The published line starts at `0.1.0-alpha.1`.** The manifests carried
  `1.0.0-alpha.8` since #41, set so the release gates had a real version to
  run against; nothing in that line was ever published (npm has only
  `0.0.1-dev.0`). `1.0.0-alpha` claims a 1.0 API is close, and breaking
  changes still land between alphas — `0.x` is what says that honestly, and
  it still sorts above the published `0.0.1-dev.0`. The retained Yarn
  version plan that scheduled a `major` bump was dropped with it.

### Added

- **`TrxCtx`, `TransactionInterface` and `TransactionContextInterface` are
  re-exported from `@concepta/rockets-core`.** Reaching the driver's
  transaction client (a `SET LOCAL` for row-level security, say) goes
  through the overlay, and the documented path otherwise named
  `@concepta/nestjs-repository` — a package consumers do not install. Same
  reason the `Where*` clause types and `OptimisticLockException` are
  re-exported.

- **`actor.metadata` on `RocketsCoreModule` / `RocketsModule` (#119).**
  The core README told apps to put tenant ids in `Actor.metadata` from a
  token claim, but the actor overlay only ever copied the user id, so a
  `TenantScopeHook` resolver never saw the claim and scoped lists came back
  empty. The option maps the authenticated user into `Actor.metadata` on
  every authenticated request — for the route and for the parent lookup a
  sub-resource guard runs, so twice on such routes; keep it a cheap, pure
  mapping. Without it the actor still carries only the id. HTTP requests
  only: a job or CLI entry point that defines its own actor sets
  `metadata` there.

- **`operationResource` request deadline and disconnect signal (issue
  #78).** Every operation now carries `ctx.signal: AbortSignal`, exposed
  via an optional `deadlineMs` on the operation descriptor. Elapsing the
  deadline aborts the signal and resolves `504 Gateway Timeout`; a client
  disconnecting before the handler settles aborts it too, though nothing
  is written back since the socket is already gone, and it is never
  surfaced as an application error (no 5xx, no error log). A handler passes
  `ctx.signal` through to whatever does the actual waiting to stop wasted
  work; one that never reads it keeps running in the background after the
  timeout response is sent — the deadline bounds what the CLIENT waits
  for, not the work itself. Scoped to `operationResource` in this pass;
  CRUD command handlers have the same gap and are not covered. See
  `CONFIGURATION.md` §6f. **Type-level breaking change:** `OperationContext`
  gained a required `signal` field — a hand-constructed context (e.g. a
  unit test mocking one instead of reading it from a route) needs to add
  it; the framework-constructed context every route receives already does.
  `op.sse()` takes no `deadlineMs` and its `ctx.signal` is inert: the
  handler returns its Observable before the guard is torn down, so an SSE
  client going away is observed through the Observable's own
  unsubscription instead; a hand-built descriptor that sets both now
  fails at definition time rather than silently never firing.
  `deadlineMs` must be finite and greater than zero (`0` would time out
  every async handler, since `setTimeout` clamps it to 1ms), and it
  cannot be combined with `transactional: true`: the deadline settles the
  response — and therefore the transaction — while the handler is still
  writing, leaving its later repository calls outside any transaction.
  For the same reason a client disconnect does not short-circuit a
  transactional operation: `ctx.signal` fires, but the route runs to
  completion instead of committing half a unit of work. The 504 body
  names neither the controller nor the budget (it reaches anonymous
  callers on a `public` operation), carries `errorCode:
  HTTP_GATEWAY_TIMEOUT`, and is logged at `warn` rather than as an
  unhandled 5xx with a stack.

- **Provider-neutral object storage package.** Added
  `@concepta/rockets-storage` with a framework-neutral driver/client contract,
  named NestJS stores, streaming and explicitly bounded reads, structured
  signed transfers, normalized errors, exact conditional-operation
  capabilities, hardened Files SDK filesystem/S3 wrappers, runtime provider
  selection,
  an in-memory test driver, and reusable provider conformance cases. The
  package implements issue #106 and complements issue #86 without adding
  multipart parsing or provider SDK dependencies to `rockets-core`.
  `examples/sample-server` consumes it for real, in two shapes: pet photos
  (small uploads, a signed-download capability gate, owner-scoped keys) and
  pet documents (two named stores, streamed reads, byte ranges, bulk
  delete, and cross-store archival). Building those surfaced the
  `typesVersions` gap and the web/Node stream interop gap below.
  Signed downloads fail closed: `signDownload` rejects a requested
  `expiresIn` with `NOT_SUPPORTED` unless the store advertises
  `signedDownloadPolicy.expiresIn`, instead of minting a URL that ignores it.
  Whether a signed URL honors the requested expiry is a per-provider detail
  no capability can infer, so **only the S3 adapter advertises the guarantee
  today** — every other provider (GCS, Azure, R2 and other S3-compatible
  endpoints via the runtime provider entry point, the filesystem driver,
  third-party drivers) now rejects `expiresIn` until its adapter declares it;
  `signDownload` without `expiresIn` is unaffected. This closes the case
  where an S3 store configured with `publicBaseUrl` reported
  `expiresIn: false` and still returned a permanent public URL for a private
  object. An expiry outside the positive-integer range, or above the
  applicable ceiling — the lower of the provider-enforced
  `signedDownload.maxExpiresIn` and the new adapter-declared
  `signedDownloadPolicy.maxExpiresIn` (AWS SigV4's 7 days, which the provider
  documents but does not enforce) — fails with `INVALID_ARGUMENT`. Omitting
  `expiresIn` falls back to the provider default, which the package now
  documents rather than sets.
  `StorageError` raised by a driver now names its `store`, `operation`, and
  `key` — drivers sanitize those fields out on purpose and the client fills
  them back in. `sync()` refuses an implicit `compare: 'etag'` across two
  different drivers, since ETags are opaque per-driver tokens that can never
  match and would re-upload every object on every run.

- **Background job dispatch port (issue #53).**
  `JobDispatchServiceInterface` (`enqueue` / `claim` / `heartbeat` /
  `complete` / `fail`) under `JOB_DISPATCH_SERVICE_TOKEN` — named tasks
  with dedupe (a repeat `enqueue` under the same `dedupeKey` while a job
  is still active returns the existing job instead of a new one),
  lease-based claiming, and at-least-once delivery (an expired lease
  makes a job claimable again with `attempt` incremented, so a crashed
  worker's job gets redelivered). `InProcessJobDispatchService` ships as
  the in-memory reference adapter for tests/samples; no queue vendor is
  a core dependency, matching the storage-SDK-free rule for the file
  upload seam. Common shape: an `operationResource` write op enqueues
  and returns `202` + job id immediately, a worker calls
  `claim`/`heartbeat`/`complete` separately. See `CONFIGURATION.md` §6d.

- **Idempotency keys and inbound webhook signature verification (issue
  #59).** `IdempotencyStoreInterface` (`get`/`set`) under
  `IDEMPOTENCY_STORE_TOKEN` plus `hashIdempotentRequest` (a
  key-order-stable hash used to detect a reused idempotency key with a
  DIFFERENT request body — a client error, not a replay).
  `InMemoryIdempotencyStore` ships as the reference adapter. No new
  `operationResource` option: a handler CLASS checks the store before
  doing the real work and replays the cached result on a match, the
  same documented-pattern shape as the file upload seam.
  `verifyWebhookSignature` is a timing-safe HMAC compare
  (`crypto.timingSafeEqual`) against the RAW request body — read via
  Nest's own `rawBody: true` app option, since a parsed-then-reserialized
  JSON body is not guaranteed byte-identical to what a provider signed.
  `createWebhookSignatureVerifier` binds the secret once and validates
  it EAGERLY, so it belongs in a provider factory: an unset
  `WEBHOOK_SECRET` or a misspelled algorithm then fails the boot instead
  of 401-ing every legitimate delivery in production.
  The documented idempotency pattern scopes the store key by the
  authenticated principal (`` `${userId}:${key}` ``) and replays the
  STORED status, not the operation's declared one. The store is
  documented as at-least-once: `get`/`set` has no atomic reserve, so
  concurrent first-writers under one key both run (7 of 20 measured) —
  it de-duplicates sequential retries, and an atomic reserve on the port
  remains an open design question.
  See `CONFIGURATION.md` §6e.

- **`TenantScopeHook` — fail-closed row scoping by resolved tenant set
  (issue #69).** Complements `acl` (#51): `acl` decides which actions an
  actor may perform, this decides which rows. `TenantScopeHook.for(entity,
  { tenantKey, resolve })` scopes `list`/`read`/`update`/`delete` to rows
  whose `tenantKey` is in `resolve(actor)`'s result — and, unlike
  `OwnerScopeHook` (which deliberately no-ops with no actor, reasoning an
  unauthenticated request on a protected route already failed upstream),
  this is fail-closed on purpose: no actor, or a `resolve` returning `[]`,
  both produce a WHERE clause matching nothing, never an unfiltered
  query — the fail-open gap the issue exists to close. A row outside the
  resolved set 404s (never found by the query), not 403. The empty-set
  case is a `Where.isNull(tenantKey)` AND `Where.notNull(tenantKey)`
  contradiction rather than `Where.in(tenantKey, [])` — several SQL
  engines, TypeORM's own `In([])` historically included, do not reliably
  treat an empty IN-list as "match nothing." See `CONFIGURATION.md` §5b.

  `TenantScopeHook` rewrites `where` clauses and nothing else, so it does
  NOT constrain the tenant column on writes: `POST` issues no `find` at
  all, and `PATCH`/`PUT` scope the lookup but never inspect the update
  payload — a body carrying another tenant's id moves the row out of the
  actor's tenant. An earlier revision of this entry (and of
  `CONFIGURATION.md` §5b) told readers to close that by stamping "the same
  way `OwnerStampHook` stamps ownership." That advice was **wrong**:
  `OwnerStampHook` stamps `actor.id`, and an actor's user id is not one of
  their tenant ids, so following it writes the wrong value into the column.

- **`TenantStampHook` — the write-side half of tenant scoping.**
  `TenantStampHook.for(entity, { tenantKey, resolve })` enforces the same
  resolved set on `beforeCreate`/`beforeUpdate`. A payload value inside
  the set passes; a value outside it is **rejected with `403`, never
  silently rewritten** (the opposite of `OwnerStampHook`, deliberately —
  there is one legal owner id but there can be several legal tenant ids,
  so silently picking one would persist the row somewhere the caller never
  asked for). An omitted value is stamped on `create` when the actor
  resolves to exactly one tenant, `403`s when they resolve to none, and
  `400`s as ambiguous when they resolve to several; on `update` it is left
  absent, since the scoped `findOne` already proved the row is in range.
  Pass the SAME resolver to both hooks. Like `OwnerStampHook`, the 4xx
  statuses require `RocketsCoreExceptionsFilter` to be registered — the
  upstream membrane wraps hook throws in `RepositoryQueryException`, and
  without the filter the (still-rejected) write reports `500`.

- **`op.sse()` — Server-Sent Events on `operationResource` (issue #52,
  v1).** A new builder alongside `op.read`/`op.write`/`op.delete`: same
  resource, same auth/`public`/`acl`, same query-param validation, but
  the handler returns an `Observable<MessageEvent>` and there is no
  `output` to declare — the response body IS the stream. One
  `responseMode` seam in the generated controller applies Nest's native
  `@Sse()` instead of `@Get()` and skips the JSON output-DTO step;
  everything upstream (guards, ACL, input validation) is the exact same
  pipeline every other operation runs — a throw there happens before the
  SSE response controller is reached, so no headers are sent and the
  client gets an ordinary JSON error. That ordering is a property of
  Nest's router, not of a test; the e2e covering it (an unauthenticated
  request getting a `401` with no `text/event-stream` response) is a
  regression net over this seam, not an independent proof that the
  handler never runs. Neither `output` nor `transactional` is exposed on
  this builder — a never-completing connection is not something to hold
  a database transaction open across. **Every** generated operation now
  has its registered route metadata read back after all decorators have
  run and compared against the declared `method`/`path`, throwing at
  definition time when they disagree; SSE adds its own rules on top
  (`GET`-only, no `output` DTO, no `Transactional()` — on the operation
  or the resource — and no `@Sse()` smuggled onto a JSON op). Without
  that read-back, `decorators: [Post('x')]` won the `METHOD_METADATA`
  slot (`applyDecorators` runs in order, last write wins) and produced a
  POST route still in SSE response mode, while `decorators: [Get('b')]`
  moved only the path — both invisible to the duplicate-route and
  planner collision checks, which read the declared values. A mid-stream
  failure is masked the way `RocketsCoreExceptionsFilter` masks a 5xx
  JSON body, over the same **unwrapped** exception (the filter's chain
  walkers are now exported and shared, so a hook's `403` wrapped in a
  `RepositoryQueryException` is still a `403` and not a masked `500`):
  `HttpException` and `safeMessage` text pass through, anything else
  becomes `Internal Server Error` with the real error logged
  server-side. This is needed because once headers are committed Nest
  writes `err.message` straight to the wire and never reaches that
  filter. HTTP Range/partial-content support
  (the rest of issue #52) needs genuinely new plumbing with no precedent
  in this codebase and is a deliberate follow-up, not part of this PR
  (issue #101). See `CONFIGURATION.md` §6c.

- **Pinned OpenAPI contract export (issue #54).** Both example apps now commit
  a `contract.json` — the exact OpenAPI document each one serves — with an e2e
  spec (`test/openapi-contract-export.e2e-spec.ts`) that regenerates it under
  `CONTRACT_UPDATE=1` and otherwise diffs it byte-for-byte, so an unintended
  wire-contract change fails on the PR instead of shipping silently.
  `examples/sample-server` covers the zod half of the acceptance criteria
  (`zodResource` CRUD, `zodSubResource`, `operationResource` ops);
  `examples/sample-server-auth` covers the class-based `defineResource` +
  built-in auth surface. Regenerate with `yarn sample:contract:export` /
  `yarn sample-auth:contract:export`, verify with the matching
  `contract:check` scripts — each builds the workspace and the example first,
  so a contract can't be pinned from stale `dist`. No new CI workflow was
  needed: `release-readiness.yml`'s `release-gates` job already runs
  `samples:test:e2e` on every PR, so drift is visible before merge (that job
  is not a GitHub *required* status check — `main` has no branch protection —
  so it reports rather than blocks). The artifact is serialized with canonical
  (sorted) key order: `SwaggerModule`'s property-assignment order is not
  stable across toolchains (an enum query parameter emits `{"type","enum"}`
  under vitest/swc and `{"enum","type"}` under ts-node/tsc), so a raw
  `JSON.stringify` pin would report drift on an unchanged API. See
  `CONFIGURATION.md` §6b.

- **`SwaggerUiService.createDocument(app, documentOptions?)`.** Builds the
  OpenAPI document without mounting the UI, and `setup()` now routes through
  it — so an exported contract artifact is the served document by
  construction. Each example app wraps its real document-building steps
  (`extraModels`, the PATCH `/me` patch, nestjs-zod `cleanupOpenApiDoc`) in a
  single `src/swagger/create-openapi-document.ts` helper that `main.ts` and
  the contract specs share, instead of each re-deriving the bootstrap.

- **Per-route rate limiting (issue #56).** `@RateLimit({ limit, windowMs })`
  marks a route; `RateLimitGuard` enforces it — a route without the
  decorator is untouched. Allowed requests get `X-RateLimit-Limit` /
  `X-RateLimit-Remaining` headers; over-limit requests get `429` with
  `Retry-After`; a broken store fails **closed** (`503`), never lets a
  request through unlimited. Ships one reference adapter,
  `InMemoryRateLimitStore` (single-process — a real multi-instance
  deployment needs a shared backend behind `RateLimitStoreInterface`).
  `CONFIGURATION.md` §7c documents that shared-backend store and why
  the obvious read-increment-write counter row is wrong *through the
  base contract*: it loses concurrent increments, and holding a
  transaction per request instead makes overlapping requests collide
  rather than merely queue (on alpha.12; they queue since
  `8.0.0-alpha.13`). The documented store appends one row per
  attempt and derives the attempt's rank from its own generated id —
  no raw SQL and no ORM-specific primitive. It is covered by an e2e
  that fires 10 concurrent requests at a `limit: 2` route on real
  SQLite and asserts exactly 2x`200`, 8x`429`, zero `503` and 10
  persisted attempt rows, plus a window-refill test so a store that
  banned a key permanently could not pass.

  §7c states the shape's limits rather than implying it is universal:
  exactness follows from single-writer commit ordering (SQLite), while
  a pooled Postgres/MySQL can over-admit by the in-flight concurrency;
  the rank needs monotonic comparable generated ids, so it is wrong on
  the Firestore adapter's `randomUUID()` keys (use that adapter's
  native `increment()` there); the `COUNT` is O(rows in window) and
  every rejected request still commits a row, so a route facing real
  hostile volume belongs on Redis. Aligned fixed windows admit up to
  `2 x limit` across a boundary and are sensitive to clock skew.

  §7c also now documents global-guard ordering (a guard registered
  ahead of `RateLimitGuard` hides its rejections from the limiter) and
  the `trust proxy` requirement behind the default `ip:METHOD:route`
  key.

- **Session-cookie auth, CSRF, and the ternary route policy (issue
  #58).** `AuthSession()` marks a route session-cookie authenticated —
  the third leg alongside `AuthPublic()` ("public") and no decorator
  ("internal"). `CsrfGuard` enforces the CSRF double-submit check
  (`x-csrf-token` header must equal `HMAC(secret, sessionCookieValue)`)
  on `POST`/`PUT`/`PATCH`/`DELETE` to `@AuthSession()` routes; it
  no-ops on every other route, so a bearer-only app that registers it
  anyway sees no behavior change. `generateCsrfToken` /
  `verifyCsrfToken` (timing-safe) and `parseCookies` / `extractCookie`
  are the supporting primitives. `RouteAuditEntry` gained
  `sessionAuth: boolean`, and the route policy gained **`requireCsrf`**,
  which fails the boot when a `@AuthSession()` route exists and no CSRF
  guard is registered (`CsrfGuard` by identity, or a class named in the
  new `routePolicy.csrfGuards`) — without it the decorator is inert
  metadata and an app can mark every session route while enforcing
  nothing. Declaring `AuthPublic` and `AuthSession` on the same handler
  throws at route-audit collection time — a public route has no session
  to protect — but note both that check and `requireCsrf` run only when
  the app declares a `routePolicy`; the audit is not collected
  otherwise. `@concepta/rockets-adapter-firebase`
  gained the session-cookie capability the field report (#46) found
  missing: `FirebaseSessionCookieAdapter` (the session counterpart to
  `FirebaseAuthAdapter`, coexisting in the same `auth` chain) and
  `FirebaseSessionCookieVerifierInterface` (`verifySessionCookie` /
  `createSessionCookie`) as a SEPARATE interface from the bearer-only
  `FirebaseTokenVerifierInterface`, so an existing bearer-only custom
  verifier does not break at compile time. See `CONFIGURATION.md` §7c.

  **Security review follow-ups, folded into the same change (all with
  falsifying tests — each fix was reverted to confirm its test goes red):**

  - `FirebaseSessionCookieAdapter` now forwards `checkRevoked` to
    `verifySessionCookie`, and `sessionCookie.checkRevoked` **defaults
    to `true`** — deliberately unlike the bearer `checkRevoked`
    (`false`). It previously passed no options, so the underlying
    firebase-admin revocation lookup never ran and a revoked session
    cookie — or a disabled user's — kept working for its full 14-day
    lifetime. `auth/user-disabled` now maps to
    `FirebaseSessionCookieRevokedException` alongside
    `auth/session-cookie-revoked`.
  - `verifyCsrfToken` rejects anything that is not exactly 64 hex
    characters before decoding. `Buffer.from(s, 'hex')` truncates at
    the first non-hex character rather than throwing, so a valid token
    with arbitrary garbage appended decoded to the expected bytes and
    verified as valid — a token the function had never minted. The
    unreachable `try/catch` it relied on is gone.
  - `CsrfGuard` validates `secret` and `sessionCookieName` in its
    constructor, so a misconfigured deployment fails at boot rather
    than on the first protected request (`undefined`) or never at all
    (`''`, a legal HMAC key that produces a forgeable token). As part
    of that guard's initial shape, `secret` must be a non-empty string
    of at least 32 characters — the exported
    `MIN_CSRF_SECRET_LENGTH` floor; generate one with
    `openssl rand -hex 32`. (`CsrfGuard` is introduced by this same
    unreleased entry, so this is the contract it ships with, not a
    change to a released one.)
  - `CsrfGuard` lower-cases `headerName` before reading it. Node
    lower-cases every inbound header name, so the conventional
    `headerName: 'X-CSRF-Token'` matched nothing and rejected every
    state-changing session request — a guaranteed outage that failed
    closed and so never looked like a bug.
  - `parseCookies` resolves duplicate cookie names **first-wins**,
    matching the `cookie` npm package and the rest of the Node
    ecosystem; it was last-wins. An attacker able to plant a second
    `__session` cookie (sibling-subdomain cookie tossing, a
    path-scoped cookie) could make this parser and any other
    cookie-reading layer in the same app disagree about who is
    authenticated. The cookie map is also null-prototype now, so a
    cookie named `toString` or `__proto__` is data like any other.

- **`strictInput` on zodResource body operations (issue #79).** Opt-in
  per-op flag that rejects unknown **top-level** JSON keys with `400`
  naming the offending keys, instead of the default silent stripping
  (nested objects still strip — zod's `.strict()` does not recurse). It
  applies to whichever input schema is in effect — the derived create /
  update projection or an `input` override. Fields the projection
  excludes (`id`, timestamps, `version`, owner columns) are rejected
  under strict, so read-modify-write clients must strip server-owned
  keys. With `nestjs-zod`'s `cleanupOpenApiDoc` applied to the document,
  the schema gains `additionalProperties: false`. Declaring the flag on
  an operation with no request body fails at definition time.

- **Structured `details` and typed `request` on the error serializer
  context (issue #55 residuals).** Validation `400`s minted by Rockets
  now hand the serializer `details: [{ path, message }]` — path as an
  array of segments, one entry per unrecognized strict key — and every
  error passing through `RocketsCoreExceptionsFilter` hands it `request`
  in the same typed shape operation handlers receive, so a correlation
  id in the body no longer requires forking the filter (serializers
  return a body only — response headers such as `Retry-After` remain
  out of reach until a response seam exists). Details ride
  the exception under a symbol, never the response payload — an app
  without the filter sees the unchanged Nest body (pinned by a test).
  The default envelope body is byte-shape unchanged;
  `detailedErrorSerializer` is the one-line opt-in that appends
  `details`. `400`s minted by the upstream class-validator pipe carry
  messages only — the one limit, stated rather than papered over. Reach
  is per APP, not per package: any app that registers
  `RocketsCoreExceptionsFilter` gets the seam, `@concepta/rockets-auth`
  apps included (`examples/sample-server-auth` already does, via
  `@concepta/rockets`' `ExceptionsFilter` re-export).

- **Schema DTOs survive class-validator whitelist pipes (issue #83).**
  Three pieces. `StandardSchemaDtoValidationPipe` now recognises any
  class carrying a Standard Schema as its static `schema` — bare
  `nestjs-zod` DTOs included, not only Rockets-branded ones.
  `allowStandardSchemaKeys(dto)` stamps `@Allow()` per declared key so a
  schema DTO survives ANY `ValidationPipe({ whitelist: true })` (Rockets'
  own `compileDtoClass` output ships stamped). And
  `StandardSchemaAwareValidationPipe` is Nest's `ValidationPipe` that
  VALIDATES schema-carrying metatypes with their own schema instead of
  emptying them to `{}` — standalone-safe (register exactly one schema
  validator per route: pairing double-parses, and a transforming schema
  is not idempotent), forwarding `transform` / `errorHttpStatusCode` so
  both DTO kinds fail alike, and rejecting loudly the ambiguous
  both-schema-and-constraints shape. The
  trap itself is pinned by a test: unstamped DTO + plain whitelist pipe
  still yields `{}`, so the docs' claim about the hazard stays honest.
  One predicate defines carrier recognition (`getCarriedStandardSchema`),
  imported everywhere directly — the tolerant same-named alias in
  `common/utils` is gone. Behaviour note for existing consumers:
  generated zod DTOs previously carried zero class-validator metadata,
  so a pipe with `forbidUnknownValues` rejected them outright; stamped,
  they are now accepted. The stamp is SURVIVAL, not validation — the
  body is only checked when a schema pipe (`StandardSchemaModule` or
  the aware pipe) is registered; without one, a route that used to 400
  on these DTOs now accepts the raw body. A visible change either way.

- **Route policy audit (`routePolicy`).** `RocketsCoreModule.forRoot`
  accepts `routePolicy: { requireAuth, requireAcl, requireAclQuery, allow,
  allowControllers }`, checked at bootstrap over every discovered
  controller — generated CRUD, operation and module resources, hand-built
  configs, and controllers owned by other packages. A violation fails the
  boot and lists every offending route at once. Closes the coverage gap
  `planAccessControl` documents: the planner only sees what it generates
  and runs before controllers exist, so a hand-written `AccessControlGrant`
  in a bundle's `decorators: []` is invisible to it. Without a policy
  nothing is registered; with one, `RouteAuditService.audit()` returns the
  full table for a CI artifact. A route is `guarded` only when a global
  guard RECOGNISED as authentication is present — `AuthServerGuard`, or
  classes listed in `routePolicy.authGuards`; resolved instances are read
  from `ApplicationConfig`, so a guard factory resolving to `null` (as
  upstream access-control registers under `appGuard: false`) and
  request-scoped guards are classified correctly, and an app whose only
  global guard authenticates nothing cannot be reported as protected.
  Forwarded through `RocketsModule.forRoot({ routePolicy })`.

- **`operationResource` / `defineOperationResource` (issues #43 / #50).** Typed
  non-CRUD HTTP endpoints beside CRUD: Zod `input`/`output` → DTO + OpenAPI,
  generated Nest controller, auth/`public`, optional `transactional`, function
  or injectable `handle` handlers. Authoring: callback `operations(op)` with
  `op.read` / `op.write` / `op.delete`; path defaults to the operation key;
  `output` required (schema or `false`); optional resource-level `params` zod;
  cross-resource `METHOD+path` collisions fail in `buildAppRegistrationPlan`.
  See `CONFIGURATION.md` §6a and `examples/sample-server` `petTransferFeature`.
- **First-class access control on resources and operations (issue #51).**
  `defineResource`, `zodResource` and `operationResource` accept
  `acl: { resource, query }`, and each operation accepts `acl` to override
  the action or opt out with `false`. The framework materialises the
  upstream `AccessControlGrant` / `AccessControlQuery` decorators, and
  collects every `acl.query` service into
  `AccessControlModule.forRoot({ queryServices })` — the module the
  upstream guard strict-resolves from, so a declared service can no
  longer 500 at request time because nobody registered it.

  This closes a real hole rather than adding sugar: upstream's
  check-access handler returns `true` for any route with no grant
  metadata, so a forgotten decorator is an authenticated-but-open route
  that no test notices. `accessControl.enforceGrants: true` turns that
  into a boot failure — **for the routes the planner generates**: CRUD
  bundles (sub-resources included) and operation resources.
  `defineModuleResource` controllers, hand-built resource configs and
  controllers owned by other packages (`MeController`, the
  rockets-server-auth controllers) are never seen by the planner, so a
  passing boot is not a statement about them. It is opt-in because a
  hand-written `AccessControl*` entry in a bundle's `decorators` cannot
  be detected at plan time — the CRUD controller is built downstream, so
  the metadata does not exist yet. Both limits, and the reason `acl` and
  manual grant decorators are mutually exclusive rather than merged, are
  in `CONFIGURATION.md` §5a.

  The `CanAccess` service is stamped per ROUTE, never on the controller.
  Upstream merges query metadata across class and handler and breaks on
  the first service returning `true`, class-level first — so a
  class-level default plus a method-level override is an OR in which the
  permissive service wins, and an operation could never tighten. One
  entry per route is what makes `acl: { action, query }` an override.

  A non-CRUD write must name its action: `POST /pets/:id/transfer` is an
  update, not a create, so `op.write` has no default and throws without
  one. `public: true` together with a grant also throws — a public route
  has no user to resolve roles from, so the grant could only ever 403.
  Sub-resources do not inherit the parent's `acl.resource`; they declare
  their own. Rules stay app-owned — this wires decorators and
  registrations, it does not generate `acRules` or decide possession.

  **Type-level breaking change:** `CrudResource` and `OperationResource`
  gained a required `acl` field. Bundles built by `defineResource` /
  `defineSubResource` / `defineOperationResource` are unaffected; a
  hand-constructed bundle object must add it.
- **Per-operation `input` / `output` on `zodResource` / `zodSubResource`
  (issue #57).** The zod path had a single schema-derived projection, so
  an app chose between controlled projection and automatic OpenAPI. Each
  CRUD operation now takes its own `input` / `output` **schema**, compiled
  through the same pipeline as the derived DTOs (Standard Schema
  validation + named OpenAPI components `<Name><Op>InputDto` /
  `<Name><Op>OutputDto`). Overrides replace the projection rather than
  merging with it. `input` on an operation with no request body, and
  `output` on a `delete`/`restore` that answers `204`, throw at definition
  time instead of being dropped on the wire. Documented in the core
  README (Zod-first resources → "Per-operation `input` / `output`").
- **Pluggable error envelope (issue #55).** `RocketsCoreExceptionsFilter`
  hardcoded `{ statusCode, errorCode, message, timestamp }` and kept its
  unwrap helpers private, so an app with its own envelope re-implemented
  the whole filter — and had to preserve the `context.originalError`
  chain while doing it, because missing it turns every hook `409` into a
  `500`. The body shape is now a strategy:
  `RocketsErrorSerializerInterface`, passed as the filter's second
  constructor argument or provided under
  `ROCKETS_ERROR_SERIALIZER_TOKEN` when the filter is registered through
  Nest. `defaultErrorSerializer` is exported so a custom envelope can
  extend it. Status resolution, the domain-exception → 4xx mapping and
  the unwrap chain stay in the filter deliberately; the two unwrap
  helpers became `protected` for subclasses that need more than the body.
  Default output is unchanged.
- Firestore adapter transactions (issue #44 P1-1): `runInFirestoreTransaction` /
  `FirestoreRepository.transaction` (callback-scoped, retry-safe),
  `FIRESTORE_BACKEND` DI export, `transactionFactories` + `options.ctx`
  threading, transactional duplicate-id → 409 mapping, and `limit()` on
  transactional queries. Contended RMW must use the callback API.
- Firestore soft-delete server pushdown (issue #44 P1-4): default lists/counts
  use `field == null`, restoring `limit()` / aggregation. **Requires a data
  backfill and composite indexes before deploy** — see the package CHANGELOG.
  Includes `backfillSoftDeleteNull` / `adminStreamBackfillSoftDeleteNull` +
  `firestore.indexes.example.json`. Nested `runInFirestoreTransaction` joins
  the ambient handle on the same backend and refuses to span backends.
- Firestore P1 follow-ups: `firestoreIncrement` + write preconditions (P1-2),
  `uniqueDocumentIdField` with boot-time refuse of composite unique (P1-3
  tier 1), inequality `orderBy` reconcile (P1-5), WriteBatch `createMany` /
  `deleteMany` (P1-6), and enforced 500-write transaction limit.

### Changed

- **Generated routes refuse `?includeDeleted` unless the operation opts
  in (#119).** Upstream honours the parameter on any entity with a delete
  column: list and read returned soft-deleted rows to any caller, and
  update, replace and delete found their row through the same lookup, so
  the parameter let a caller edit a soft-deleted row or delete it for
  good. Generated list, read, update, replace and delete routes now answer
  `400` when it is sent in any form upstream reads, bracketed keys
  included, unless `operations.list` / `operations.read` sets
  `includeDeleted: true`; only those two can enable it. The `400` also
  applies on entities without a delete column, where upstream ignored the
  parameter. Not covered: the generated OpenAPI, which still lists the
  parameter because upstream documents it unconditionally, and routes
  registered with `CrudModule.forFeature` directly — rockets-auth's admin
  user and role routes among them. **Breaking** for clients that relied
  on it.
- **Generated `list` routes return at most 100 rows by default (#119).**
  With no limit configured, upstream returned every row. A bigger `?limit`
  is clamped; `operations.list.maxLimit` changes the cap and
  `operations.list.limit` sets the page size for a request that sends
  none. A `CrudMaxLimit` in `operations.list.decorators` replaces the
  default; one in the resource-level `decorators` does not, because the
  route value is read first. Routes registered with `CrudModule.forFeature`
  directly — rockets-auth's admin user and role lists among them — are not
  capped. **Breaking** for clients that expected the full collection.
- **Upstream `@concepta/nestjs-*` moved to `8.0.0-alpha.12`.** The bump
  itself is mechanical — no package was renamed or dropped — but three
  behaviour changes reach this repo's routes and adapters:
  - **`If-Match` on every generated mutating route.** `@concepta/nestjs-crud`
    now parses an optional `If-Match` header (a strong entity-tag such as
    `"3"`, or `*`) on update, replace, delete and restore, and forwards it
    to the repository as `expectedVersion`. Any resource whose schema
    carries `f.version()` gets HTTP-level optimistic concurrency for free:
    a client that read version 3 is answered `409`
    (`OPTIMISTIC_LOCK_CONFLICT`) instead of overwriting version 4, and a
    malformed header is a `400` rather than a silently dropped
    precondition. `examples/sample-server/test/optimistic-locking.e2e-spec.ts`
    pins all three cases end to end, and both sample `contract.json` files
    were regenerated to carry the new header parameter.
    **The parameter is documented on every mutating route, including
    resources with no version column — and there the header is a `400`,
    not a no-op.** Upstream's description ("honored only on entities with
    a version column") reads as *ignored*; it is *rejected*. Both README
    and the new e2e say so.
  - **New: `operations.<op>.requireVersion`.** Upstream ships an opt-in
    route flag that answers `428 Precondition Required`
    (`CRUD_PRECONDITION_REQUIRED`) when `If-Match` is absent, so a route
    can refuse blind writes outright. It was reachable through the
    per-operation `decorators` escape hatch, but only by importing
    `CrudRequireVersion` from `@concepta/nestjs-crud` — the coupling the
    facade exists to prevent. It is now a first-class boolean alongside
    `transactional`, and declaring it on an operation that reads no
    precondition (`list` / `read` / `create`) fails at definition time
    instead of being accepted and never run. `If-Match: *` does not
    satisfy it: `*` names no version.
    `packages/rockets-core/src/__e2e__/rockets-core-if-match.e2e-spec.ts`
    pins the whole surface.
  - **A soft-deleted row is immutable unless you say `force: true`.**
    `RepositoryAdapter` now refuses `update` / `replace` / `upsert` against
    a soft-deleted record with `SoftDeletedImmutableException` instead of
    letting the adapter decide. The Firestore adapter's own
    non-resurrection machinery is still load-bearing on the `force: true`
    path and for hand-built entities that carry no delete date (upstream
    cannot see those as deleted), so it stays; its three soft-delete specs
    now pin the refusal *and* the forced write.
  - **Repository option types are generic over the entity.**
    `RepositoryUpdateOptions`, `RepositoryRestoreOptions` and the new
    `RepositoryDeleteOneOptions` take `<Entity>` so `versionGuard` is typed
    against the entity's own columns. `FirestoreRepository`'s overrides and
    the exported `FirestoreRepositoryUpdateOptions` were parameterised to
    match; the generated `api/public-api-reports.json` records the ripple.
    Firestore still reports `isVersion: false` on every column on purpose,
    so a version guard never silently pretends to hold there.

- **Upstream `@concepta/nestjs-*` moved to `8.0.0-alpha.11`.** Three contract
  changes needed work on this side, and two of them were gaps this repo
  already had:
  - Domain events now carry causal headers (`correlationId`, `causationId`,
    `recordedAt`) and `EventContextHost` can no longer be built with `{}`.
    The set-password port uses `createEventContext(ctx, {}, {})`, so its
    credential events join the caller's causal chain instead of starting an
    anonymous one.
  - `RepositoryColumnMetadataInterface` gained `isVersion`, backing
    upstream's new optimistic locking. `f.version()` registered only DTO
    roles, so it compiled to a plain integer nobody incremented — the lock
    `auditableEntity` documents did not exist. It now declares
    `db: { version: true }` and the TypeORM compiler emits `@VersionColumn`,
    which turns `update`/`replace` into a compare-and-swap. Removing the
    flag lets a write made from a stale read silently erase a newer
    commit; an e2e in `examples/sample-server` pins it by holding two reads
    of the same version and writing them in order. (It first raced two
    concurrent `PATCH`es, which asserted scheduling rather than the lock:
    locally the loser was refused by a SQLite transaction collision, and a
    CI runner that serialized the requests correctly answered `200` twice.)
    The Firestore adapter reports `isVersion: false` deliberately: it
    maintains no counter, and a claimed guarantee is worse than none.
    `OptimisticLockException` (409,
    `OPTIMISTIC_LOCK_CONFLICT`) is re-exported from `@concepta/rockets-core`
    so apps can catch it.
  - Signup no longer depends on a rollback to undo a rejected password.
    Upstream used to save the user row and only then validate strength, so a
    weak password left a credential-less account squatting the email and
    username on any adapter with no transaction factory. The strength check
    and hash run before the write now. Both adapters this repo ships
    register factories, so the rollback was already masking it here — the
    e2e in `domains/user/__tests__/signup-password-atomicity.e2e-spec.ts`
    pins the guarantee and says so rather than claiming to catch the bug.
  - Invitation email failures publish upstream's
    `NotificationSendFailedEvent` instead of only logging. alpha.11 added it
    for the verify and recovery ports, which hit the same wall invitations
    did — mail leaves from a commit hook, so failures reach no one. One
    event, one subscription, every notification this package sends.
    `SendInvitationEmailCommand` / `SendAcceptedEmailCommand` now extend
    `Command<void>`, which is also what makes `commandBus.execute` infer
    their result.
- `@concepta/rockets-core` re-exports the `Where*` clause types and
  `OptimisticLockException`. Without the former, a handler that let
  TypeScript infer a filter's type emitted
  `import("@concepta/nestjs-repository")` into its published `.d.ts` —
  naming a package consumers do not install, which the packed-consumer gate
  caught after `@concepta/nestjs-repository` became a devDependency.

- **A request body declared through the escape hatch must be a named
  component too.** `operations.X.input` was checked at definition time,
  but `operations.X.requestOverride.body` / `bodyBatch` and the
  resource-level `request.body` / `bodyBatch` reached the same route
  unchecked — an unnamed schema there documented inline while every
  sibling body was a `$ref`. All four now fail the definition with the
  same `assertNamedSchema` message. Wrap the schema with
  `withOpenApi(schema, 'ComponentName')`.

- **Upstream `@concepta/nestjs-*` moves to `8.0.0-alpha.10`, and five
  Rockets-side workarounds are retired with it.** alpha.10 ships the
  fixes for the three issues filed from this PR
  (conceptadev/nestjs-modules#466, #467, #468), so the code that worked
  around them is deleted rather than kept:
  - `RocketsCrudAdapter` — `RepositoryAdapter.prepare()` no longer
    rejects a create body that validates to `{}` (#466), so generated
    resources run on upstream's `CrudAdapter` again. The override also
    merged route params *selectively* (only onto keys already present in
    the body) where upstream merges unconditionally; that difference is
    inert for generated routes, because `context.params` only ever
    carries params present in the request URL and non-`disabled` — on a
    create route that is the immediate parent's FK, which is a column on
    the child by construction.
  - `restoreNamedRequestBodies` and `liftInlineRequestBodyDefinitions` —
    CRUD request bodies are stamped as `ApiBody({ standardSchema })` and
    `$ref` a named component the same way responses do (#467). Nest's own
    converter already lifts `$defs`/`definitions` and rewrites the refs,
    so neither shim has anything left to do.
  - `defineHook`'s error pre-wrap — `RuntimeException` sets
    `context.originalError` and `RepositoryQueryException` preserves it,
    so a hook's `ConflictException` reaches
    `RocketsCoreExceptionsFilter` as a `409` on its own. Hook authors are
    no longer asked to throw `RepositoryQueryException` directly.
  - `crud-compat.ts` — `CrudParamOptionInterface`, `CrudRequestConfig`
    and `CrudResponseConfig` are exported from `@concepta/nestjs-crud`.
  - `ConceptaRepositoryCompatModule` — a self-declared no-op that was
    still imported and registered by `rockets-auth`.
- **Metadata keys are read through upstream's helpers, not mirrored.**
  `AuthServerGuard` and the route audit call `isAuthPublic(...targets)`;
  the SSE/`Transactional()` conflict check calls
  `isTransactional(handler, controllerClass)`. Both replace a local copy
  of the metadata key (or, for `Transactional`, of the interceptor class
  it registers) — the point being to stop coupling to how upstream
  stores the metadata. `isTransactional` also fixes the override order:
  a route-level `Transactional(false)` under a resource-level
  `Transactional()` now correctly reads as opted out. `AuthServerGuard`
  no longer injects `Reflector`.
- **`resolveConceptadevAppContext` is replaced by upstream
  `AppContextHost.from()`.** The local helper silently minted a fresh
  host for any non-host value and discarded whatever the caller passed —
  inside password, OTP and user handlers, that could drop a live
  transaction context. `AppContextHost.from()` throws on a non-empty
  non-host value instead.
- **`TransactionScope.run` lost `propagation` (upstream alpha.10).**
  `TransactionRequiredException` is gone with it, so there is no
  fail-closed mode: every scope fails OPEN. A nested `readOnly` that
  contradicts the scope it joined now throws
  `TransactionReadOnlyConflictException` and aborts the outer scope,
  where it was previously ignored — a loud failure replacing a silent
  write. `AGENTS.md` rule 16 and `CONFIGURATION.md` §8a are rewritten to
  match.

- **A route that declares a schema and validates nothing no longer boots.**
  Nest installs no validator for `@Body/@Query/@Param({ schema })`; a
  hand-written route missing its `StandardSchemaValidationPipe` documented
  the body in OpenAPI and let anything through. Core's route audit now runs
  in every app (policy or not) and fails the boot as `requireSchemaPipe`,
  naming the controller, handler and parameter. `RouteAuditService` is
  always registered and injectable; the policy rules stay opt-in.
- **Hand-written auth request bodies keep their component names.** The
  `rockets-auth` login, refresh and recovery bodies are `$ref`'d as
  `LocalLoginDto`, `RefreshDto` and `Recovery*Dto` in the document again;
  upstream ships those schemas without an id.
- **Generated CRUD request bodies are named components again.** Upstream
  stamped them inline (conceptadev/nestjs-modules#467) until
  `8.0.0-alpha.10`, which routes them through the converter, so
  `PetCreateDto`, `TagUpdateDto`, `BookReplaceDto`, `RocketsAuthUserCreateDto`…
  are back in `components.schemas` and every create / update / replace
  body is a `$ref`, like every response. Both example contracts regenerated
  (bodies only; nothing else moved).
- **A create body that validates to `{}` is a valid create.** Rockets
  shipped a `RocketsCrudAdapter` override for this; upstream
  `8.0.0-alpha.10` fixed it (nestjs-modules#466) and the override is gone
  again — see the alpha.10 entry above. A sub-resource whose every
  column is server-stamped (`PathScopeHook`, `OwnerStampHook`, a consumer
  hook minting ids) now accepts `POST {}` — the behaviour the class-DTO
  era only delivered by accident (`class-transformer` left declared
  fields present as `undefined`).
- **Invitation acceptance never forwards unvalidated `userMetadata`.**
  With no app metadata schema configured, `rockets-auth` now applies the
  same base default as signup and admin (strip every key) instead of
  passing the record through — a smuggled `userId` can no longer rewrite
  the metadata row's owner.
- **Hand-written routes on the native engine; legacy validators removed (RFC
  #104, stage 6).** The last class DTOs are gone: `rockets-auth`'s OTP,
  change-password, invitation revoke / acceptance-payload and admin
  role-assignment bodies are named zod schemas validated by each
  controller's own Standard Schema pipe (the invitation-acceptance
  `payload` is now validated — a short password or a non-object
  `userMetadata` is a `400`); `examples/sample-server`'s pet-share and
  `examples/sample-code-review`'s DTOs likewise. `class-validator`,
  `class-transformer` and `nestjs-zod` are removed from every Rockets
  manifest (no peer, no dependency) — except that `@concepta/rockets-auth`
  keeps `class-validator` / `class-transformer` as plain dependencies while
  `@concepta/nestjs-email` / `nestjs-event` (7.x) pull `nestjs-common@7`,
  which requires them at import; `compileDtoClass` / `namedZodDto` are
  gone from `@concepta/rockets-core/zod`. Migration: delete any global
  `ValidationPipe` you registered only for Rockets DTOs (a global
  class-validator pipe is harmless but dead; a global
  `StandardSchemaValidationPipe` is rejected at boot); annotate body
  params with `z.output<typeof schema>`, never a class.
  Also in `examples/sample-server`: the reminder and pet-share scope hooks
  now forward `ctx` to their repository lookups (rule 16 — the lookups ran
  hook-free and outside the operation's transaction).
- **`operationResource` on the native engine (RFC #104, stage 5).** The
  generated controller carries a class-level
  `StandardSchemaValidationPipe(rocketsSchemaValidation)`; the body is
  `@Body({ schema })` (a named `<Base>Input` component behind a payload-shape
  guard: missing body → `{}`, array / scalar / `Buffer` → `400` naming the
  whole body), the query `@Query({ schema })` and the resource `params`
  `@Param({ schema })` (both documented one parameter per property; extra
  Nest path params still reach `ctx.params`). Responses are validated
  inline by the named `<Base>Output` schema (`null` / mismatch → `500`) and
  documented with `ApiResponse({ standardSchema })`. Compiled descriptors
  carry `inputSchema` / `paramsSchema` / `output` schemas instead of DTO
  classes; component-id uniqueness across CRUD and operation resources is
  one planner check. Removed: class-validator DTO support on
  `defineOperationResource`, `classValidatorErrorsToDetails`, the
  generated-DTO brand.
- **One schema engine — upstream `@concepta/nestjs-*` `8.0.0-alpha.9`, Nest
  `12.0.0-alpha.6`, `zod` 4.4.3 (RFC #104, stage 4).** Every request body and
  every response in Rockets is now a **named zod schema**
  (`withOpenApi(schema, 'ComponentName')`, re-exported from
  `@concepta/rockets-core`) and one engine serves generated CRUD,
  `defineResource`, `/me` and `rockets-server-auth`:
  - **Validation**: Nest's native per-route `StandardSchemaValidationPipe`,
    configured with `rocketsSchemaValidation` so every `400` carries
    structured `details[]` (issue #55) — on CRUD routes, the `/me` PATCH,
    the auth token / recovery / invitation routes.
  - **Serialization**: upstream serializes CRUD responses through the
    response schema (`~standard.validate`): undeclared row columns never
    leave, `Date` columns become ISO strings, a computed field is validated
    against the schema that documents it. A CRUD route without a response
    schema is a boot-visible `500`, not an unprojected leak.
  - **OpenAPI**: from the schema's own JSON Schema bridge; `SwaggerUiService.createDocument`
    installs a Rockets converter that `$ref`s every named schema as
    `components/schemas/<id>` (ids keep the old DTO class names:
    `TagResponseDto`, `TagCreateDto`, `TagResponseDtoPaginatedDto`, …).
    Two different schema instances claiming one id fail at plan time and
    at document time. `strictInput` emits `additionalProperties: false`
    natively — no `cleanupOpenApiDoc`.
  - **`defineResource`**: `dto.{response,paginated,create,update,replace}` and
    per-operation `input` / `output` / `paginated` are named schemas
    (`assertNamedSchema`, response fail-closed); `paginated` derives as
    `${responseId}PaginatedDto`.
  - **`userMetadata`** is `{ entity, updateSchema, responseSchema, repository? }`
    — exactly what `defineZodUserMetadata` returns; `createDto` had no consumer.
  - **`/me`** is `buildMeController(config)` (factory): PATCH validates
    `{ userMetadata?: UserMetadataUpdateDto }`, both routes serialize through
    `UserResponseDto` (hidden userMetadata columns stay hidden), and
    `userMetadata` is `null` before the first PATCH (was `{}`).
  - **Dates**: `f.createdAt()` / `f.updatedAt()` / `f.deletedAt()` are
    `z.date()`; new `f.date()` (`z.coerce.date()`) for writable datetimes; a
    response-exposed `z.iso.datetime()` is rejected at definition time (rows
    carry `Date`). `WireRow<S>` is the JSON-encoded output (`JsonEncoded<T>`),
    `SchemaPersistenceRow<S>` is `z.output<S>`.
  - `zodResource(...).zod.schemas` (`{ request, response }`) replaces `.zod.dtos`;
    `f.compute` returns `z.output<schema>`.
  - A **global** `StandardSchemaValidationPipe` is rejected at boot
    (`SchemaValidatorConflictCheck`): Rockets routes carry their own, a global
    one validates every body twice. `realtystack`: delete the
    `app.useGlobalPipes(new StandardSchemaDtoValidationPipe())` line.
  - No Rockets package imports `@concepta/nestjs-common` any more (it stays
    in the graph at 7.x only through `@concepta/nestjs-email` /
    `nestjs-event`); `mapHttpStatus` (removed upstream) is vendored inside
    the core filter.
  - **Upstream gap, since closed upstream:** `@concepta/nestjs-crud`'s
    `CrudInitApiBody` stamped generated CRUD request bodies as an inline
    `ApiBody({ schema })` that bypassed the document converter
    (conceptadev/nestjs-modules#467). Rockets worked around it in
    `SwaggerUiService.createDocument`; `8.0.0-alpha.10` stamps
    `ApiBody({ standardSchema })` instead, so the workaround is gone and
    `${Name}CreateDto` / `UpdateDto` / `ReplaceDto` are `$ref`'d
    components like every response.
  Authoring APIs `zodResource` / `zodSubResource` / `operationResource` / `f.*`
  / hooks / ACL are unchanged.
- **`@nestjs/config` is no longer a Rockets dependency (RFC #104, stage 1).**
  `rockets-core`, `rockets` and `rockets-auth` used it only for
  `registerAs` + `ConfigModule.forFeature` to hand default settings to
  upstream's `createSettingsProvider`; those defaults are now plain Nest
  providers (`ROCKETS_CORE_SETTINGS_DEFAULTS_TOKEN`,
  `SWAGGER_UI_DEFAULT_SETTINGS_TOKEN`, `ROCKETS_SERVER_SETTINGS_DEFAULTS_TOKEN`,
  `ROCKETS_AUTH_SETTINGS_DEFAULTS_TOKEN`) registered by each module itself.
  Nothing changes for consumers that pass `settings` or run their own
  `ConfigModule`. Reason: the upstream `8.0.0-alpha.9` graph pins
  `@nestjs/config@12.0.0-next.0`, which is ESM-only; a CJS `require()` of it
  from the Rockets dist fails at runtime while `tsc` stays green. The root
  `resolutions["@nestjs/config"]` pin is gone so upstream keeps the version
  it declares. `RocketsModule` (server) no longer reads core's defaults
  namespace — it registers its own empty defaults provider.
- **`operationResource` rejects a non-object request payload (issue #43).**
  With an `input` declared, an array, a scalar, or a non-plain object now
  returns `400` instead of being narrowed to `{}`. `POST []` against
  `z.object({ note: z.string().optional() })` previously returned `200`
  with an empty input, and the same narrowing bypassed an all-optional
  class-validator DTO. A missing body still becomes `{}`, so a `POST`
  with no payload against an all-optional input is unchanged.
- **Two generated DTOs claiming one OpenAPI component name fail at
  boot.** Operation ids keyed off an underscore slug while DTO names
  pascal-cased, so `foo-bar` and `fooBar` received distinct ids and one
  component name — the second schema silently replaced the first in the
  generated document. Both now derive from one namer, and the planner
  asserts the result. The check compares class identity, so reusing one
  compiled DTO across several operations stays legal.
- **A directly imported `DynamicModule` no longer loses its host class's
  static exports**, and a re-exported host no longer loses its dynamic
  ones. Nest's scanner unions the two halves; only one was modelled, on
  each path, so a handler published by the other half was re-registered
  locally and could not resolve its module-private dependencies.
- **Per-operation `output` now actually reaches the route (issue #57).**
  `defineResource` accepted `operations.<op>.output` but upstream reads
  `response.resource` / `response.paginated` from the CONTROLLER only —
  `CrudList` / `CrudRead` / … consume nothing but `response.serialization`
  from their per-operation options. An `output` that differed from the
  resource default was therefore accepted, documented nowhere, and
  serialized with the resource-level DTO. Both metadata keys are declared
  `MethodAndClass` upstream and resolve method-first, so `buildOperation`
  now stamps them on the route; a `list` override additionally derives its
  matching paginated wrapper. The guard that forced
  `operations.read.output` and `operations.list.output` to be identical
  existed only because of this gap and is gone — `read.output` is the
  resource-level fallback when `dto.response` is not declared.

  **Upgrade-visible.** A resource that already declared
  `operations.create.output` (or `update` / `replace` / `delete`) with a
  DTO different from its resource-level response was silently serializing
  the resource-level one; that route's response body now changes to the
  declared DTO. Nothing errors — check any per-operation `output` you
  have before upgrading. `operations.list.paginated` declared without an
  `output` was likewise dropped and now takes effect; declaring it on any
  operation other than `list` throws, since nothing else serializes a
  collection.
- CI: `ci-pr-test` and `release-readiness` no longer filter on a `main` base,
  so stacked pull requests are gated (including the Firestore emulator suite).

### Removed

- **`RocketsCrudAdapter` and `ROCKETS_DISABLE_GUARDS_TOKEN`.** Both were
  workarounds for gaps upstream has since closed — see the alpha.10 entry
  under *Changed*. Apps that referenced `RocketsCrudAdapter` can drop it
  (upstream's `CrudAdapter` is the default again); apps that read
  `ROCKETS_DISABLE_GUARDS_TOKEN` should call `isAuthPublic()` from
  `@concepta/nestjs-authentication`.

- **Class-DTO era APIs (RFC #104, stage 4).** `createPaginatedDto`,
  `FreeFormJson`, `ROCKETS_TO_INSTANCE_OPTIONS` / `ROCKETS_TO_PLAIN_OPTIONS`
  (the class-transformer serialization settings), `ZodBodyValidationInterceptor`,
  `whitelistedFromDto` (→ `validateWithSchema(schema, data)`),
  `UserUpdateDto` / `UserResponseDto` / `RoleNameDto` / `UserRoleItemDto`,
  `PersistenceRow`, `ZodResourceDtos`, `MeController` (→ `buildMeController`),
  `ROCKETS_USER_METADATA_DTO_TOKEN`, the unused `BaseUserDto` /
  `BaseUserCreateDto` / `BaseUserUpdateDto` / `BaseUserMetadata*Dto` classes.
  The TypeORM entity compiler no longer
  maps `z.iso.datetime()` to a datetime column (an ISO string field is a
  varchar; `z.date()` / `f.date()` are the datetime columns).
- **`@concepta/rockets-core/standard-schema` and `/standard-schema/swagger`
  subpaths, and the #83 whitelist shim (RFC #104, stage 2).** The subpath
  (`StandardSchemaModule`, `createStandardSchemaDto`,
  `createStandardSchemaResponseDto`, `allowStandardSchemaKeys`,
  `StandardSchemaAwareValidationPipe`, `StandardSchemaDtoValidationPipe`,
  `StandardSchemaResponse`, `ApiStandardSchemaResponse`,
  `withStandardSchemaResponseArrays`, `getStandardSchema`, the DTO brands)
  had no consumer in Rockets or its examples; it duplicated what Nest 12
  ships natively (`@Body({ schema })` + `StandardSchemaValidationPipe`,
  `@SerializeOptions({ schema })`, `ApiResponse({ standardSchema })`).
  Generated DTOs no longer carry `@Allow()` stamps: the stamp only existed
  to survive a foreign `ValidationPipe({ whitelist: true })`, a pipe that
  must not sit in front of schema-validated routes at all (the engine that
  replaces class-validator lands in the next stages).
  `isStandardSchema` / `getCarriedStandardSchema` moved to
  `src/common/utils/standard-schema.util.ts` (internal). Migration: import
  the native Nest pieces instead; annotate hand-written body params with
  the inferred type, never a class; remove any global
  `StandardSchemaDtoValidationPipe`.
- **`RocketsAuthExceptionsFilter` — dead code, and the auth e2e helper
  was its only caller (issue #87).** No application's behaviour changes.
  The filter was never in `rockets-server-auth`'s `src/index.ts` and the
  package's `exports` map has no deep-import subpath (only `.` and
  `./package.json`), so no consumer could import it;
  a repo-wide sweep found zero references outside
  `__e2e__/helpers/rockets-auth-e2e-app.factory.ts`. Its own
  `RuntimeException` branch was unreachable too — a double import made
  both `instanceof` checks resolve to the same class — and the reachable
  half duplicated upstream's filter. So the real defect was in the
  TESTS: the auth e2e app ran a filter no real app ran, which is why
  `details` (#55) looked unreachable from auth. The helper now
  registers `RocketsCoreExceptionsFilter` — what
  `examples/sample-server-auth` and every other consumer already use —
  and takes an optional serializer, so the suite exercises the
  production path. `rockets-auth-error-details.e2e-spec.ts` pins it:
  `details` reach an auth-composed app under
  `detailedErrorSerializer`, the default envelope stays byte-shape
  identical (all four keys asserted), and a 5xx still masks them —
  proven on a synthetic route AND on `PATCH /me`, whose
  `whitelistedFromDto` call is the one production site that mints
  details on a route a consumer actually calls.

  **Two limitations found while writing that coverage.** Stated rather
  than papered over; neither is introduced by this change.

  *Invitation acceptance swallows errors.* The other production minter
  — the invitation-acceptance listener — cannot surface details, or any
  error, over HTTP. Its event is published from an `onCommit` callback
  flushed with `Promise.allSettled`, `AggregateRoot.commit()` is a
  synchronous `void`, `EventBus.bind` swallows handler exceptions, and
  the listener catches to honour the event-listener contract.
  `PATCH /invitation-acceptance/:code` therefore returns `200` whenever
  metadata validation throws — for ANY reason, not only a bad payload —
  leaving the metadata unwritten with only a log line. Three of those
  four barriers are upstream.

  *`PATCH /me` is unusable with an undecorated metadata DTO (issue
  #103).* `whitelistedFromDto` validates with `forbidUnknownValues:
  true`, and class-validator rejects a target carrying no validator
  metadata outright. `RocketsAuthUserMetadataDto` — the documented base
  extension point, and the auth e2e helper's default — has `@Expose()`
  / `@ApiProperty()` but no constraints, so `MeController.updateUser`
  returns `400 "an unknown value was passed to the validate function"`
  for EVERY payload, `{}` included. Every existing `/me` spec in
  `rockets-server` supplies a decorated DTO, and `rockets-server-auth`
  had no `PATCH /me` coverage at all, which is why a green suite hid
  it. Now pinned by a regression test asserting the broken behaviour;
  the fix is a semantic decision on a shared core util and is tracked
  separately.
- **`SafeCrudContextInterceptor`** — upstream `@concepta/nestjs-crud`
  `CrudContextOverlay.attach()` already no-ops on non-CRUD handlers
  (`5249672`, shipped in `8.0.0-alpha.8`). Core and auth now use
  `CrudModule.forRoot` / `forRootAsync` directly. The regression guard is a
  core e2e that mounts a plain controller next to a `defineResource` CRUD
  resource (which boots the real `CrudContextOverlay`) and asserts the
  non-CRUD route does not 500
  (`rockets-core-resources.e2e-spec.ts`); every auth e2e also boots the
  overlay via `CrudModule.forRootAsync` beside hand-written controllers.

### Documentation

- **`defineSubResource({ scope: false })` was documented wrong** (the
  behaviour is now fixed — see *Fixed*; this entry records what the docs
  used to claim). It never
  made the route unscoped: the immediate parent's `:param` stays a CRUD
  route param whose `field` is the FK column, so upstream resolves every
  operation through it (`buildWhere` → `Where.eq`, reached by
  `getOneOrFail`) — a cross-parent `PATCH`/`DELETE` is a `404` — and
  merges it over every write body. What `scope: false` actually drops is
  the `PathScopeHook` and the **ownership guard**. At depth 2 that means
  any authenticated actor reaches another actor's parent's rows. At
  **depth 3+ it is worse**: ancestor params are `disabled: true` and
  never enter `buildWhere`, so the guard was the only check on the
  parent→child link, and `/parents/A/children/CHILD_OF_B/notes` serves
  `CHILD_OF_B`'s rows where the scoped route answers `404`.
  `CONFIGURATION.md` is corrected and four e2e tests pin every half,
  including the depth-3 probe.

- **The non-CRUD transaction seam is documented (issue #60).**
  `CONFIGURATION.md` §8a explains what a repository call without `ctx`
  actually does — runs hook-free AND outside the operation's transaction
  — with the adapter/resolver chain that causes it, copy-paste examples
  for hooks, CQRS handlers and custom services, what `propagation` does
  and does not control (`run()` starts no transaction by itself, and the
  default `SUPPORTS` fails open when no transaction-capable adapter is
  registered), why a guard cannot join the operation's transaction, and
  the `grep` sweep that found the original defect. Cross-linked from the
  core README's dynamic-repository how-to —
  whose own example omitted `ctx`, teaching the anti-pattern — and from
  `AGENTS.md` rule 16. Root cause of #45; cost the field report ~45
  minutes of source spelunking.

- **`CONFIGURATION.md` §8a no longer tells readers to pass a propagation
  value that does not exist.** The installed contract is
  `PropagationBehavior = 'SUPPORTS' | 'MANDATORY'`; §8a's custom-service
  example and its adjacent trap note both said `'REQUIRED'`, which is a
  type error. Corrected to `'MANDATORY'` with the behaviour it actually
  has (fails closed when no transaction adapter is registered, rather
  than starting a transaction if none is active). `AGENTS.md` rule 16
  carries the same wrong value and is left for the maintainer.

- `SECURITY.md` and sample READMEs no longer claim an npm `alpha` channel that
  is not published yet.

### Public API governance

- `api/public-api-reports.json` records the declaration-level contract for
  every published entry point, distinguishing runtime from type-only exports
  and including same-package declarations reachable through public signatures.
  `yarn api:report:check-built` gates it in CI.
- Removed the unused pre-1.0 aliases
  `ROCKETS_MODULE_OPTIONS_DEFAULT_SETTINGS_TOKEN` and
  `RocketsAuthUserMetadataCreateDtoInterface`; use
  `ROCKETS_CORE_SETTINGS_TOKEN` and
  `RocketsAuthUserMetadataCreatableInterface`, respectively.

### Release preparation

- Public Rockets package manifests are aligned at `0.1.0-alpha.1`. Registry
  publication, dist-tag updates, and the GitHub release remain separate
  post-merge operations.
- Release gates now install the real packed tarballs in a clean consumer,
  exercise CommonJS and ESM entry points (including `/zod`), strict-type every
  public package root, compile a minimal TypeScript app, and bootstrap/close
  Nest.
- The representative auth sample's complete generated OpenAPI document is
  validated in process, with explicit regressions for path parameters,
  duplicate parameter keys, and mixed OpenAPI 2/3 response shapes.
- The alpha.8 line also includes Firestore-compatible Unicode map-key
  ordering.

### Testing infrastructure — Jest replaced by Vitest

The whole monorepo (6 packages + 3 example workspaces) now tests under
Vitest 4. What this deletes, permanently:

- `scripts/run-isolated-e2e.cjs` — the one-process-per-spec-file bridge;
  `pool: 'forks'` gives every spec file a fresh process natively (verified:
  distinct pid per file even at one worker).
- Both Babel plugins that adapted the ESM-only `@nestjs` v12 dist to
  Jest's CJS runtime — Vitest runs ESM natively.
- All 14 Jest config files, `tsconfig.jest.json`, and every jest/ts-jest/
  babel-jest/jest-junit/jest-extended/jest-mock-extended/@types/jest
  dependency. The root `scripts/` directory no longer exists.

The setup follows Vitest 4's official monorepo guidance — the
`projects` model: the root `vitest.config.mts` declares every project
(`unit`, `e2e-packages`, one per example workspace) and
`vitest.shared.mts` carries the shared plugin/settings (deliberately not
the root config — merging a projects-bearing config into a project is a
documented pitfall). Example configs are `defineProject` +
`mergeConfig(shared, …)`; one SWC block exists instead of five.
Coverage and reporters live at root (root-only by design); coverage
thresholds are asserted per run by the unit-gate scripts, because the
e2e coverage run was historically threshold-free.

Decorator metadata (NestJS DI) is emitted by `unplugin-swc` — esbuild,
Vitest's default transform, cannot emit it. Test files import their API
explicitly (`import { describe, it, expect, vi } from 'vitest'`);
`globals` is `false` in every config, so nothing depends on ambient
typings. Test counts match the Jest baselines exactly: units 62 files /
572 tests, package e2e 30 / 156, samples 8/194 + 2/40 + 4 files/9 tests.
CI junit + lcov + json artifacts are produced at the same paths as
before.

Test files are now actually type-checked (`yarn typecheck:spec`, wired
into CI): ts-jest ran with `isolatedModules` and therefore only
transpiled, so spec files were never seen by the compiler — under SWC
that stayed true. The new gate surfaced 42 latent type errors across 19
files on its first run (stale fixtures importing upstream members that
no longer exist, alpha.8 entity-contract drift in the e2e factory
fixtures, deep `dist/` imports blocked by upstream exports maps, and
under-typed test doubles), all fixed rather than suppressed. Two
interfaces that consumers legitimately need
(`EmailSendOptionsInterface`, `RocketsAuthUserMetadataModelUpdatableInterface`)
are now exported from `@concepta/rockets-auth`'s public index instead
of being reachable only through `dist/` paths.

Migration incidentally fixed two latent defects: the
sample-code-review Jest config had lost its `setupFiles` wiring (its
FIREBASE_PROJECT_ID default never applied), and a lazy-`require` cycle
workaround in `rockets-auth-handler-overrides.spec.ts` became typed
`beforeAll` dynamic imports.

### Naming

- **npm scope renamed `@conceptadev` → `@concepta`.** Rockets packages now
  publish alongside the upstream `@concepta/nestjs-*` stack they compose,
  distinguished by name rather than by a separate scope:
  `@concepta/rockets`, `@concepta/rockets-auth`, `@concepta/rockets-core`,
  `@concepta/rockets-repository-typeorm`,
  `@concepta/rockets-repository-firestore`,
  `@concepta/rockets-adapter-firebase`. Nothing had been published under
  the old scope, so no consumer is affected.
- **GitHub organization is `conceptadev`**; every `repository`,
  `homepage` and `bugs` field now points at `github.com/conceptadev/rockets`.
- An architecture lint rule that forbids `rockets-core` from importing the
  auth package referenced a package name that never existed
  (`@concepta/rockets-server-auth` vs the real `@concepta/rockets-auth`), so
  it could never fire. Corrected and verified to trigger.

### Security — dependencies

- **TypeORM bumped 0.3.28 → 0.3.31**, clearing both advisories that
  `yarn npm audit` reported: SQL injection in
  `UpdateQueryBuilder`/`SoftDeleteQueryBuilder` `orderBy` on
  MySQL/MariaDB (GHSA-9ggv-8w38-r7pm, fixed in 0.3.29) and
  `migration:generate` template-literal code injection
  (GHSA-2rp8-mm9q-fp49, fixed in 0.3.31). The version was held back by a
  root `resolutions` pin, so bumping the declared ranges alone had no
  effect — the pin was raised too. Audit now reports only two
  deprecation notices (eslint 8, rimraf 3), both dev-only tooling that
  never ships to consumers.

### Intermittent e2e failures — diagnosed, not a code defect

Full e2e runs intermittently failed (~1 in 4) with a rotating victim
suite and inconsistent symptoms (unexpected 404, an expected 401
arriving as 404, `Parse Error: Expected HTTP/` from supertest). The
instrumented hunt closed it: **host memory pressure, not a defect in
this repo.**

Evidence: a failing run took **216s against 10.8s** for a passing one,
with two independent suites stalling in the same instant; the captured
failures were 30s timeouts with no HTTP response at all (no 404 was ever
returned — the earlier 404 reading was a symptom of a request dying
mid-flight); sampling the host during the loop showed **~16 MB of free
RAM and continuous pageouts** on a 16 GB machine already carrying 26 GB
of swap. When the OS swaps a Node process mid-request, it freezes long
enough for supertest to time out, and the surfaced error varies with
where it froze.

This explains every property that defeated the earlier hypotheses
(leaked apps, libuv threadpool exhaustion, poisoned file pairs,
cross-process state — all tested and ruled out): the cause is host-level,
so process isolation cannot prevent it, a single suite never triggers it,
and the signature predates the Vitest migration (identical under Jest).

Not a CI risk: a full run peaks at ~650 MB across 4 workers, well within
the 4 GB of a standard GitHub runner. On a memory-constrained
workstation, lower the worker count (`--maxWorkers=2`) or free memory
before running the full e2e suite.

### Security

- OTP consume is now the single decision point for burning passcodes:
  `RocketsValidateOtpHandler` dispatches `ConsumeOtpCommand` directly when
  `deleteIfValid` is true (no prior `ValidateOtpQuery`), and recovery
  `updatePassword` consumes before mutating the password. A failed password
  write after consume still leaves the proof burned (user must restart
  recovery). DB-level single-winner under concurrent consumes still needs
  upstream nestjs-otp locking; this closes the application validate-then-
  consume TOCTOU only.
- Root resolutions bumped: `tar` → `7.5.22`, `js-yaml` → `4.3.1`,
  `shell-quote` → `1.10.0`.
- **Owner scoping is now on by default** (`zodResource` / `zodSubResource`).
  Any resource with an owner column (`f.owner()` or `owner: '<field>'`) gets
  an `OwnerScopeHook` on the read path in addition to the existing
  `OwnerStampHook` on the write path — list/read/update/delete only see the
  actor's own rows. **Breaking:** consumers relying on unscoped reads must
  opt out per resource with `ownerScope: false` (see
  `examples/sample-server/src/resources/pet/pet.resource.ts`, which opts out
  in favour of a custom owner-or-shared hook).
- **Response DTO exposure is opt-in.** A field reaches the response DTO only
  when it opts in (`dto: { response: true }` — every `f.*` helper sets this
  by default) or is a base-entity column (pk / createdAt / updatedAt /
  deletedAt). Raw zod fields without metadata stay off the wire, so
  forgetting to annotate fails closed. The credential-name heuristic
  (`/password|secret|token|mfa|otp|hash/i`) was **removed**: it hid harmless
  fields (`tokenExpiresAt`, `mfaEnabled`, `hashtags`) while missing real
  secrets (`apiKey`, `salt`, `cardNumber`). Keep secrets out with an
  explicit `dto: { response: false }`.
- **`defineZodUserMetadata` now projects through `projectSchema`** — the
  same projection path `zodResource` uses. Previously it compiled the whole
  schema into the response DTO, so `dto: { response: false }` was silently
  ignored for userMetadata columns.
- **`f.date()` rejects `null` and booleans instead of storing 1970.** A
  writable date field answered `201` to `{"expiresAt": null}` and saved the
  epoch; it is now a `400` addressed at the field. ISO strings, numeric
  timestamps and `Date` values still coerce as before.
- **The fail-closed response check reaches every wrapper.** An open
  object (`.passthrough()` / `.catchall()`) hidden inside an intersection,
  tuple, record / map / set value, `.readonly()`, `.catch()` or any other
  wrapper used to pass and ship the whole row; every node that can hold a
  schema is walked now, and a hand-supplied paginated envelope is checked
  too, not only named.
- **Hidden columns stay hidden through every wrapper, on every response
  path** — computed fields, JSON columns and exposed relations alike
  (union, intersection, pipe, readonly, lazy are rebuilt; `.default()` /
  `.catch()` bypass the inner schema and are rejected at definition time
  with the other wrappers the projection cannot rebuild) — and **the
  fail-closed check walks the IN side of a transform** (an identity
  `.transform()` on an open object shipped undeclared keys). Both found in
  the PR #105 review.
- **Node 20.19 is the minimum** — the CommonJS build loads the ESM Nest 12
  line through `require(esm)`; `engines` says so and CI runs the unit and
  package e2e suites on that floor (the example apps and the packed-consumer
  contract run on it in release-readiness). Test runners that externalise ESM
  (this repo's Vitest, a
  consumer's Jest-ESM) hit `ERR_REQUIRE_CYCLE_MODULE` on 20.19 when
  `@nestjs/cqrs` (CommonJS) requires the still-evaluating `@nestjs/core`;
  the fix is a setup file that preloads `@nestjs/core`
  (`vitest.setup.preload-nest-core.mts`), and the underlying gap is
  upstream's (nestjs/nest#17583 — remove the file once `@nestjs/cqrs`
  ships ESM).
- **Hidden columns stay hidden on the FOURTH response path too** — an
  `operationResource` output built from an entity schema strips its
  `dto: { response: false }` fields like computed fields, JSON columns and
  exposed relations (e2e asserts the secret is absent from the HTTP body).
  A top-level `.default()` on a field with a hidden column is rejected at
  definition time instead of being silently dropped (the row would have
  failed serialization at runtime); a top-level `z.preprocess` is kept;
  `.prefault()` IS rebuilt (its payload runs through the inner schema). A
  hand-written response schema (`dto.response`, `operations.*.output`,
  `userMetadata.responseSchema`) keeps the author's component id and is
  not projected, so a hidden field inside it is rejected at definition
  time (drop it with `.omit()`); `rockets-auth` runs the same check (and
  the fail-closed one) on a consumer-supplied `userCrud.model` /
  `roleCrud.model`, which reach upstream CRUD directly. The fail-closed
  check walks a pipe's IN side whenever its OUT passes (some of) its input
  through (`transform`, `any`, `unknown`, `custom`, or any composite
  holding one of those — wrappers, unions, arrays, object properties,
  record values, intersections, nested pipes), not only for transforms;
  its memo caches only `true`, so the verdict never depends on visit order
  (an in-progress `false` stored as final had failed open). The route
  audit also rejects a hand-written `@SerializeOptions({ schema })` that
  declares a `dto: { response: false }` field.
- **Hidden columns stay hidden at every depth of a computed field.** A
  `dto: { response: false }` column nested two or more levels down an
  `f.compute()` shape was still serialized.
- **One OpenAPI component describes one side.** A schema used as both a
  request body and a response is a document-build error now (zod's input
  and output JSON Schemas differ, and last-wins documented one side with
  the other's shape). Give the response its own `withOpenApi()` id. Nested
  named schemas are covered too: one nested id reached from both sides
  with two shapes is an error, not a silent merge.
- **Hand-written responses are checked for open objects at boot.** A
  `@SerializeOptions({ schema })` with `.passthrough()` / `.catchall()`
  anywhere fails the boot (`requireClosedResponse`) — the check generated
  resources already get at definition time.
- **`requireSchemaPipe` is exempted only by its own list.** An `allow` entry
  written for `requireAuth` no longer switches the schema-pipe check off;
  use `routePolicy.allowUnvalidatedSchema` for a route validated by a pipe
  the audit cannot recognise (an entry matching more than one route fails
  the boot, like `allow`).
- **A generated CRUD body without a schema fails the boot.** A body declared
  at controller level (instead of on the operation) documents the route and
  validates nothing — the defect behind the admin update bodies; the route
  audit now catches it structurally (`unvalidatedCrudBody`). Routes that
  document a response with `standardSchema` but serialize through no
  `@SerializeOptions` are listed in the audit report
  (`unserializedResponseSchemas`), not enforced.
- **`/me` metadata handlers forward the request context and pin `userId`**
  (`rockets-core` / `rockets`): `UpsertUserMetadataCommand(ctx, userId,
  data)` and `GetUserMetadataQuery(ctx, userId)` — every repository call
  now runs with hooks on, inside the request transaction, and an
  app-supplied update schema admitting `userId` cannot move the row.
  Breaking for apps that override or dispatch these directly: add the
  context (`getAppContext(req)`) as the first argument.
- **Migration notes.** A hand-written route with BOTH an explicit
  `@ApiBody({ schema })` and a named `@Body({ schema })` is documented from
  the `@Body` schema now (the explicit inline body is dropped); `allow` /
  `allowControllers` no longer exempt the schema-pipe check.
- **User-metadata updates pin `userId` from the caller** (`rockets-auth`):
  the update branch wrote the validated payload as-is, so an app-supplied
  update schema that admits `userId` could move a row to another user.
- **Admin `PATCH /admin/users/:id` and `/admin/roles/:id` bodies are validated
  and the user update no longer 500s** (`rockets-auth`): the body schema
  moved from the controller to the Update operation (upstream stamps the
  pipe from the operation only), and the user update runs in one outermost
  transaction scope (the metadata query used to hit the finished transaction
  upstream leaves on the context, conceptadev/nestjs-modules#468).
- **Computed fields respect `dto: { response: false }`.** `f.compute`
  schemas built from entity schemas no longer re-expose columns the owning
  resource hides.
- **Path-scope invariants assert on real artifacts.** Sub-resource
  materialisation now verifies `PathScopeGuard` / `PathScopeHook` survived
  provider merging in `core.providers`; the write-only `meta.guards` mirror
  (and the tests that asserted on it) was removed in favour of behavioural
  e2e coverage (cross-owner nested access returns 404).

### Fixed

- **One lifted definition, one name — a `z.json()` or recursive field in
  a response no longer aborts the document.** The generated name for a
  definition `z.toJSONSchema` had to extract is prefixed with the OWNING
  component's id, so the same definition reached through two owners was
  named twice: `JsonDtoRef_<hash>` for the `read` route, then
  `JsonDtoPaginatedDtoRef_<hash>` inside the `list` envelope. Nothing
  collided, but `JsonDto`'s own `$ref` moved with it, and the
  emitted-shape check then aborted `/api/docs-json` blaming a
  request/response split that does not exist. Generated names are now
  derived from the definition's CONTENT alone — `RocketsRef_<8 hex>`, a
  reserved prefix — so the same definition has one name whichever
  component reaches it first. (The owner prefix also made the name depend
  on route ORDER: adding a route renamed a published component and churned
  every generated client, and a definition named after resource A turned
  up inside resource B.) Reuse is sound because zod extracts one
  definition per cycle and inlines the rest, so a lifted definition's only
  `$ref` is to itself. Any response carrying a recursive field or
  a `z.json()` column on a resource with both `read` and `list` — the
  ordinary case — was affected. Found in external review.

- **`responseOverride` clears the same bar as `output`.** The low-level
  escape hatch assigned its schema straight through, while `output` /
  `paginated` went through `assertNamedSchema` /
  `assertFailClosedResponse` / `assertNoHiddenFields` — and
  `buildOperationDecorators` stamps the override as the serializer, so an
  unnamed or open schema, or one carrying a `dto: { response: false }`
  column, reached the wire through the one path meant for the hardest
  cases. (`collection` is declared by the upstream config type but read
  nowhere in `@concepta/nestjs-crud`, so it reaches no response and is
  not checked.) Found in external review.

- **`dto: { response: false }` survives a wrapper.** The marker was read
  only on direct object properties, through the wrappers `unwrapField`
  peels (optional / nullable / default / non-transform pipe). Anything
  else the author writes after the field helper — `.readonly()`,
  `.nonoptional()`, `.prefault()`, `.catch()`, `z.array(...)`,
  `.transform()` — left it one level down, where the recursive walk could
  not recover it either: the marked node is a bare leaf with no children.
  All six were accepted by `assertNoHiddenFields` and kept by the
  projection. The marker is now read on every node the walker visits, and
  a computed projection drops the field through the five rebuildable
  wrappers (a `.transform()` is refused at definition time, like
  `.default()` / `.catch()`, because its output cannot be rebuilt without
  the hidden input). A hidden node under a `z.lazy()` is refused at
  definition time too — the rebuilt getter ran first at SERIALIZATION, so
  that error arrived as a 500 on the first response the route served.
  **Breaking for a hand-written response schema — or a
  `@SerializeOptions({ schema })` route, which the route audit fails at
  boot — that hides a column behind one of those wrappers**: it was
  accepted before, and shipping the column is what it did. Found in
  external review; the lazy case in adversarial review of the fix.

- **A pass-through ROOT is rejected in a response.**
  `assertFailClosedResponse` only rejected `.passthrough()` / `.catchall()`
  on an object, so `z.record(z.string(), z.unknown())` — undeclared keys
  AND unconstrained values, which is `.passthrough()` written differently
  — passed as a whole response, as did a bare `z.unknown()` / `z.any()` /
  `z.custom()`. Both are refused now, and "root" is a POSITION rather than
  a node: it survives every wrapper that names no key (`optional` /
  `nullable` / `readonly` / `catch` / lazy, an array's or set's element, a
  union branch, either side of an intersection, a pipe's out side), so
  `z.array(z.unknown())` is refused exactly like a bare `z.unknown()` — it
  ships each row verbatim. The root ENDS at an object or a TUPLE, which
  declares each position the way an object declares each key: inside a
  declared property (`z.object({ profile: z.record(...) })`,
  the shape of a JSON column) the author named the key and chose what its
  value may be — `/me`'s `claims` is exactly that, and stays `z.unknown()`
  deliberately (its values are the identity provider's; narrowing them to
  `z.json()` adds a recursive component to every generated client without
  constraining anything). Its description now says so. **Breaking for a
  hand-written response schema of one of those shapes**, at definition
  time for a resource and at boot for a `@SerializeOptions` route. Found
  in external review; the wrapped roots in adversarial review of the fix.

- **`PATCH /me` cannot be handed a foreign primary key.**
  `defineZodUserMetadata` omits the server-managed columns from its update
  projection, but a hand-written `updateSchema` is the documented
  alternative and nothing checked it: a schema declaring
  `id: z.string().optional()` let the payload reach
  `repo.update(existing, …)` with another row's key.
  `validateRocketsUserMetadataConfig` now rejects an update schema
  declaring any of `USER_METADATA_MANAGED_FIELDS` (exported from core),
  and both write paths strip them regardless — the boot check can only
  read a plain object shape, and a union or a pipe passes it. Found in
  external review.

- **A rate-limit dimension can no longer be switched off by its own key
  function.** Widening `key` to return several keys introduced two ways to
  end up with no counter, both of which made the guard answer `true` for
  every request — a limiter turned off by ordinary-looking config. An
  empty array (the natural "this request names no account") now falls back
  to the route's default key, and `InMemoryRateLimitStore` rejects a
  `maxKeys` below 1 or non-finite at construction instead of evicting each
  window as it is written (`Number(process.env.X)` on an unset variable is
  `NaN`, and `throttling.maxKeys` passes straight through). Both found in
  adversarial review of this PR's own fixes.

- **A route may override one field of a rate-limit dimension.** The guard
  documented and implemented a per-field merge, but `RateLimitPolicy`
  required the whole `{ limit, windowMs }` object, so
  `@RateLimit({ default: { key: myKey } })` — keep the app-wide numbers,
  swap the key — did not type-check. Route overrides are now
  `RateLimitDimensionOverride`: EITHER a complete dimension OR a `key` on
  its own, which is the only partial the merge needs. `Partial<>` was the
  first shape and it went further than the requirement — `{ limit }`,
  `{ windowMs }` and `{}` also compiled, each describing a dimension the
  author cannot complete, and the mistake surfaced only as a throw on the
  first request. Those three are back on the compiler, pinned by
  `rate-limit.decorator.typetest.ts`. App-wide dimensions stay complete by
  type: they are the base a route merges onto.

  One case stays runtime-only and the guard still throws for it, naming
  the dimension: a key-only override on a dimension name that no
  `RATE_LIMIT_DEFAULTS_TOKEN` registers — names are author-chosen strings
  with no closed set. Verified in a full `rockets-auth` app (it boots,
  then answers `500`), so this is not a bare-core-only window.
  A boot-time audit rule for it was **considered and rejected**:
  `RouteAuditService` is provided by `RocketsCoreModule` and would resolve
  one app-wide defaults value, while the guard resolves the one visible to
  the module declaring each controller — so the audit would abort the boot
  of correct apps that register defaults in a feature module, which is the
  false-positive class the ACL query check already had to fix.
  `CONFIGURATION.md` §7d records the decision.

- **A decoy body field no longer defeats the per-account rate limit.**
  The auth counter key read `email ?? username`, and guards run BEFORE
  pipes, so the body still carries keys the route's schema strips: a
  `{ username, password }` login with a rotating `email` minted a fresh
  counter per request. The 10/min per-`(ip, account)` limit never saw two
  attempts against the same username, leaving only the 1000/min ceiling
  between a password-guessing loop and one victim's account — a 100x
  weakening, triggered by one extra field. `RateLimitOptions.key` may now
  return SEVERAL keys, counted independently under that dimension's limit
  (deduplicated), and the auth key function returns one per account field
  present. The routes whose body names NO account (`/token/refresh`,
  `PATCH /me/password`, the passcode-only recovery steps, invitation
  acceptance) key that dimension on the IP explicitly — the same decoy
  otherwise replaced their IP fallback, taking `/token/refresh` from
  20/min to the 1000/min ceiling. Not a regression — the deleted
  `AuthAccountThrottlerGuard` had the same logic — but the swap was the
  moment to fix it. Found in external review; the account-less half in
  adversarial review of the fix.

- **`X-RateLimit-Reset` agrees with `Retry-After`.** `Retry-After`
  correctly used the latest reset among the rejected dimensions;
  `X-RateLimit-Reset` came from the reported dimension, and when two
  dimensions both reject they both report `remaining: 0`, so the tie-break
  picked whichever came first. A client blocked for an hour by the `ip`
  ceiling saw a reset one minute out next to `Retry-After: 3600`. Both
  headers now state the same instant on a rejection.

- **The rate-limit counter key is no longer logged.** A store outage
  wrote `Rate limit store failed for key "<dimension>:<ip>::<account>"` at
  error level — on the auth routes, every attempted account address plus
  the client IP, into whatever aggregator the app ships to. The message
  now carries the dimension name and a stable 8-hex digest, which
  correlates repeat failures without naming anyone.

- **The auth throttling store cannot be swapped from outside.**
  `RocketsAuthRateLimitModule` documented that an app providing
  `RATE_LIMIT_STORE_TOKEN` itself would share one store with the auth
  routes. It does not: the module provides that token locally, and a
  module-local provider wins over a global one in its own injector — so
  the app gets its store for its routes and this one for auth, two stores,
  and a multi-instance deployment keeps per-process auth limits while the
  operator believes Redis is wired. The comment now says
  `throttling.store` is the way, and `throttling.maxKeys` was added for
  the same reason (`RATE_LIMIT_MAX_KEYS_TOKEN` is constructed in this
  module's injector, so it had no way in from options).

- **`InMemoryRateLimitStore` is bounded.** It never freed an entry, and
  the counter key on the routes it protects carries an attacker-supplied
  account field — guards run BEFORE pipes, so that value is unvalidated
  and bounded only by the body parser. Every request on a public login /
  signup / recovery / OTP route therefore inserted a permanent map entry,
  and the coarse per-IP ceiling could not stop it: each admitted request
  carries a NEW account value, so growth happened *inside* the policy.
  The store now enforces a hard key cap (100k, constructor-overridable or
  `throttling.maxKeys` on the auth registration) and evicts in
  least-recently-used order: every `consume` re-inserts its key at the
  back of the map, so eviction drops from the front and expired windows
  drift there on their own. **Revised in review** — the first cut swept
  the whole map and then sorted it by expiry on every request past the
  cap, which made the flood the cap exists for pay O(n log n) on the
  event loop (measured 1.8 ms per request at 20k keys), and ordering by
  expiry evicted the coarse per-IP CEILING first: it is created on
  request one of a flood and only updated after that, so within one
  window length it is the soonest to expire. The account-rotation traffic
  the ceiling exists to stop was what reset the ceiling. LRU keeps a hot
  key by construction and the eviction loop is bounded by the overflow —
  one entry per request at the cap. The "dropped a live window" warning
  is coalesced to one message a minute (it fired per request in steady
  state, an outage of its own). The auth key function
  also bounds the account field, hashing anything over 128 chars so one
  request cannot insert a multi-kilobyte key. Not a regression —
  `@nestjs/throttler`'s own storage map never evicted either — but it is
  Rockets' default store now. Found in adversarial review.

- **A generated recursive-definition name can no longer collide with an
  author's component id.** The qualifier named a lifted `z.lazy()` inner
  object with a counter (`TreeDtoRef0`) — guessable, and an author schema
  legitimately carrying that id made the outcome depend on route scan
  order: author converted first, the generated name silently stepped
  aside; generated first, the document build aborted blaming a
  request/response split that does not exist. Generated names are now
  derived from the definition's transitive content under a reserved prefix
  (`RocketsRef_<8 hex>`), so they stay out of the author namespace by
  construction and are stable for as long as the shape is. The
  residual deliberate collision — an author id equal to an
  already-generated hash name — is a precise error naming the mechanism
  and the fix, in either conversion order. Found in external review.

- **`npm install @concepta/rockets-auth` resolves on default npm.**
  `@nestjs/throttler@6.5.0` — the latest published version, unchanged even
  on its master branch — caps its peers at `@nestjs/common ^11.0.0`, so a
  clean install against Nest 12 answered `ERESOLVE`. This predates the
  Nest 12 line (`main`'s `12.0.0-alpha.5` fails identically); the
  packed-consumer gate never saw it because it installed with
  `--legacy-peer-deps`.

  Throttler is replaced by core's own rate-limit port, extended for the
  job: `@RateLimit` and `RateLimitGuard` now support **named dimensions**
  enforced together (`RATE_LIMIT_DEFAULTS_TOKEN` carries app-wide
  dimensions; a route override merges **per field** by dimension name, so
  tightening `limit` keeps the dimension's `key`). Auth keeps its exact
  policy: a coarse per-IP ceiling no route overrides, and fine
  per-`(ip, account)` limits per route — the four pre-existing throttling
  e2e blocks (limit, per-account isolation, proxy-aware IP buckets,
  `throttling: false`) pass unchanged against the new engine, and the
  per-field merge is pinned by unit tests that fail against a
  whole-dimension merge (which silently shared the fine counter across
  accounts). **Breaking**: `extras.throttling` is now
  `false | { ip?, default?, store? }` (windows in `windowMs`), replacing
  the pass-through of `@nestjs/throttler`'s option surface;
  `@nestjs/throttler` leaves the dependency tree. The consumer gate runs
  WITHOUT `--legacy-peer-deps` — a default `npm install` of the published
  tarballs is now the enforced contract. Rate-limit store keys gained a
  `<dimension>:` prefix, so counters reset once on upgrade.

- **`scope: false` / `owner: false` no longer skip the ancestor-chain
  check (IDOR).** Both flags dropped `PathScopeGuard` outright. The guard
  does two separable things: it verifies the addressed chain (the parent
  exists, is visible to its own hooks, and — at three levels or more —
  actually contains the middle row) and it verifies ownership. Only the
  second is an access-control opt-in; a request naming a row through a
  parent that does not contain it is malformed whoever sends it.

  Ancestor route params are declared `disabled: true`, so they never
  reach `buildWhere` and cannot substitute for the check. The result was
  that `/parents/A/children/CHILD_OF_B/notes` served `CHILD_OF_B`'s rows
  whenever the deep resource opted out, where the scoped route answers
  `404`.

  `PathScopeGuard` now takes an optional `ownerColumn` and is attached to
  every sub-resource. Without it the guard skips the actor requirement
  and the owner clause but still performs the parent lookup with the
  parent's hooks replayed. **Behaviour changes for existing apps using
  either flag**: a missing parent is now a `404` rather than an empty
  list, a parent hidden by its own hooks stays hidden, and a mismatched
  ancestor is refused. An owner-less route still serves actor-less
  requests. Pinned by four e2e tests including a depth-3 probe.

  Two review follow-ups. The chain guarantee at depth three runs through
  the MIDDLE level's `PathScopeHook`, so a middle resource with
  `scope: false` left its children reachable through any existing
  grandparent id — a hole opened by a switch two levels up, on a resource
  whose own routes look correct. `defineResource` now REFUSES a
  `scope: false` sub-resource that declares `subResources`; the e2e that
  pinned the hole as "the documented limit" pins the 404 instead.
  **Breaking for an app that nests under an unscoped level**: the
  definition throws, naming the segment and the two ways out. And the
  always-attached guard is new surface on an owner-less nested route:
  with no `ownerColumn` it runs for unauthenticated callers too, so a
  public nested route answers `404` for a missing parent where before no
  guard was attached at all — a parent-existence oracle unless the app
  gates the route with its own auth guard.

- **A second recursive schema no longer aborts the OpenAPI document.**
  `z.toJSONSchema` names a definition it had to extract but cannot name —
  the inner object of a `z.lazy()` recursion is the usual one —
  positionally, as `__schema0`, and the counter restarts for every schema
  converted. Two unrelated recursive schemas in one app therefore both
  claimed `__schema0`, and the second one aborted document generation with
  a shape-mismatch error that blamed the request/response split instead of
  the name. The converter now names those definitions from their
  transitive content (`RocketsRef_<hash>`; originally a counter, then
  qualified with the owning component id, then content-only — see the two
  entries below) and rewrites every `$ref` that pointed at
  them, `#/$defs/…` and `#/definitions/…` included — Swagger normalises
  those prefixes only after the converter returns, so matching just
  `#/components/schemas/…` left the document referencing a component that
  no longer existed. A name changes when the definition's own content
  changes — not because an unrelated recursive schema was declared
  elsewhere, and not because a route was added in a different order.

- **A discriminated union is documented as one.** `z.toJSONSchema` renders
  `z.discriminatedUnion()` as a bare `oneOf`, dropping the tag that makes
  it discriminated: a generated client had to try each branch in turn
  instead of switching on the property. When every branch is named with
  `withOpenApi()` — OpenAPI allows `discriminator` only over `$ref`
  branches — the converter now emits `discriminator` with an explicit
  `mapping`, which is required rather than cosmetic: the implicit form
  matches the tag value against the COMPONENT name, and `'circle'` is not
  `'CircleDto'`. A union with even one unnamed branch is left alone,
  because a partial mapping would document some tags and silently drop the
  rest. Matching is by branch set, not by component name — the same union
  node is reached under an operation's generated wrapper id and emitted
  under the authored response id.

- **Entity hooks bound to a key no resource registers now fail the boot
  (issue #69 review).** `@EntityHook({ entity })` bakes
  `deriveEntityKey(entity)` into its spec, while the repository adapter
  stamps the resource's REGISTRATION `key` onto the hook context — and
  matching is an exact string compare. `defineResource({ entity:
  PetEntity, key: 'pets' })` therefore registered the entity as `pets`
  while a hook on that same resource matched `pet`: the hook silently
  never fired, nothing warned, the app booted clean, and for
  `TenantScopeHook`/`OwnerScopeHook` that is a total fail-OPEN — every
  actor sees every tenant's rows. `buildAppRegistrationPlan` now runs
  `validateEntityHookBindings`, which rejects the mismatch at boot naming
  the hook, both keys, and both remedies; a hook bound to an entity no
  bundle registers is rejected too. Sibling helpers (`defineHook`,
  `AfterCreateReloadHook`) already failed loudly on the same mismatch via
  an unresolvable `@InjectDynamicRepository` token — scoping hooks have no
  such dependency, which is exactly why they needed this. For a resource
  that must keep a custom `key`, `EntityHookOptions` (and
  `TenantScopeOptions`) gained `entityKey` to bind the hook to the key in
  use. Scope: generated CRUD bundles — resource-level `hooks`,
  per-operation `operations[op].hooks`, and sub-resources. Hooks
  registered as bare providers on a `defineModuleResource` slice, or
  applied by a hand-written `@UseHooks`, are outside what the planner
  sees. `CrudResource.meta` gained `hooks` to carry them to the planner,
  and `getEntityHookBinding(hookClass)` is exported for the same purpose.

- **`hashIdempotentRequest` collapsed non-JSON values, replaying the
  WRONG response (issue #59 follow-up).** The walker's generic-object
  branch read `Object.keys(value)`, which is `[]` for a `Date` — so
  every date serialised to `{}` and two requests differing only by a
  date hashed IDENTICALLY. The documented pattern hashes `ctx.input`,
  i.e. the post-validation value, where a `z.coerce.date()` field is a
  real `Date`, so a second request under the same idempotency key with
  a different date replayed the first request's stored response instead
  of conflicting. `Map`, `Set` and any class instance with no own
  enumerable keys collapsed the same way, and an undefined-valued key
  (which JSON drops on the wire) hashed differently from its absence,
  409-ing a legitimate retry. The walker now honours `toJSON()` first,
  handles `Map`/`Set`/`bigint` explicitly, ignores undefined-valued keys
  like JSON does, and THROWS — naming the offending path — on anything
  it cannot represent faithfully, rather than emitting a placeholder.
  `toJSON` output is TAGGED with the constructor name (a `Date` and the
  ISO string of that date no longer collide), and the walk is bounded by
  a depth cap and a cycle guard, so a deeply nested or self-referencing
  body raises the same named error instead of a `RangeError` 500.

- **A valid webhook signature with garbage appended was ACCEPTED.**
  `Buffer.from(x, 'hex')` decodes greedily and stops at the first
  invalid pair, so `<digest> + "ZZZZ"` decoded to exactly the digest's
  bytes, passed the length guard, and verified true. Not forgeable — an
  attacker still needs the real digest — but a signature with infinitely
  many valid spellings is malleable, and anything keyed on the header
  value inherits that. The header's shape is now validated before
  decoding.

- **Webhook signature verification swallowed configuration faults.** The
  `try/catch` around the digest documented an impossible condition
  (`Buffer.from(x, 'hex')` does not throw — it truncates, and the length
  guard is what rejects a malformed header) while silently turning the
  faults `createHmac` DOES throw on — an empty/missing secret, an
  unsupported algorithm — into `false`, i.e. a permanent 401 with
  nothing in the logs. Those now throw; only bad signatures return
  `false`. `secret` widened to `string | undefined` on both option types
  so `process.env.X` can be passed straight through instead of through a
  `!` the type system cannot check (source-compatible for existing
  callers). A `Buffer` secret — reachable only via a cast — now throws
  where it previously verified.

- **Round-4 review findings.** The module-export walk now merges each
  dynamic host's static and dynamic imports and exports before descending,
  matching Nest's scanner across three-level and cross-half re-export
  chains. Route-audit ids carry version/host qualifiers
  (`GET /widgets [v1]`), so one `allow` entry can no longer exempt a
  public v1 AND a guarded v2 of the same path; an entry matching more
  than one route fails closed. `RouteAuditService` is EXPORTED under the
  same `routePolicy` condition that registers it — registered-but-
  unexported satisfied `app.get()` and failed real consumer DI.
  `FreeFormJson` (and the serialization option constants) are exported
  from the package root the README documents; the e2e now imports them
  through the root barrel so the example cannot drift again.
- **Nested relation leak closed (adversarial review).** The outbound
  serialization options had dropped upstream's `strategy: 'excludeAll'`
  to serve free-form JSON columns — which made an `@Expose()`d relation
  without `@Type()` emit the FULL child row (`owner.passwordHash`)
  where the projection previously yielded `{}` — reachable wherever
  rows are PLAIN objects (Firestore and other plain adapters, JSON
  columns, handler-returned data); TypeORM-hydrated instances emptied
  either way. The strategy is
  restored; `@FreeFormJson` is required on the RESPONSE DTO as well as
  the input, and the leak is pinned by tests that fail if the strategy
  is ever dropped again.
- **`acl` + a manual `AccessControl*` decorator on one operation now
  fails at definition time** (operation resources; CRUD keeps the
  documented plan-time limitation). Grant metadata is last-write-wins,
  so the combination silently REPLACED a possibly tighter hand-written
  grant.
- **The route audit recognises class-level `AccessControlQuery`** —
  upstream enforces it via `getAllAndMerge([class, handler])`, and
  auditing only the handler aborted the boot of correctly-enforced apps
  under `requireAclQuery`.
- **CRUD-vs-CRUD route collisions are checked in operation-free apps**
  — an early return had gated the whole check on "any operation bundle
  exists", so two CRUD bundles claiming one route booted clean until an
  unrelated operation resource joined the app.
- A throwing custom error serializer falls back to the default envelope
  instead of replacing every error response with the adapter's bare 500.
- Nested class-validator failures on operation inputs name the failing
  field (`child.street: ...`) instead of answering `message: []`.
- Hidden-by-read-hook columns no longer reappear on create responses
  (`AfterCreateReloadHook` now drops keys the read view removed).
- Route-collision analysis matches Express's case-insensitive routing;
  handlers with request-scoped dependencies resolve `REQUEST` correctly;
  an uninspectable (throwing) `forwardRef` import refuses handler
  auto-registration loudly instead of risking a silent duplicate;
  `path-to-regexp` is pinned exactly to the router's own version.

- **Duplicate `typeorm` copies now fail with an actionable error
  (issue #70).** `@nestjs/typeorm` uses the `DataSource` **class object
  itself** as its default DI token, so a second copy of `typeorm`
  registers the provider under one token and looks it up under another —
  surfacing only as `Nest could not find DataSource element`, with
  nothing pointing at the cause. `defineTypeOrmRepository().forRoot()`
  now compares the `DataSource` it resolved against the token
  `@nestjs/typeorm` will use and, on a mismatch, names the loaded copies
  and the dedupe command. Exported as `assertSingleTypeOrmInstance()` /
  `hasSingleTypeOrmInstance()` for apps that want to fail earlier.

  The dependency half of that issue was already satisfied — `typeorm` and
  `@nestjs/typeorm` are peer dependencies in this package and in
  `@concepta/nestjs-repository-typeorm` upstream, with no hard
  `dependency` on either anywhere in the chain. A unit test now pins that
  so it cannot regress into a hard dependency.
- **Free-form JSON columns were destroyed on the WRITE path (issue #68).**
  The report described this as a response-serialization problem
  ("persisted correctly, the response strips it"). It is not: the blob
  never reached the database. Bisecting one request — raw body at a
  global interceptor, the DTO at the CQRS command, the payload at a
  `beforeCreate` hook, and the stored row read back — showed the body
  arriving intact and already `{}` by the time the command was built,
  while writing the same blob straight through the repository
  round-tripped perfectly. Every response-side change therefore had no
  effect, because there was nothing left to return.

  The destructive option is `strategy: 'excludeAll'`, not
  `excludeExtraneousValues`. `excludeAll` is recursive: it walks into a
  plain-object property, finds no per-key `@Expose`, and yields `{}`.
  `excludeExtraneousValues: true` alone still drops undeclared top-level
  keys and still projects nested `@Type(() => ChildDto)` properties, so
  the whitelist that makes a response DTO a projection is intact without
  it — verified against both cases.

  Two changes: the CRUD serialize interceptor now runs with
  `excludeExtraneousValues` only inbound and `exposeAll` outbound
  (`ROCKETS_TO_INSTANCE_OPTIONS` / `ROCKETS_TO_PLAIN_OPTIONS`, both
  passed because the settings provider replaces rather than merges), and
  `@FreeFormJson()` marks a property on an **input** DTO so the request
  body survives the ValidationPipe, whose transform options are not
  reachable through the resource config.

  The zod path was never affected: it compiles DTOs from the schema, so
  it already applies the equivalent passthrough for
  `ZodRecord`/`ZodUnknown`/`ZodAny`. A raw `z.record()` is absent from
  zod responses by the deliberate opt-in rule, not by this bug — declare
  `dto: { response: true }` on the field.
- **Sub-resource path scoping ignored the parent's own read hooks (issue #45).**
  `PathScopeGuard` looked the parent up without a repository `ctx`, which
  disabled every hook on that call. A parent hidden by one of its own
  `beforeFindOne` / `afterFindOne` hooks (soft expiry, retention, tenant
  scope) stayed fully reachable through its children: `GET`, `POST` and
  `DELETE` on the nested route all succeeded where the parent's own routes
  returned `404`. The guard now replays the parent resource's `hooks` on a
  detached context that presents the lookup as the parent's OWN read —
  `entity`, `operation: Read`, and the request's route params with `id`
  bound to the row being looked up. The CRUD context is load-bearing, not
  decoration: a hook gated on `getCrudContext(ctx)` (the shape this
  codebase documents) fails OPEN without it, and so does the framework's
  own `PathScopeHook` when a grandchild's guard replays it.
  `PathScopeGuard.for()` takes optional fifth/sixth `parentHooks` /
  `parentSelect` arguments; `defineResource` passes them automatically.
  Documented in `CONFIGURATION.md` §5 ("Which parent-side hooks run during
  path scoping").

  Three consequences are called out there and are worth reading before
  upgrading: a parent hook that **throws** now surfaces on nested routes
  (it never fired there before, and a `Before*` throw reaches the client
  as a `500` through the upstream membrane); the lookup reads the **full
  parent row including eager relations** whenever the parent declares
  hooks, with the new `parentSelect` on `defineSubResource` as the
  opt-out; and `owner: false` drops the guard entirely, so a sub-resource
  that opts out of the ownership check also opts out of parent-side
  visibility. Guard lookups still run before the operation transaction —
  Nest executes guards ahead of interceptors — which is now stated rather
  than implied.
- **`AfterCreateReloadHook` reloaded outside the create's transaction.**
  It called `findOne` with no `ctx`, so `getRepo(ctx)` on the TypeORM
  adapter returned the DEFAULT repository instead of the transaction's —
  a different `EntityManager`. Under `transactional: true` the row is
  still uncommitted, so on any driver that gives a transaction its own
  connection (Postgres, MySQL) the reload found nothing and the eager
  relation silently vanished from the create response. In-memory SQLite
  shares one connection, which is why the existing e2e suite could not
  see it. The hook now forwards its `ctx`, which also means the reload
  runs the entity's own read hooks — so the create response shows what a
  read would show, and a column a read hook hides no longer reappears on
  the way out of a create.
- **Three-level (and deeper) sub-resource nesting returned `500`.** The
  composed `request.params` for a nested sub-resource declared only its
  own `id` and its immediate parent's param, so the upstream query parser
  rejected the grandparent's `:param` with "Error on crud context
  processing". Ancestor params are now declared `disabled: true` —
  validated as route params, but not turned into filters, since only the
  immediate parent's param is a FK column on the entity.
- `RocketsCoreExceptionsFilter` logs through Nest's `Logger` instead of
  `console.error`, on every 5xx — whether traces are printed is the
  consuming app's log-level decision, no longer gated on `NODE_ENV`
  (which is unset in many production containers). Validation errors are
  flattened by a local, typed implementation instead of reaching into
  Nest's private `ValidationPipe['flattenValidationErrors']`.
- `defineSubResource` distinguishes an entity class from a thunk via the
  `prototype` property descriptor (spec-mandated non-writable for ES6
  classes) instead of guessing from its presence; the genuinely ambiguous
  `function () {}` form now throws with guidance instead of silently
  resolving to the wrong interpretation.
- Firestore adapter round-trips `Date` values as native Firestore
  `Timestamp`s. Previously dates were stringified on write and guessed
  back from field names on read (`startsWith('date') || endsWith('At')`),
  so `dateCreated` came back a `Date` while `birthday` came back a string
  — the returned TYPE depended on the field NAME. Native `Timestamp`
  also makes range queries and ordering by date work correctly (ISO
  strings only sorted by lexicographic luck).
  **Storage format change, safe now:** rows written by earlier builds
  hold ISO strings and are no longer converted on read. This is a
  non-issue today — `@concepta/rockets-repository-firestore` has never
  been published to npm (404 on the registry) and the only in-repo
  consumer is the sample app's test stub, so no persisted data exists to
  migrate. Doing this after the first release would have required a
  backfill.
- `InMemoryFirestoreBackend` keeps its store per instance; previously all
  instances in a process shared one module-level `Map`.
- Hook subclass caches (`OwnerScopeHook`, `OwnerStampHook`,
  `PathScopeHook`, `AfterCreateReloadHook`) use `WeakMap` keyed by entity
  class, matching `schema-registry` / `paginated-dto.factory`, so cached
  subclasses no longer pin entity classes for the process lifetime.
- `sample-server-auth` entities updated to the
  `@concepta/nestjs-* 8.0.0-alpha.8` contracts (`IdentityInterface.user`,
  required `passwordHash` / `type` / `description` columns).

### Testing

- **`examples/sample-server`: class-vs-zod parity fixtures retired (RFC
  #104, stage 3).** `test/zod-swagger-golden.e2e-spec.ts`,
  `test/zod-parity.e2e-spec.ts` and their hand-written control resources
  (`__fixtures__/tag-classic-control.ts`,
  `__fixtures__/zod-parity/author-book.control.ts`) compared a class-DTO
  `defineResource` twin against the zod resource. With class-DTO authoring
  retired, the twin is gone; `test/zod-library.e2e-spec.ts` keeps every
  document and runtime assertion against the zod author/book pair alone.
- Package e2e suites run one Jest process per spec file
  (`scripts/run-isolated-e2e.cjs`). Sharing one worker failed ~25% of full
  runs with rotating victims — cumulative process state across ~30 Nest +
  TypeORM app boots; every suite is green in isolation. `forceExit` and the
  barrel-last sequencer were removed (no barrel specs exist; runs exit
  cleanly on their own).
- The e2e-only monkey-patch of `@nestjs/core`'s `DependenciesScanner` and
  `CrudModule.forFeature` was deleted — the upstream sparse-exports bug it
  compensated for is fixed in `@concepta/nestjs-crud 8.0.0-alpha.8`. Suites
  now run against the real framework.
- A core e2e mounts a plain controller next to a `defineResource` CRUD
  resource (so the real `CrudContextOverlay` is registered) and asserts the
  non-CRUD route stays 200, guarding the `SafeCrudContextInterceptor`
  removal against an upstream regression.

### Known limitations

- **Concurrent writes to versioned entities on SQLite answered `500`, not
  `409`, on `@concepta/nestjs-* 8.0.0-alpha.12`.** Every guarded write runs
  its compare-and-swap in its own transaction and TypeORM's SQLite drivers
  share one connection, so the second of two overlapping writes failed with
  `cannot start a transaction within a transaction`, on the same row or on
  different rows. No longer true since `8.0.0-alpha.13`, which queues those
  transactions. Measured again on `examples/sample-server` with
  `better-sqlite3` 12.11.1: 60 of 60 overlapping pairs on one row answer
  `200` and `409`, 30 of 30 on two rows answer `200` twice, and entities
  without a version column answer `200` twice (20 of 20, both cases). No
  update is lost.
- **Bad query input answers `500`, not `400`.** Measured on
  `examples/sample-server` at `@concepta/nestjs-* 8.0.0-alpha.12`:
  `?sort=bogus,ASC` answers `500 REPOSITORY_QUERY_ERROR` and `?select=name`
  answers `500 CRUD_ERROR`, while `?limit=abc` already answers `400`. Two
  more cases reported in #118 — an invalid enum value in a filter, and a
  non-uuid id on a top-level resource — did not reproduce on SQLite (`200`
  and `404` there); they are Postgres-specific and still to confirm. The
  parsing is upstream's.
- **`contains` is case-sensitive and does not escape wildcards.** It
  compiles to `LIKE '%value%'`, so on Postgres it never matches across
  case, and a `%` or `_` inside the value is read as a wildcard.
- **The generated OpenAPI understates the responses.** Create and delete
  are documented as `200` (the routes answer `201` and `204`), and read
  documents no `404`. Upstream owns the response metadata.
- **A stale `If-Match` answers `409`**, by design. A contract that needs
  `412` maps it in the app.
- **Jobs, idempotency and rate limiting ship in-memory adapters only**
  (`in-process-job-dispatch`, `in-memory-idempotency-store`,
  `in-memory-rate-limit-store`). One process, lost on restart; a real
  deployment supplies its own.
- **Storage supports the local filesystem and S3 (or S3-compatible)**
  through the Files SDK bridge. Other providers need a driver.
- Depends on pre-release `@concepta/nestjs-* 8.0.0-alpha.x`; upstream
  interface changes between alphas can break consumers (this release
  absorbs one such change).
- `relation.shape` projections are filtered by the response opt-in rule
  while `f.compute` schemas are only filtered for explicit
  `response: false`; unifying the two is deliberate follow-up work.
- ~~`scripts/run-isolated-e2e.cjs` and the two Babel plugins that adapt
  the ESM-only `@nestjs` v12 dist to Jest's CJS runtime are bridges: the
  planned Vitest migration (native ESM, `pool: 'forks'` isolation)
  removes all of them.~~ Done — see "Testing infrastructure" above.
