# Changelog

## Unreleased

### Changed

- **Breaking:** `OwnerScopeHook`, `TenantScopeHook`, `f.owner()` and hooks
  marked `rowScope: true` state their entity's row scope. It applies to
  relations into the entity and to calls from other resources, and a written
  foreign key must name a readable row (`400`). Exposed to-one relations are
  nullable. Added: `rowScope` on `@EntityHook` and as `defineHook`'s third
  argument, `withoutRowScope`, `EntityRelation`, the `federation` option, and
  the optional `relationsOf` on `RocketsRepositoryAdapterInterface`. The steps
  are in the root `CHANGELOG.md`.
- **Breaking:** an empty filter (`Where.or()` with no arguments, a compound
  with no conditions, `Where.never()`) matches no rows. Leave the clause out
  when you mean "no filter".
- **Breaking:** the required peers `@concepta/nestjs-core` and
  `@concepta/nestjs-repository` are `8.0.0-alpha.16`. See the root
  `CHANGELOG.md` and `api/public-api-policy.md` for every step.
  - Repository adapters implement `register(entities)`;
    `RepositoryBootstrap`, `isRepositoryBootstrap` and
    `RepositoryModuleInterface` are removed.
  - Access control takes CASL grants (`settings: { grants }`).
    `requireAclGuard`, `RoutePolicy.aclGuards`, `RouteAuditReport.aclGuards`
    and `ResourceAclPlan.hasGrants` are removed; `requireAcl` is on whenever
    `accessControl` is set. Added: `AccessControlExempt`,
    `RouteAuditEntry.aclExempt`, and `AuthBootstrapContributions.accessControl`
    for an integration's access control. Soft delete and restore grant their
    own actions, and a sub-resource grant runs before the parent lookup.
  - The actor is upstream's `{ kind: 'role', roles, userId }`. Removed:
    `ActorType`, `WithActor`, `ActorContext`, `ActorOverlay`. Added:
    `getActorUserId`, `userToActor`, `rocketsActorResolver`.
  - Generated writes on an entity with a version column, zod or hand-written
    class, are transactional by default; `transactional: false` opts out.
    Direct repository calls still open their own `TransactionScope`.
- **Breaking:** Node `^22.14.0 || >=24.11.0` is the minimum supported runtime
  (was `>=20.19.0`). Upgrade Node before updating.
- **Breaking:** the `rowScope` option replaces `actor: { metadata }`, and
  tenant claims travel in upstream's `RowScopeCtx` instead of on the actor.
  - Removed: `RocketsActorOptions` and `Actor.metadata`.
  - Changed: `TenantIdsResolver`, the `resolve` of `TenantScopeHook` and
    `TenantStampHook`, receives `{ scope, actor }` (`TenantIdsResolverInput`)
    instead of the actor.
  - Added: `getRowScope(ctx)`, the `RocketsRowScopeResolver` type, and a
    re-export of `RowScopeCtx`.
  - Core attaches the overlay to every request, immutable, and `{}` when
    nobody is authenticated. `PathScopeGuard` builds the same row scope for
    its parent lookup, so sub-resources of a tenant-scoped parent keep
    working. No actor still means no rows.
  - Without `rowScope` core attaches nothing, so an app may attach its own
    `RowScopeCtx`. Setting both fails every request.

  Rename the option and return the values directly:
  `rowScope: (user) => ({ dealerIds: user.claims?.dealers })`. Change
  `resolve: (actor) => …` to `resolve: ({ scope, actor }) => …`, and
  `getActor(ctx)?.metadata?.x` to `getRowScope(ctx).x`. Check resolvers that
  TypeScript does not: one left as `(actor) => …` reads `actor.id` as
  `undefined`, and a lookup by an undefined id can return every tenant.
- **Breaking:** relations load through explicit joins, never eagerly.
  - Removed: `RocketsRelationFieldMeta.eager`.
  - `expose: true` implies `include: 'default'`, so list and read join the
    relation; `expose` with `include: 'never'` throws at definition time.
    The exposed target must be a registered entity.
  - A resource that joins relations re-reads its update and replace
    results with those joins. A repository may answer a write with a row
    it re-read without relations, as TypeORM does; the exposed relation
    then went missing from the response. The re-read costs one query per
    write, runs the entity's read hooks again, and runs before the
    resource's own after-write hooks. It is skipped when the store cannot
    join (Firestore, or only federated relations). Soft delete and restore
    responses are not re-read and can still omit relations.
  - Reloads look the row up by its primary key columns, not only `id`.
  - `AfterCreateReloadHook.for(entity, joins?)` reloads with the joins;
    `reloadAfterCreate` passes the sub-resource's own. Without one of them a
    create response leaves the relation out.
  - `PathScopeGuard` reads a hooked parent with the parent's joins, so
    its hooks see the same row the parent's read returns.

  Drop `eager` from relation meta, and from `@ManyToOne` / `@OneToMany`
  options in hand-written entities, and declare the relation on the
  resource instead. A computed field that reads two relations deep needs a
  read hook that loads the second level; see the sample's
  `PetTagsLoadHook`.
- **Fixed:** `EntityHookBase.afterFindAndCount` and the `defineHook`
  `afterFindAndCount` take and return `[rows, total]`, the tuple the
  repository passes. The `{ data, total }` type never matched it, so a
  hook written against the type read `undefined`.

## 0.1.0-alpha.4 - 2026-12-29

### Security

- **Grant metadata without an authorization guard fails the boot.**
  `AccessControlGrant` is inert unless a recognised global ACL guard
  reads it. That check is `requireAclGuard` — the sibling of
  `requireAuthGuard`, not a reuse of `requireAcl` (which still means
  "every authenticated route carries a grant"). Opt out of the default
  `AccessControlGuard` with `appGuard: false` only when a replacement
  is actually registered and listed in `routePolicy.aclGuards`.
  **Breaking:** the check is always on, so an app whose routes carry
  grant decorators but which configures no access control at all — or
  a built-in-auth app that sets `accessControl.appGuard: false` — now
  fails the boot instead of serving those routes unenforced.
- **CSRF is enforced for the cookie that authenticated a write.** `CsrfGuard`
  checks every state-changing request a reported cookie authenticated, not
  only `@AuthSession()` routes, and verifies the token against that cookie.
  `AuthAttemptResult` success gains an optional `cookie: { name, value } |
  null`; a cookie adapter declares `static readonly usesCookieCredential =
  true` and reports it on every success. **Breaking:** a declared cookie
  adapter fails the boot (`requireCsrf`) unless the built-in `CsrfGuard` runs
  globally after `AuthServerGuard`, and `AuthServerGuard` answers `500` to a
  cookie write it cannot verify.

### Changed

- **New required peer dependency.** When upgrading to alpha.4, install or
  pin `@concepta/nestjs-core@8.0.0-alpha.12` in your application. Using the
  same version throughout the dependency tree keeps Nest injection tokens
  consistent.
- **One user-metadata writer.** `UpsertUserMetadataHandler` delegates to
  `UserMetadataRepository`, now exported. It drops server-managed fields, pins
  the caller's `userId`, keeps the existing primary key and forwards `ctx`.
  Top-level `undefined` is stripped on create as well as update.

### Fixed

- **`operationResource` deadlines cover resolution, dispatch and output
  validation.** A stalled request-scoped provider or async output validator no
  longer holds the response past `deadlineMs`, a handler never starts after its
  request was cancelled, and an async output refinement runs once.
- Share `@concepta/nestjs-repository` as a peer to fix versioned writes.

## 0.1.0-alpha.3 - 2026-09-23

### Changed

- **`requireAuthGuard` is on by default (issue #126).** A missing
  `routePolicy` used to enforce nothing. Core now merges
  `{ requireAuthGuard: true }` under the declared policy, so
  `routePolicy: {}` still requires a recognised authentication guard.
  Opt out with `{ requireAuthGuard: false }`. Per-route `requireAuth`
  stays opt-in.

### Fixed

- **A hook's return value is honoured in both authoring styles (issue
  #135).** Upstream applies the original payload LAST when merging a
  hook's result, so a hook that returned a new object lost its own
  corrections on any field the payload already carried. `defineHook` had
  a private work-around; a hand-written `@EntityHook` class had none.
  `@EntityHook()` now owns the merge-back for the fourteen object-shaped
  channels — seven `before*` and seven `after*`. Mutating in place still
  works, returning a new object now works, and a partial return cannot
  drop a column. `entity-hook-merge-back-parity.spec.ts` derives that
  list from upstream's real membrane behaviour.

  The list channels (`afterFind`, `beforeCreateMany`, `afterCreateMany`)
  are merged by POSITION upstream and cannot shrink: returning 2 of 3
  rows yields a duplicated row. Documented in the README; scope a list in
  `beforeFind` / `beforeFindAndCount`. No generated route is affected —
  the CRUD list route reads through `findAndCount`.

- **Channel parity and decoration-time skip (issue #136).** The parity
  suite compares `LIFECYCLE_DECORATORS`, `EntityHookFns` and the
  passthrough base as one set. `@EntityHook()` throws when a
  `before*`/`after*` method has no decorator instead of `continue`.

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

- **`strictInput` on zodResource body operations (issue #79).** Opt-in per-op
  flag that rejects unknown top-level JSON keys with `400` instead of silently
  stripping them. It applies to the derived input projection or an `input`
  override, and is only valid on `create`, `update`, and `replace`.
- **`operationResource` (issue #43 / #50).** Typed non-CRUD endpoints beside
  `zodResource`: Zod input/output → DTO + OpenAPI, generated Nest controller,
  auth/`public`, optional `transactional`, function or injectable `handle`
  handlers. Authoring surface: callback `operations(op)` with `op.read` /
  `op.write` / `op.delete` (method-constrained); path defaults to the operation
  key; `ctx.params` typed from base + op path. **`output` is required** (schema
  or `false`); optional `params` zod validates path params; cross-resource
  route collisions fail in `buildAppRegistrationPlan`. OpenAPI query field types
  come from Zod (`z.toJSONSchema`). Wired through
  `resources[]` as `ResourceKind.Operation`. Operation resources accept
  `acl` at resource and operation level (issue #51); an op with neither
  `acl` nor a manual grant decorator is open to any authenticated user.
  Cursor / SSE / binary / raw JSON /
  idempotency / external-client scaffolds remain follow-ups.
- `compileDtoClass` and `namedZodDto` are exported from the public
  `@concepta/rockets-core/zod` subpath.
- `AuthBootstrapContributions`, allowing an auth integration to carry its owned
  resources, metadata contract, repository, and guard preference.
- `defineAuthAdapter()`, which registers and exports a custom auth adapter from
  a generated host module.

### Changed

- **`requestOverride.body` / `bodyBatch` and resource-level
  `request.body` / `bodyBatch` are checked by `assertNamedSchema`**, like
  `operations.X.input` always was. An unnamed schema on any of the four
  now fails at definition time instead of documenting inline.
- **Upstream `@concepta/nestjs-*` at `8.0.0-alpha.10`.** `RocketsCrudAdapter`
  and `ROCKETS_DISABLE_GUARDS_TOKEN` are **removed** — the first because
  upstream's `CrudAdapter` accepts a create body that validates to `{}`
  (nestjs-modules#466), the second because `isAuthPublic()` from
  `@concepta/nestjs-authentication` reads the metadata without mirroring
  its key. `isAuthPublic` is an OR across the targets it is given, where
  the old `Reflector.getAllAndOverride` was first-defined-wins; the two
  differ only for a raw `SetMetadata(<key>, false)` handler override,
  which `AuthPublic` cannot emit. `AuthServerGuard` no longer injects
  `Reflector`, so a manual
  `new AuthServerGuard(adapters, reflector)` becomes
  `new AuthServerGuard(adapters)`. Generated CRUD request bodies are
  `$ref`'d by upstream itself (nestjs-modules#467), so the two internal
  Swagger shims are gone; the served document is unchanged.
- **A hook throws its own exception again.** `defineHook` no longer
  pre-wraps an `HttpException` as `RepositoryQueryException`, and class
  hooks are no longer asked to throw one directly — the upstream membrane
  preserves the original on `context.originalError` and
  `RocketsCoreExceptionsFilter` walks back to the thrown status.
- **`TransactionScope.run` has no `propagation` option** (removed
  upstream), so every scope fails open; `TransactionRequiredException` is
  gone. A nested `readOnly` contradicting the scope it joins now throws
  `TransactionReadOnlyConflictException` instead of being ignored.

- `RocketsCoreModule` registers `CrudModule.forRoot()` unconditionally (it
  was skipped when the plan had no CRUD resource): auth bootstraps mount
  upstream CRUD controllers outside the plan and used to carry their own
  registration for that case.
- `TransactionScope` is re-exported from the main entry next to `Where` /
  `RepositoryInterface`, so feature packages open transaction scopes without
  depending on `@concepta/nestjs-repository` directly.
- `RocketsCoreModule` re-exports upstream `RepositoryModule`, so
  `TransactionScope` is injectable from any bundle (and from
  `@concepta/rockets-auth`) without a second `RepositoryModule.forRoot`.
- **A `{ schema }` parameter must be reached by a `StandardSchemaValidationPipe`
  — checked at boot.** Nest installs no pipe for `@Body/@Query/@Param({ schema })`,
  so a hand-written route that forgets `@UsePipes(new
  StandardSchemaValidationPipe(rocketsSchemaValidation))` documents the body
  and validates nothing. `RouteAuditService` is now always registered (and
  exported); its `requireSchemaPipe` check runs with or without a
  `routePolicy` and names the controller, handler and parameter. The policy
  rules stay opt-in; `routePolicy.allowUnvalidatedSchema` exempts a route
  validated by a pipe the audit cannot recognise. `RouteAuditEntry` gains
  `unvalidatedSchemaParams`.
- **A create payload that validates to zero keys is a valid create.** The
  body already passed the input schema, so `{}` is a valid create whenever
  the schema accepts it (all-server-stamped sub-resources). Rockets
  shipped a `RocketsCrudAdapter` override for this; upstream
  `8.0.0-alpha.10` fixed it (nestjs-modules#466) and the override was
  removed again — see the alpha.10 entry under *Changed*.
- **Legacy validators removed (RFC #104, stage 6).** `class-validator`,
  `class-transformer` and `nestjs-zod` are no longer peers or dependencies;
  `compileDtoClass` / `namedZodDto` (`/zod`) are gone. The packed-consumer
  check installs no validation library beside `zod`.
- **`operationResource` / `defineOperationResource` on the native engine
  (RFC #104, stage 5).** `CompiledOperationDescriptor.inputSchema` /
  `output` and `OperationResourceDefinition.paramsSchema` are zod schemas
  (`inputDto` / `paramsDto` gone); the generated controller validates
  through Nest's per-route Standard Schema pipe (`operationBodySchema`
  guards the payload shape), validates output inline, documents from the
  schema bridge. `classValidatorErrorsToDetails` and the generated-DTO brand
  are removed; planner component-id uniqueness covers operation schemas.
- **Schema engine (RFC #104, stage 4).** Upstream `8.0.0-alpha.9`, Nest
  `12.0.0-alpha.6`; `zod` is a dependency of the main entry. `defineResource`
  `dto` / per-op `input` / `output` / `paginated` are named zod schemas
  (`withOpenApi(schema, id)`); CRUD bodies validate through Nest's per-route
  Standard Schema pipe with `rocketsSchemaValidation` (`details[]` on every
  `400`); responses are serialized by the response schema; the Swagger
  document `$ref`s named schemas through `createRocketsStandardSchemaConverter`
  (installed by `SwaggerUiService.createDocument`). New exports:
  `rocketsSchemaValidation`, `withOpenApi`, `paginatedSchema`,
  `createBatchSchema`, `assertNamedSchema`, `assertFailClosedResponse`,
  `buildPaginatedSchema`, `readSchemaId`, `isOpenApiBridged`,
  `createRocketsStandardSchemaConverter`, `SchemaValidatorConflictCheck`,
  `validateWithSchema`; zod subpath: `f.date()`, `buildResponseSchema`,
  `JsonEncoded`, `ZodResourceSchemas`, `SchemaProjections.compute`.
  `RocketsUserMetadataConfig` is `{ entity, updateSchema, responseSchema,
  repository? }`; `defineZodUserMetadata` returns it. `f.createdAt` /
  `updatedAt` / `deletedAt` are `z.date()`; a response-exposed
  `z.iso.datetime()` throws at definition time; `f.compute` returns
  `z.output<schema>`. `zodResource(...).zod.schemas` replaces `.zod.dtos`.
  Planner `validateSchemaIdUniqueness` rejects two schema instances under one
  component id. The exceptions filter vendors `mapHttpStatus` (removed
  upstream) and no longer reads `context.validationErrors` (gone upstream).
  Upstream `CrudInitApiBody` stamped generated CRUD request bodies as an
  inline `ApiBody({ schema })` that Swagger merged over the route's own
  `@Body({ schema })` (conceptadev/nestjs-modules#467); Rockets worked
  around it in `createDocument` until `8.0.0-alpha.10` stamped
  `ApiBody({ standardSchema })` instead. Create / update / replace bodies
  are `$ref`'d to `${Name}CreateDto` / `UpdateDto` / `ReplaceDto` like
  every response.
- `@nestjs/config` dropped (RFC #104, stage 1). `RocketsCoreModule` and
  `SwaggerUiModule` register their default settings as plain providers
  (`ROCKETS_CORE_SETTINGS_DEFAULTS_TOKEN`, `SWAGGER_UI_DEFAULT_SETTINGS_TOKEN`)
  instead of `registerAs` + `ConfigModule.forFeature`; `ConfigModule` is no
  longer re-exported by either module. Consumers keep passing `settings` as
  before.
- The existing generated-CRUD Standard Schema request bridge now uses the
  official `@standard-schema/spec` contract instead of a local partial copy.
- Core always provides the auth-adapter collection token, including for an
  empty chain, so metadata-free and guard-disabled compositions still boot.
- `AuthServerGuard` recognizes the upstream class-level public-route sentinel.
- The built-in user-metadata CQRS handlers are registered per handler: each one
  is used only when `userMetadata` is configured or that specific handler is
  overridden through `handlers`. Previously, overriding one handler also pulled
  in the other built-in, which fails to resolve the user-metadata repository
  when no metadata contract exists.
- Node.js 20.19 is the minimum supported runtime: the build is CommonJS and
  loads the ESM Nest 12 / `@concepta/nestjs-*` 8 line through `require(esm)`
  (Node 20.18 fails with `ERR_REQUIRE_ESM`; `engines` says `>=20.19.0`).

### Added (rate limiting)

- **Named dimensions on the rate-limit port.** `@RateLimit` accepts a
  policy (`{ [name]: { limit, windowMs, key? } }`; the flat form stays as
  sugar for `default`), `RATE_LIMIT_DEFAULTS_TOKEN` supplies app-wide
  dimensions, and `RateLimitGuard` enforces every merged dimension against
  its own counter. Merging is per field by dimension name — handler over
  class over defaults — so a route override that only tightens
  `limit`/`windowMs` keeps the dimension's `key`; the whole-dimension
  merge it replaces silently swapped an account-composite key for the
  per-IP default (pinned by unit tests). A route with no `@RateLimit`
  metadata stays a no-op even when defaults exist; `disabled: true` on
  the defaults turns the guard off app-wide. Store keys gained a
  `<dimension>:` prefix — counters reset once on upgrade.

### Fixed

- **`PathScopeGuard` is attached to every sub-resource; `ownerColumn` is
  optional.** `scope: false` and `owner: false` used to drop the guard
  entirely, which also dropped the ancestor-chain check — at depth 3+ a
  middle row addressed through the wrong ancestor was served, because
  ancestor route params are `disabled` and never reach `buildWhere`. The
  flags now drop the ownership clause only. Breaking for apps on either
  flag: a missing or hook-hidden parent is a `404`, and a mismatched
  ancestor is refused.

- **`f.date()` no longer coerces `null` / booleans to the epoch.** Bare
  `z.coerce.date()` turned `null`, `false`, `true` and `0` into 1970 and
  persisted it. `f.date()` now rejects anything that is not an ISO string,
  a numeric timestamp (the documented trade-off) or a `Date` with a `400`
  addressed at the field. OpenAPI still documents `string/date-time` and
  keeps the field in `required`; `unwrapField` sees through the guard
  pipe so column mapping and projections are unchanged.
- **`assertFailClosedResponse` walks every wrapper.** It only knew
  objects, arrays, optional / nullable / default, pipes, lazies and
  unions; an open object inside an intersection, tuple, record / map /
  set value, `.readonly()`, `.catch()` or any other single-child wrapper
  passed the check and shipped the whole row. The walk now reads every
  node that can hold a schema (single-child wrappers through their shared
  `innerType` slot, so a wrapper zod adds later is covered too). The
  hand-supplied paginated envelope (`dto.paginated`,
  `operations.list.paginated`) is checked as well — it was only checked
  for a name.
- **Hidden columns stay hidden through every wrapper, on every response
  path (PR #105 review).** The projection only rebuilt objects, arrays and
  optional / nullable, and only under `f.compute()`; a hidden column below
  a union, intersection, pipe, readonly or lazy stayed declared and reached
  the wire (`f.compute(z.union([nested, fallback]))` shipped
  `nested.secret`), and a JSON column or an exposed relation whose schema
  nested one shipped it too. Union, intersection, pipe (both sides),
  readonly, nonoptional and lazy (memoized per instance — a recursive
  schema no longer overflows the stack) are rebuilt on all three paths;
  `.default()` / `.catch()` hand their payload over WITHOUT running the
  inner schema and are therefore rejected at definition time when a hidden
  column sits below them, like discriminated union, tuple, record, map and
  set. The same strip runs on an `operationResource` output (the fourth
  response path); a TOP-LEVEL `.default()` on a field with a hidden column
  is rejected at definition time rather than silently dropped, and a
  top-level `z.preprocess` is kept (the field is stripped with its wrappers,
  not peeled and partially re-applied); `.prefault()` is rebuilt (its
  payload runs through the inner schema). A HAND-WRITTEN response schema
  (`dto.response`, `operations.*.output`, `dto.paginated`,
  `userMetadata.responseSchema`) is not projected and keeps the author's
  component id, so a hidden field inside it is rejected at definition time
  with a pointer at `.omit()` (`assertNoHiddenFields`, exported for
  consumers that hand a schema to upstream CRUD directly — `rockets-auth`
  runs it on `userCrud.model` / `roleCrud.model`). The route audit
  applies the same rule to a hand-written route's
  `@SerializeOptions({ schema })` (`RouteAuditEntry.hiddenResponseField`,
  failing the boot under `requireClosedResponse`). An `op.sse()` operation
  declares no `output` at all, so nothing is serialized — or stripped —
  there by design.
- **The fail-closed walker's pass-through memo caches only `true`.** A
  memo that stored an in-progress `false` as a final answer made the
  verdict depend on visit order and failed OPEN: the same schema reported
  nothing when the branch that closed a cycle came first. `true` is the
  only sound memo for a monotone predicate; termination comes from a
  per-walk in-progress set. Regressions pin both field orders and a
  warm-then-probe run over shared instances. Trade-off: without a `false`
  memo the walk explores every simple path, so a deeply shared diamond
  inside a pipe's OUT side is exponential in its depth — contrived for a
  response schema, and a boot-time cost only.
- **`assertFailClosedResponse` walks the IN side of a transform.** An
  ordinary `.transform()` is a pipe whose object sits on the IN side and
  whose OUT is the transform node, which strips nothing;
  `z.object({...}).passthrough().transform(v => v)` passed the check and
  shipped the undeclared keys. The IN side is walked whenever the OUT
  passes (some of) its input through — `transform`, `any`, `unknown`,
  `custom`, or any composite holding one of those below it (wrappers,
  unions, arrays, object properties, record values, intersections, nested
  pipes); a pipe whose OUT is a real schema (`z.pipe(open, closed)`)
  strips on the way out and still passes.
- **Computed fields strip hidden columns at every depth.** A `dto:
  { response: false }` column two or more levels down a `f.compute()`
  shape (an object inside an optional object inside an array) was kept;
  the strip is recursive now.
- **One OpenAPI component, one side.** The document converter rejects a
  schema instance documented as both a request (`@Body({ schema })`) and
  a response (`ApiResponse({ standardSchema })`): zod's input and output
  JSON Schemas differ by construction, and last-wins documented one side
  with the other's shape silently. Give the response its own
  `withOpenApi()` id. The same check covers NESTED named schemas: they
  reach the document as definitions of whatever embeds them, and one
  nested id emitted with two different shapes (reached from a request
  and from a response) is an error instead of a last-wins merge.
- **Hand-written responses get the fail-closed check too.** The always-on
  route audit reads `@SerializeOptions({ schema })` on every route and
  fails the boot as `requireClosedResponse` when that schema has an open
  object anywhere (`.passthrough()` / `.catchall()`) — the check generated
  resources already get at definition time. `RouteAuditEntry.openResponseSchema`
  carries the path.
- **`requireSchemaPipe` has its own exemption list.** `allow` /
  `allowControllers` exempt a route from the POLICY rules; they no longer
  switch the always-on schema-pipe check off as a side effect. A route
  validated by a pipe the audit cannot recognise is listed in
  `routePolicy.allowUnvalidatedSchema` (route ids). An entry matching more
  than one discovered route fails the boot (`staleAllow`), like `allow`.
- **A generated CRUD body without a schema fails the boot.** Upstream wires
  the validation pipe from the OPERATION-level `request.body` only; a body
  declared at controller level documents the route and validates nothing,
  and no `{ schema }` on the parameter meant `requireSchemaPipe` could not
  see it. The audit now reports it (`RouteAuditEntry.unvalidatedCrudBody`)
  and fails the boot under the same rule — the defect class behind the
  admin update bodies in `rockets-auth`.
- **Report: responses documented but not serialized.**
  `RouteAuditEntry.unserializedResponseSchemas` lists the statuses a route
  documents with `@ApiResponse({ standardSchema })` while serializing
  through no `@SerializeOptions({ schema })` — a documentation-only
  contract, visible in `audit()`; not enforced.
- **`/me` metadata handlers forward the request context (BREAKING for
  handler overrides).** `UpsertUserMetadataCommand` and
  `GetUserMetadataQuery` take `ctx` as their FIRST argument
  (`new UpsertUserMetadataCommand(ctx, userId, data)`,
  `new GetUserMetadataQuery(ctx, userId)`); the built-in handlers forward
  it to every repository call (entity hooks run, the write joins the
  request transaction) and pin `userId` from the caller on the update
  branch. Apps overriding `upsertUserMetadata` / `getUserMetadata` or
  dispatching these directly add the context (`getAppContext(req)`).
- **Migration notes.** A hand-written route carrying BOTH an explicit
  `@ApiBody({ schema })` and a named `@Body({ schema })` is now documented
  from the `@Body` schema (the explicit inline body, including its
  `description` / `examples`, is dropped) — keep one source. `allow` /
  `allowControllers` no longer exempt `requireSchemaPipe`; use
  `allowUnvalidatedSchema`.

### Removed

- **Class-DTO era (RFC #104, stage 4).** `createPaginatedDto`, `FreeFormJson`,
  `ROCKETS_TO_INSTANCE_OPTIONS` / `ROCKETS_TO_PLAIN_OPTIONS`,
  `ZodBodyValidationInterceptor` (+ its `APP_INTERCEPTOR`), `whitelistedFromDto`,
  `UserUpdateDto` / `UserResponseDto` / `RoleNameDto` / `UserRoleItemDto`,
  `PersistenceRow`, `ZodResourceDtos`, the unused `BaseUserDto` /
  `BaseUserCreateDto` / `BaseUserUpdateDto` / `BaseUserMetadata*Dto` classes,
  the `serialization` block passed to `CrudModule.forRoot`, `zod` as an
  optional peer (it is a dependency now).
- **`@concepta/rockets-core/standard-schema` and `/standard-schema/swagger`
  subpaths (RFC #104, stage 2).** `StandardSchemaModule`,
  `createStandardSchemaDto`, `createStandardSchemaResponseDto`,
  `allowStandardSchemaKeys`, `StandardSchemaAwareValidationPipe`,
  `StandardSchemaDtoValidationPipe`, `StandardSchemaResponse`,
  `ApiStandardSchemaResponse`, `withStandardSchemaResponseArrays`,
  `getStandardSchema` and the DTO brands are gone — no consumer, and Nest
  12 provides the same natively (`@Body({ schema })` +
  `StandardSchemaValidationPipe`, `@SerializeOptions({ schema })`,
  `ApiResponse({ standardSchema })`). Generated DTOs (`compileDtoClass`)
  no longer stamp `@Allow()` on their keys (#83 shim): a foreign
  `ValidationPipe({ whitelist: true })` must not sit in front of a
  schema-validated route. `isStandardSchema` / `getCarriedStandardSchema`
  now live in `src/common/utils/standard-schema.util.ts` (internal, not
  exported).
- **`SafeCrudContextInterceptor`** public export. Upstream
  `@concepta/nestjs-crud@8.0.0-alpha.8` already skips non-CRUD handlers in
  `CrudContextOverlay.attach()`; Rockets uses `CrudModule.forRoot` directly.
- `createStubAuthBootstrap()`. It had become an alias for `defineAuthAdapter()`,
  which produces the same host module and additionally accepts imports,
  controllers, providers, exports, and `contributes`. Replace
  `createStubAuthBootstrap(Adapter)` with `defineAuthAdapter(Adapter)`.
