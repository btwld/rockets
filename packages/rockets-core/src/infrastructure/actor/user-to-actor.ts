import type { ExecutionContext, PlainLiteralObject } from '@nestjs/common';
import type { RoleActorInterface } from '@concepta/nestjs-core';
import type { AccessActorResolverInterface } from '@concepta/nestjs-access-control';
import type { AuthorizedUser } from '../../domain/interfaces/auth-user.interface';

/**
 * The actor for an authenticated user: a person acting through their
 * roles. Built one way wherever Rockets needs it — the default access
 * control `actorResolver`, the actor overlay registered when access control
 * is off, and `PathScopeGuard`'s parent lookup.
 */
export function userToActor(user: AuthorizedUser): RoleActorInterface {
  return {
    kind: 'role',
    roles: (user.userRoles ?? []).map((entry) => entry.role.name),
    userId: user.id,
  };
}

/**
 * The app's effective actor resolver, registered with access control:
 * its configured `actorResolver`, or `rocketsActorResolver`. Code that
 * needs the actor before the route's overlay runs (`PathScopeGuard`)
 * injects it, optionally, and falls back to `rocketsActorResolver`, the
 * resolver the overlay uses when access control is off.
 */
export const ROCKETS_ACTOR_RESOLVER_TOKEN = Symbol('ROCKETS_ACTOR_RESOLVER');

/**
 * Reads the user the authentication guard put on `request.user`. Over HTTP
 * only: on other transports the "request" is a payload the sender controls,
 * so nobody is acting until the caller defines `ActorCtx` itself.
 */
export const rocketsActorResolver: AccessActorResolverInterface = {
  async actorFor(
    _ctx: PlainLiteralObject,
    context?: ExecutionContext,
  ): Promise<RoleActorInterface | undefined> {
    if (context?.getType() !== 'http') return undefined;
    const user = context
      .switchToHttp()
      .getRequest<{ user?: AuthorizedUser }>()?.user;
    return user?.id ? userToActor(user) : undefined;
  },
};
