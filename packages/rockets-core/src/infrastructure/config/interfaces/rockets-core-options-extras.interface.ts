import type { DynamicModule, Provider, Type } from '@nestjs/common';
import type {
  AccessControlOptionsInterface,
  CanAccess,
} from '@concepta/nestjs-access-control';
import type { RepositoryModuleInterface } from '@concepta/nestjs-repository';
import type { ResourceInput } from '../../resource/aggregate-resources';
import type { AuthBootstrap } from '../../../domain/interfaces/auth-bootstrap.interface';
import type { RoutePolicy } from '../../audit/route-audit.types';
import type { RocketsRowScopeResolver } from '../../interceptors/row-scope.overlay';
import type { RepositoryBootstrap } from '../../../domain/interfaces/repository-bootstrap.interface';
import type { RocketsUserMetadataConfig } from '../../../domain/interfaces/rockets-user-metadata-config.interface';
import type { AbstractUpsertUserMetadataHandler } from '../../../application/commands/handlers/abstract-upsert-user-metadata.handler';
import type { AbstractGetUserMetadataHandler } from '../../../application/queries/handlers/abstract-get-user-metadata.handler';

/**
 * Opt-in access control configuration.
 *
 * Extends the upstream `AccessControlOptionsInterface` (settings/rules,
 * service, appGuard, appFilter) with `imports` / `queryServices`, which are
 * forwarded to `AccessControlModule.forRoot` so route guards can resolve
 * domain `CanAccess` query services.
 */
export type RocketsAccessControlConfig = AccessControlOptionsInterface & {
  readonly imports?: DynamicModule['imports'];
  /**
   * Extra `CanAccess` providers. Services declared through a bundle's
   * `acl.query` are collected and merged in automatically — this stays
   * for services no bundle declares (shared policies, factory
   * providers).
   */
  readonly queryServices?: Provider<CanAccess>[];
  /**
   * Reject at boot any **generated** authenticated route that carries no
   * ACL grant.
   *
   * Upstream's check-access handler returns `true` for a route with no
   * grant metadata, so a forgotten decorator is an open route no test
   * notices. Turning this on makes that a boot failure instead.
   *
   * **Scope.** Covers CRUD bundles (including sub-resources) and
   * operation resources — everything the planner generates. Does NOT
   * cover `defineModuleResource` controllers, hand-built
   * `RocketsResourceConfig` entries, or controllers owned by other
   * packages (`MeController`, the rockets-server-auth controllers). Those
   * routes never reach the planner, so a passing boot is not a statement
   * about them.
   *
   * Off by default. A hand-written `AccessControl*` entry in a bundle's
   * `decorators` cannot be detected at plan time — the CRUD controller is
   * built downstream, so the metadata does not exist yet. Apps that have
   * migrated to `acl` should turn it on; apps still using manual grants
   * must not.
   */
  readonly enforceGrants?: boolean;
};

export interface RocketsCoreOptionsExtrasInterface
  extends Pick<DynamicModule, 'global'> {
  /**
   * One or more {@link AuthBootstrap} entries in guard priority order.
   * Light auth entries carry `forRoot()` (imported by core after repos).
   * Built-in auth contributes adapter tokens only — the module mounts on
   * the server after core.
   */
  readonly auth?: AuthBootstrap | ReadonlyArray<AuthBootstrap>;
  /**
   * User-metadata config — single source of truth for the entity, the
   * create/update/response DTOs, and optional adapter override.
   */
  readonly userMetadata?: RocketsUserMetadataConfig;
  /**
   * Default persistence adapter (e.g. `TypeOrmRepositoryModule`).
   *
   * Every dynamic-repository registration contributed by `defineResource`
   * or `defineModuleResource` bundles flows through this adapter unless an
   * individual entry sets its own `repository` override.
   *
   * When the value also implements {@link RepositoryBootstrap}, core
   * additionally calls `repository.forRoot(entities)` with the union of
   * every entity registered through `resources[]` and `userMetadata` —
   * letting one factory own *both* the connection and the per-entity
   * registration without leaking an ORM into core.
   *
   * Omit when an upstream module (e.g. rockets-server-auth) already
   * registers all entities the app needs.
   */
  readonly repository?: RepositoryModuleInterface | RepositoryBootstrap;

  readonly providers?: Provider[];

  /**
   * Bundles describing the app's features.
   *
   * Accepts a mix of:
   * - `defineResource()` — CRUD-shaped surfaces (auto-generated controller
   *   + persistence row).
   * - `defineSubResource()` — nested CRUD under a parent path param.
   * - `defineOperationResource()` / `operationResource()` — typed non-CRUD
   *   HTTP endpoints (generated controller; no entity row).
   * - `defineModuleResource()` — non-CRUD features that contribute
   *   persistence rows and/or a Nest module slice
   *   (controllers/providers/exports/imports).
   * - Hand-built `RocketsResourceConfig` — escape hatch for fully manual
   *   CRUD wiring (you must register the entity through another bundle so
   *   Rockets can validate relations).
   */
  readonly resources?: ReadonlyArray<ResourceInput>;

  readonly handlers?: {
    readonly upsertUserMetadata?: Type<AbstractUpsertUserMetadataHandler>;
    readonly getUserMetadata?: Type<AbstractGetUserMetadataHandler>;
  };

  /**
   * Opt-in access control. When set, core registers the upstream
   * `AccessControlModule` with these options; when omitted, no ACL
   * module, guard, or provider is registered at all.
   */
  readonly accessControl?: RocketsAccessControlConfig;

  /**
   * What the app asserts about every HTTP route Nest ends up with.
   *
   * Checked at bootstrap, not at plan time, and therefore over EVERY
   * discovered controller — module resources, hand-built configs, and
   * controllers owned by other packages (`MeController`, every
   * rockets-server-auth route) included. That is the coverage gap
   * `planAccessControl` documents and cannot close from where it runs.
   *
   * **Omitting it means `{ requireAuthGuard: true }`**, not "nothing is
   * enforced". An app that registers no recognised authentication guard
   * fails to boot and is told so. The alternative default — silence —
   * ships an application that answers every request to anyone, which is
   * never what a missing line was meant to express.
   *
   * What you pass is MERGED over that default, never substituted for it:
   * `routePolicy: { requireAcl: true }` still requires the guard. To boot
   * without authentication, say it — `{ requireAuthGuard: false }` — and
   * it is greppable in review.
   *
   * Every other rule stays opt-in. The report is available either way by
   * injecting `RouteAuditService` and calling `audit()`, so a team can
   * see where it stands before committing to more rules.
   */
  readonly routePolicy?: RoutePolicy;

  /**
   * Maps the authenticated user to the values rows are scoped by, such as
   * tenant ids carried as token claims:
   * `(user) => ({ dealerIds: user.claims?.dealers })`.
   *
   * Core attaches what it returns to every request as upstream's
   * `RowScopeCtx`, immutable, and empty when nobody is authenticated.
   * `TenantScopeHook` and `TenantStampHook` hand it to `resolve` as
   * `scope`; any other hook reads it with `getRowScope(ctx)`.
   *
   * Omit it and core attaches nothing, which leaves an app free to attach
   * its own `RowScopeCtx`. Doing both fails every request.
   */
  readonly rowScope?: RocketsRowScopeResolver;
}
