import { ExecutionContext, Inject, Injectable } from '@nestjs/common';
import {
  ContextOverlayInterceptor,
  getAppContext,
} from '@concepta/nestjs-core';
import { RowScopeCtx } from '@concepta/nestjs-repository';
import type { AuthorizedUser } from '../../domain/interfaces/auth-user.interface';

/**
 * Maps the authenticated user to the values rows are scoped by — tenant ids
 * carried as token claims, typically:
 * `(user) => ({ dealerIds: user.claims?.dealers })`.
 *
 * Runs on every authenticated request, and a second time on a sub-resource
 * route whose parent has hooks (once for the parent lookup, once for the
 * route) — keep it a cheap, pure mapping. Nothing from the user reaches the
 * row scope unless it is returned here; `undefined` leaves the scope empty.
 */
export type RocketsRowScopeResolver = (
  user: AuthorizedUser,
) => Readonly<Record<string, unknown>> | undefined;

/** Carries the `rowScope` option; registered only when the app sets it. */
export const ROCKETS_ROW_SCOPE_TOKEN = Symbol('ROCKETS_ROW_SCOPE');

/**
 * The row scope for a request, built one way wherever it is needed:
 * `RowScopeOverlay` below, and `PathScopeGuard`, which runs before
 * interceptors and so cannot read the overlay. Empty when nobody is
 * authenticated, never absent.
 */
export function buildRowScope(
  user: AuthorizedUser | undefined,
  resolve: RocketsRowScopeResolver,
): Readonly<Record<string, unknown>> {
  return (user?.id ? resolve(user) : undefined) ?? {};
}

/**
 * Attaches upstream's `RowScopeCtx` overlay to the per-request
 * `AppContextHost`, from the user `AuthServerGuard` placed on `request.user`.
 *
 * Registered only when the app sets `rowScope`, so an app that attaches its
 * own `RowScopeCtx` is left alone. Once registered it defines the overlay on
 * every HTTP request, empty when there is no user, and immutable: an absent
 * overlay could be supplied later in the request, by code that is not the
 * authenticated user's. The freeze is shallow, so an array the resolver
 * passes through is still the one on the user: do not mutate it.
 */
@Injectable()
export class RowScopeOverlay extends ContextOverlayInterceptor {
  readonly ref = RowScopeCtx;

  constructor(
    @Inject(ROCKETS_ROW_SCOPE_TOKEN)
    private readonly resolve: RocketsRowScopeResolver,
  ) {
    super();
  }

  attach(context: ExecutionContext): void {
    // HTTP only. Other transports have no request object here; leaving the
    // overlay undefined there still denies, since `getRowScope` reads `{}`.
    if (context.getType() !== 'http') return;
    const req = context.switchToHttp().getRequest<{ user?: AuthorizedUser }>();
    getAppContext(req).defineOverlay(
      this.ref,
      buildRowScope(req.user, this.resolve),
      { immutable: true },
    );
  }
}
