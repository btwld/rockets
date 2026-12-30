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

- `RoutePolicyViolation.rule` adds `'requireAclGuard'` for grant
  metadata with no recognised global authorization guard. App-wide,
  like `requireAuthGuard`; independent of opt-in `requireAcl`.
  `RouteAuditReport.aclGuards` and `RoutePolicy.aclGuards` are the
  recognition list. `ResourceAclPlan.hasGrants` is required.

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

- `@concepta/rockets-core` exports `UserMetadataRepository<Row>`, the one
  user-metadata writer. Core's `UpsertUserMetadataHandler` and auth's
  `USER_METADATA_REPOSITORY_TOKEN` binding both delegate to it, and auth
  can only reach it through a published entry. It is generic over a row
  with `id` and `userId`, so core's audited row and auth's minimal row
  keep their own contracts. Additive; `@concepta/rockets` does not
  re-export it.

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
- The explicit `defineResource` output type `Projection` accepts any
  `z.preprocess` over an object. `z.ZodPreprocess<z.ZodObject>` rejected
  every concrete preprocess, because its reverse transform takes the
  object input contravariantly. A runtime check still requires a real
  `z.preprocess`. The change only widens an unreleased type.
- The unreleased record form of `defineResource` moves custom routes from
  `operations` to `actions: (op) => ({ ... })`. The mixed
  `{ method, output, handler }` object form is removed, not aliased, so
  there is one way to declare a custom route. `RecordResource.actions` now
  holds the authored actions (`RecordActions`), built at app assembly, and
  `RecordResource.crud` carries the shared `acl`. `RecordAction`,
  `RecordActionBuilders`, `RecordActionHooks` and `RecordActions` are
  exported because the public signatures name them. The endpoint-only form
  returns `ZodOperationResource`, the `operationResource` result.
- `OperationContext` gains a required `context` (the request's
  `AppContextHost`). Core constructs every `OperationContext`; a consumer
  that builds one by hand for a test must add it. The builders type their
  `handler` as `BuilderHandler`, whose class `handle` is a function
  property checked under `strictFunctionTypes`; a class whose `handle`
  requires more input or params than its operation declares stops
  compiling, which is the point. `OperationHandler` itself is unchanged,
  so the erased descriptor of `defineOperationResource` still accepts a
  typed class. `BoundBuilders` gains a defaulted third type parameter;
  existing uses are unchanged.
- The types named in a `defineResource` or `operationResource` result
  (`BoundBuilders`, `EffectiveParams`, `OperationRecord`,
  `PendingOperation`, `ZodOperationResource`) are exported from every
  entry point that returns one: core's main entry, `/zod` and the
  `@concepta/rockets` facade. Without that, a consumer emitting
  declarations fails with TS2742 on any exported result.
  `scripts/declaration-emit.test.mjs` installs the built packages and
  emits declarations to keep it that way.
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
