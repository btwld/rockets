import { CoreModule, createSettingsProvider } from '@concepta/nestjs-core';
import {
  ConfigurableModuleBuilder,
  DynamicModule,
  Provider,
  Type,
} from '@nestjs/common';
import { APP_INTERCEPTOR, DiscoveryModule, Reflector } from '@nestjs/core';
import { CqrsModule } from '@nestjs/cqrs';
import { RepositoryModule } from '@concepta/nestjs-repository';
import { CrudModule } from '@concepta/nestjs-crud';
import {
  AccessContextOverlay,
  AccessControlService,
} from '@concepta/nestjs-access-control';
import { AccessControlCrudPolicy } from '@concepta/nestjs-access-control/optional/crud';
import { rocketsActorResolver } from './infrastructure/actor/user-to-actor';
import { AuthUserContextOverlay } from '@concepta/nestjs-authentication';
import type { RocketsResourceConfig } from './domain/interfaces/rockets-resource.interface';
import {
  buildAppRegistrationPlan,
  type AppRegistrationPlan,
} from './infrastructure/resource/aggregate-resources';
import {
  AUTH_ADAPTERS_TOKEN,
  ROCKETS_CORE_SETTINGS_TOKEN,
} from './rockets-core.constants';
import type { AuthBootstrap } from './domain/interfaces/auth-bootstrap.interface';
import type { AuthAdapterInterface } from './domain/interfaces/auth-adapter.interface';
import { RAW_OPTIONS_TOKEN } from './rockets-core.tokens';
import { RocketsCoreOptionsInterface } from './infrastructure/config/interfaces/rockets-core-options.interface';
import { RocketsCoreOptionsExtrasInterface } from './infrastructure/config/interfaces/rockets-core-options-extras.interface';
import { RocketsCoreSettingsInterface } from './infrastructure/config/interfaces/rockets-core-settings.interface';
import {
  ROCKETS_CORE_SETTINGS_DEFAULTS_TOKEN,
  rocketsCoreDefaultConfig,
} from './infrastructure/config/rockets-core-options-default.config';
import { AuthServerGuard } from './infrastructure/guards/auth-server.guard';
import {
  COOKIE_CSRF_WIRING_TOKEN,
  CookieCsrfWiring,
} from './infrastructure/auth/cookie-csrf-wiring';
import {
  DEFAULT_ROUTE_POLICY,
  RouteAuditService,
  ROCKETS_ROUTE_POLICY_TOKEN,
  type RoutePolicy,
} from './infrastructure/audit';
import {
  ROCKETS_ROW_SCOPE_TOKEN,
  RowScopeOverlay,
} from './infrastructure/interceptors/row-scope.overlay';
import { SchemaValidatorConflictCheck } from './infrastructure/validation/schema-validator-conflict.check';
import { UpsertUserMetadataHandler } from './application/commands/handlers/upsert-user-metadata.handler';
import { GetUserMetadataHandler } from './application/queries/handlers/get-user-metadata.handler';
import { RelationReferenceHook } from './infrastructure/hooks/relation-reference.hook';
import {
  SCOPED_RELATION_KEYS,
  ScopedRelationsCheck,
} from './infrastructure/row-scope/scoped-relations.check';
import { SwaggerUiModule } from './common';
import { buildAccessControlImport } from './infrastructure/access-control/build-access-control-import';

export const {
  ConfigurableModuleClass: RocketsCoreModuleClass,
  OPTIONS_TYPE: ROCKETS_CORE_OPTIONS_TYPE,
  ASYNC_OPTIONS_TYPE: ROCKETS_CORE_ASYNC_OPTIONS_TYPE,
} = new ConfigurableModuleBuilder<RocketsCoreOptionsInterface>({
  moduleName: 'RocketsCore',
  optionsInjectionToken: RAW_OPTIONS_TOKEN,
})
  .setExtras<RocketsCoreOptionsExtrasInterface>(
    { global: true },
    definitionTransform,
  )
  .build();

export type RocketsCoreOptions = typeof ROCKETS_CORE_OPTIONS_TYPE;
export type RocketsCoreAsyncOptions = typeof ROCKETS_CORE_ASYNC_OPTIONS_TYPE;

/**
 * Where `RocketsCoreModule.forRoot(Async)(...)` turns options into a real Nest module.
 *
 * Why this exists:
 * - Nest’s config builder already gives us a `definition` (imports/exports) that
 *   wires the async `RAW_OPTIONS_TOKEN` factory. **We must keep that first** —
 *   otherwise options injection silently breaks.
 * - On top of that, Rockets adds the “Rockets stack” (CQRS, hooks, repos, CRUD, swagger)
 *   and a little startup validation for `resources` (`buildAppRegistrationPlan`).
 *
 * What it does, in order:
 * 1) `buildAppRegistrationPlan` → figures out the CRUD configs to import and which
 *    entity repos must exist for the generated resources.
 * 2) `createCoreImports` → registers supporting modules + the CRUD + swagger wiring.
 * 3) `createCoreProviders` → auth provider, global interceptors, core CQRS handlers, etc.
 * 4) `createCoreExports` → re-exports tokens and anything resources need app-wide.
 */
function definitionTransform(
  definition: DynamicModule,
  extras: RocketsCoreOptionsExtrasInterface,
): DynamicModule {
  const {
    imports: defImports = [],
    providers = [],
    exports: defExports = [],
  } = definition;

  // Figure out the CRUD configs to register + the repository wiring plan +
  // any Nest module slices contributed by `defineModuleResource()` bundles.
  // Relation targets resolve through the entity index built from every
  // bundle's entities + `userMetadata.entity`, so junction tables and
  // lookup rows declared via `defineModuleResource({ entities: [...] })`
  // are first-class targets.
  const routePolicy = buildRoutePolicy(extras);
  const plan = buildAppRegistrationPlan({
    resources: extras.resources ?? [],
    repository: extras.repository,
    userMetadata: extras.userMetadata,
    accessControl: extras.accessControl !== undefined,
  });

  return {
    ...definition,
    global: extras.global ?? true,
    imports: [...defImports, ...createCoreImports(extras, plan)],
    controllers: [],
    providers: createCoreProviders({ providers, extras, plan, routePolicy }),
    exports: createCoreExports({ exports: defExports, plan, extras }),
  };
}

/** Provides what the repository registrations resolve from the container. */
class RowScopeModule {
  static register(
    registrations: AppRegistrationPlan['entityRegistrations'],
  ): DynamicModule {
    const resolvers = registrations
      .flatMap((entry) => entry.entities)
      .flatMap(({ rowScope }) =>
        rowScope?.access === 'scoped' ? [rowScope.resolver] : [],
      );
    return {
      module: RowScopeModule,
      providers: [
        ...resolvers,
        RelationReferenceHook,
        ScopedRelationsCheck,
        {
          provide: SCOPED_RELATION_KEYS,
          useValue: registrations.flatMap((entry) =>
            entry.entities.map((row) => row.key),
          ),
        },
      ],
      exports: resolvers,
    };
  }
}

function createCoreImports(
  extras: RocketsCoreOptionsExtrasInterface,
  plan: AppRegistrationPlan,
): NonNullable<DynamicModule['imports']> {
  const imports: NonNullable<DynamicModule['imports']> = [
    CqrsModule.forRoot(),
    // Register hooks *before* repositories, otherwise repository-level hooks
    // won’t be wired and will quietly do nothing. RocketsAppModule provides
    // the hook feature (HookResolverService) globally.
    CoreModule.forRoot(),
  ];

  // One registration for every adapter: each adapter's `register()`
  // receives every row the plan routed to it (`defineResource()` and
  // `defineModuleResource()` bundles, `extras.userMetadata.entity`), so
  // an adapter that owns the connection (TypeORM) builds it once with the
  // full entity set. `forRoot` binds row scope, authority and hooks to
  // every repository it registers; `forFeature` makes each key injectable
  // through this global module.
  imports.push(
    RepositoryModule.forRoot({
      adapters: [...plan.entityRegistrations],
      imports: [RowScopeModule.register(plan.entityRegistrations)],
      ...(extras.federation ? { federation: extras.federation } : {}),
    }),
  );
  const repositoryKeys = plan.entityRegistrations.flatMap((entry) =>
    entry.entities.map((row) => row.key),
  );
  if (repositoryKeys.length > 0) {
    imports.push(RepositoryModule.forFeature(repositoryKeys));
  }

  // Nest module slices contributed by `defineModuleResource()`. Each is an
  // inline DynamicModule so the consumer composes the feature at the
  // call site instead of writing a `@Module` class just to host metadata.
  for (const featureModule of plan.nestModules) {
    imports.push(featureModule);
  }

  // CRUD engine, registered once and unconditionally: auth bootstraps
  // (`rockets-auth` signup / admin modules) mount upstream CRUD controllers
  // outside the plan, so an app with no `defineResource()` still needs it.
  // Upstream `CrudContextOverlay.attach()` no-ops on handlers without CRUD
  // metadata (nestjs-crud `5249672`), so mixed CRUD + custom controllers
  // share this one `CrudModule.forRoot()` safely.
  //
  // With access control on, CRUD's request policy is upstream's
  // `AccessControlCrudPolicy`: it refuses a `filter`, `or`, `sort` or `s`
  // naming a field the caller may not read, and a write body touching a
  // field they may not write, under the grant the route let them in on.
  imports.push(
    extras.accessControl
      ? CrudModule.forRootAsync({
          inject: [AccessControlService],
          useFactory: (accessControl: AccessControlService) => ({
            settings: {},
            requestPolicy: new AccessControlCrudPolicy(accessControl),
          }),
        })
      : CrudModule.forRoot({
          settings: {},
        }),
  );
  for (const resource of plan.crudResources) {
    imports.push(CrudModule.forFeature(resource));
  }

  // Swagger UI is registered here so all Rockets entrypoints share the same docs
  imports.push(
    SwaggerUiModule.registerAsync({
      inject: [RAW_OPTIONS_TOKEN],
      useFactory: (opts: RocketsCoreOptionsInterface) => ({
        documentBuilder: opts.swagger?.documentBuilder,
        settings: opts.swagger?.settings,
      }),
    }),
  );

  for (const bootstrap of normalizeAuthBootstraps(extras.auth)) {
    if (bootstrap.forRoot !== undefined) {
      imports.push(bootstrap.forRoot());
    }
  }

  // Access control is opt-in: no `accessControl` config → no ACL module,
  // guard, or provider is registered at all.
  if (extras.accessControl) {
    // Bundle-declared `acl.query` services are merged with any the app
    // listed itself, so a resource cannot declare a query service and
    // then 500 at request time because nobody registered it.
    imports.push(
      buildAccessControlImport(
        extras.accessControl,
        plan.accessControlQueryServices,
      ),
    );
  }

  // `RouteAuditService` injects DiscoveryService/MetadataScanner, which
  // only exist once DiscoveryModule is imported. The service is always
  // registered (its schema-pipe check needs no policy).
  imports.push(DiscoveryModule);

  return imports;
}

function createCoreSettingsProvider(): Provider {
  return createSettingsProvider<
    RocketsCoreSettingsInterface,
    RocketsCoreOptionsInterface
  >({
    settingsToken: ROCKETS_CORE_SETTINGS_TOKEN,
    optionsToken: RAW_OPTIONS_TOKEN,
    settingsKey: ROCKETS_CORE_SETTINGS_DEFAULTS_TOKEN,
  });
}

function createCoreProviders(options: {
  providers?: Provider[];
  extras?: RocketsCoreOptionsExtrasInterface;
  plan: AppRegistrationPlan;
  routePolicy: RoutePolicy;
}): Provider[] {
  const providers: Provider[] = [
    ...(options.providers ?? []),
    rocketsCoreDefaultConfig,
    createCoreSettingsProvider(),
    Reflector,
  ];

  const authBootstraps = normalizeAuthBootstraps(options.extras?.auth);
  providers.push(...buildAuthChainProviders(authBootstraps));

  // Gate each handler on its own override, falling back to the built-in only
  // when a metadata contract exists. The defaults inject the user-metadata
  // dynamic repository, which is registered only via `userMetadata` — pulling
  // one in because the *other* handler was overridden would fail DI at boot.
  const hasUserMetadata = options.extras?.userMetadata !== undefined;
  const userMetadataProviders: Provider[] = [];

  const upsertUserMetadata =
    options.extras?.handlers?.upsertUserMetadata ??
    (hasUserMetadata ? UpsertUserMetadataHandler : undefined);
  if (upsertUserMetadata !== undefined) {
    userMetadataProviders.push(upsertUserMetadata);
  }

  const getUserMetadata =
    options.extras?.handlers?.getUserMetadata ??
    (hasUserMetadata ? GetUserMetadataHandler : undefined);
  if (getUserMetadata !== undefined) {
    userMetadataProviders.push(getUserMetadata);
  }

  // The bootstrap audit always runs, and so does a policy: authentication
  // is asserted by DEFAULT. A missing `routePolicy` used to mean "check
  // nothing", so the app that forgot its guard and the app that
  // deliberately has none booted identically — and only one of them meant
  // it. Now the second one writes `requireAuthGuard: false`.
  //
  // MERGED, not defaulted with `??`: a declared policy is a statement
  // about the rules it names, never a waiver of the ones it does not.
  // `routePolicy: {}` and `routePolicy: { authGuards: [MyGuard] }` are
  // both non-nullish, so `??` would have handed them the old fail-open
  // behaviour — with nothing in the diff to show a reviewer that security
  // had just been switched off.
  //
  // Contribution-carrying bootstraps never reach here (core rejects them
  // above), so guard classes contributed by `providesAppGuard`
  // integrations are merged into the policy by the SERVER composition
  // before forwarding.
  const routeAuditProviders: Provider[] = [
    RouteAuditService,
    { provide: ROCKETS_ROUTE_POLICY_TOKEN, useValue: options.routePolicy },
  ];

  // The interceptor is registered only with the option. An app that attaches
  // its own immutable `RowScopeCtx` would otherwise throw on every request,
  // whichever of the two came second.
  const rowScope = options.extras?.rowScope;
  const rowScopeProviders: Provider[] = rowScope
    ? [
        { provide: ROCKETS_ROW_SCOPE_TOKEN, useValue: rowScope },
        { provide: APP_INTERCEPTOR, useClass: RowScopeOverlay },
      ]
    : [];

  return [
    ...providers,
    ...routeAuditProviders,
    ...rowScopeProviders,
    AuthServerGuard,
    // Makes the authenticated user available to the CRUD system (`@AuthUser()` in upstream v8).
    // (When you use the full auth module, that module may register the same thing — don’t double up.)
    { provide: APP_INTERCEPTOR, useClass: AuthUserContextOverlay },
    // Defines upstream's `ActorCtx` ("who is acting") for hooks and audit.
    // With access control on, `AccessControlModule` registers this same
    // overlay from its `actorResolver`, so a second one would only repeat
    // the work.
    ...(options.extras?.accessControl
      ? []
      : [
          {
            provide: APP_INTERCEPTOR,
            useFactory: () => new AccessContextOverlay(rocketsActorResolver),
          },
        ]),
    // Rejects a global StandardSchemaValidationPipe at boot: every Rockets
    // route validates with its own per-route pipe, a global one would run
    // each body through the schema twice.
    SchemaValidatorConflictCheck,
    // Built-in user-metadata CQRS (override in `extras.handlers` if you need to customize storage)
    ...userMetadataProviders,
    ...(options.extras?.providers ?? []),
    ...extractResourceProviders(options.plan.crudResources),
  ];
}

/**
 * The effective route policy: the defaults, then `requireAcl` whenever
 * `accessControl` is configured (a grant decorator guards only the route
 * it is on, so a route without one is open), then what the app declared,
 * which wins, so `routePolicy: { requireAcl: false }` turns it off.
 */
function buildRoutePolicy(
  extras: RocketsCoreOptionsExtrasInterface,
): RoutePolicy {
  return {
    ...DEFAULT_ROUTE_POLICY,
    ...(extras.accessControl ? { requireAcl: true } : {}),
    ...extras.routePolicy,
  };
}

function createCoreExports(options: {
  exports: DynamicModule['exports'];
  plan: AppRegistrationPlan;
  extras?: RocketsCoreOptionsExtrasInterface;
}): DynamicModule['exports'] {
  const exports: NonNullable<DynamicModule['exports']> = [
    ...(options.exports ?? []),
    RAW_OPTIONS_TOKEN,
    AUTH_ADAPTERS_TOKEN,
    COOKIE_CSRF_WIRING_TOKEN,
    ROCKETS_CORE_SETTINGS_TOKEN,
    AuthServerGuard,
    // Re-exported so `TransactionScope` and the repository layer's other
    // providers are injectable through this (global) module from bundles
    // and `rockets-auth` without a second registration.
    RepositoryModule,
  ];

  // The service is always registered, so it is always exported: a
  // registered but unexported provider only satisfies `app.get()` — a
  // consumer module's `inject: [RouteAuditService]` failed DI (review
  // round 4).
  exports.push(RouteAuditService);

  // A sub-resource's `PathScopeGuard` is instantiated in the CRUD feature
  // module that owns the route, not here, so it only sees what this module
  // exports. Unexported, its optional injection of the row-scope mapping
  // would resolve to nothing and the parent lookup would silently run
  // without a row scope. Exported only when registered — Nest rejects
  // exporting a provider that does not exist.
  if (options.extras?.rowScope) {
    exports.push(ROCKETS_ROW_SCOPE_TOKEN);
  }

  // Re-export per-resource providers (custom handlers, hooks) so the rest of the
  // app can inject them without importing every feature module twice.
  for (const resource of options.plan.crudResources) {
    exports.push(...(resource.providers ?? []));
  }

  // Re-export each `defineModuleResource()` slice as a whole module so its
  // own `exports` propagate outward. Nest does not allow re-exporting a
  // provider from a transitively-imported module by class reference — it
  // does allow re-exporting the imported module, which carries its
  // exported providers along. Without this, a provider exported by a
  // module resource would be invisible to the `inject: [...]` factory of
  // `RocketsModule.forRootAsync`.
  for (const featureModule of options.plan.nestModules) {
    exports.push(featureModule);
  }

  return exports;
}

/**
 * Collect all Nest providers a resource needs:
 * - CQRS handler classes referenced by CRUD operations
 * - any extra `providers: [...]` attached to the resource
 */
function extractResourceProviders(
  resources?: ReadonlyArray<RocketsResourceConfig>,
): Provider[] {
  if (!resources?.length) return [];

  const providers: Provider[] = [];

  const seen = new Set<Type>();

  for (const resource of resources) {
    // Operation handlers (if present) — this is the normal `defineResource` path
    if ('operations' in resource.crud) {
      for (const op of resource.crud.operations) {
        if (
          'queryHandler' in op &&
          op.queryHandler &&
          !seen.has(op.queryHandler)
        ) {
          seen.add(op.queryHandler);
          providers.push(op.queryHandler);
        }
        if (
          'commandHandler' in op &&
          op.commandHandler &&
          !seen.has(op.commandHandler)
        ) {
          seen.add(op.commandHandler);
          providers.push(op.commandHandler);
        }
      }
    }

    // Any extra classes the resource needs registered (hooks, side-effect services, …)
    providers.push(...(resource.providers ?? []));
  }

  return providers;
}

function normalizeAuthBootstraps(
  input: RocketsCoreOptionsExtrasInterface['auth'] | undefined,
): ReadonlyArray<AuthBootstrap> {
  if (input === undefined) return [];
  const entries = Array.isArray(input) ? input : [input];
  // Core would silently drop these — refuse instead of booting an app that
  // is missing the persistence/guard defaults the integration declared.
  for (const bootstrap of entries) {
    if (
      bootstrap.identity !== undefined ||
      bootstrap.contributes !== undefined
    ) {
      throw new Error(
        'RocketsCoreModule: auth bootstrap "' +
          bootstrap.adapter.name +
          '" carries identity/contributes, which only @concepta/rockets ' +
          '(createServer / RocketsModule) resolves. Use createServer(), or ' +
          'pass userMetadata/repository/resources explicitly to core.',
      );
    }
  }
  return entries;
}

/**
 * Wire `AUTH_ADAPTERS_TOKEN` — adapter instances must be exported from
 * modules core imported (`forRoot`) or reachable globally (built-in auth).
 */
function buildAuthChainProviders(
  bootstraps: ReadonlyArray<AuthBootstrap>,
): Provider[] {
  const chain = bootstraps.map((bootstrap) => bootstrap.adapter);
  return [
    {
      provide: AUTH_ADAPTERS_TOKEN,
      useFactory: collectAdapters,
      inject: [...chain],
    },
    // A singleton value, so injecting it never makes the route audit
    // request-scoped; the audit fills it from the resolved chain.
    { provide: COOKIE_CSRF_WIRING_TOKEN, useValue: new CookieCsrfWiring() },
  ];
}

/**
 * Collects all injected adapter instances into a typed array.
 * Extracted as a named function so it can be unit-tested independently.
 */
export function collectAdapters(
  ...instances: AuthAdapterInterface[]
): ReadonlyArray<AuthAdapterInterface> {
  return instances;
}
