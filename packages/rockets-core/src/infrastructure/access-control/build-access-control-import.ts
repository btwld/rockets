import { DynamicModule, type Provider, type Type } from '@nestjs/common';
import {
  AccessControlModule,
  type CanAccess,
} from '@concepta/nestjs-access-control';
import { RocketsAccessControlConfig } from '../config/interfaces/rockets-core-options-extras.interface';
import { rocketsActorResolver } from '../actor/user-to-actor';

/**
 * Builds the `AccessControlModule.forRoot` import from a
 * {@link RocketsAccessControlConfig}. Shared by `RocketsCoreModule` and
 * `rockets-server-auth` so both wire access control identically.
 *
 * The config is upstream's, forwarded as is, with two Rockets defaults:
 * `actorResolver` reads the authenticated user Rockets' guard put on the
 * request (`rocketsActorResolver`), and `queryServices` gains every
 * `acl.query` service a bundle declared.
 */
/** Injection token a provider registers under. */
function providerToken(provider: Provider<CanAccess>): unknown {
  return typeof provider === 'function' ? provider : provider.provide;
}

export function buildAccessControlImport(
  config: RocketsAccessControlConfig,
  collectedQueryServices: ReadonlyArray<Type<CanAccess>> = [],
): DynamicModule {
  const { queryServices: _queryServices, ...upstream } = config;

  const declared = config.queryServices ?? [];
  // Compared by TOKEN, not by provider object. An app registering
  // `{ provide: OwnerCanAccess, useClass: TestOwnerCanAccess }` would not
  // match the bare class, so appending it would shadow that deliberate
  // `useClass` — in Nest the last provider for a token wins.
  const declaredTokens = new Set(declared.map(providerToken));
  const merged = [
    ...declared,
    ...collectedQueryServices.filter((service) => !declaredTokens.has(service)),
  ];

  return AccessControlModule.forRoot({
    actorResolver: rocketsActorResolver,
    ...upstream,
    ...(merged.length ? { queryServices: merged } : {}),
  });
}
