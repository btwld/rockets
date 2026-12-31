import type { PlainLiteralObject } from '@nestjs/common';
import {
  type Actor,
  ActorCtx,
  type AppContextInterface,
} from '@concepta/nestjs-core';
import { RowScopeCtx } from '@concepta/nestjs-repository';
import type { RocketsCrudContext } from '../domain/interfaces/rockets-crud-context.interface';

/**
 * Reads upstream's `ActorCtx` overlay — a role actor (`userId`, `roles`)
 * or a system actor (`name`) — from any object that exposes the
 * `AppContextInterface.with()` accessor — typically the CRUD context the
 * upstream `@Ctx(CrudCtx)` decorator delivers, or any AppContextHost
 * produced outside HTTP (jobs, CLI).
 *
 * Returns `undefined` when no overlay is defined. Hooks consume this when
 * they only need "who".
 */
export function getActor<T extends PlainLiteralObject>(
  context: T | undefined,
): Actor | undefined {
  if (!hasOverlayAccessor(context)) return undefined;
  if (!context.supports(ActorCtx)) return undefined;
  return context.with(ActorCtx);
}

/**
 * The acting user's id: the `userId` of a role actor. A system actor, and a
 * call with no actor, have none — owner hooks match nothing for them.
 */
export function getActorUserId<T extends PlainLiteralObject>(
  context: T | undefined,
): string | undefined {
  const actor = getActor(context);
  if (actor?.kind !== 'role' || actor.userId === undefined) return undefined;
  return actor.userId;
}

/**
 * Reads the row scope — the values rows are filtered by, mapped from the
 * authenticated user by the `rowScope` module option — from the same kinds
 * of context `getActor` accepts.
 *
 * Returns `{}` when the context carries none, so an absent scope and an
 * absent value look the same to the caller: both have to deny.
 */
export function getRowScope<T extends PlainLiteralObject>(
  context: T | undefined,
): Readonly<Record<string, unknown>> {
  if (!hasOverlayAccessor(context)) return {};
  if (!context.supports(RowScopeCtx)) return {};
  // Copied, not returned as is: the overlay object inherits from the context
  // it was read off, so a value the user does not carry would be looked up
  // there — `scope.params` would answer with the route params, which the
  // client controls. Only the overlay's own values are the row scope.
  return { ...context.with(RowScopeCtx) };
}

/**
 * Narrows an open `PlainLiteralObject` repository-hook context into a
 * concrete {@link RocketsCrudContext} when the call originated inside the
 * CRUD pipeline (i.e. has `entity`, `params`, and `operation`). Returns
 * `undefined` for non-CRUD invocations (background jobs, internal repo
 * calls) so hooks can branch declaratively rather than via `as` casts.
 *
 * @example
 * ```ts
 * override beforeFindOne(options, ctx) {
 *   const crudCtx = getCrudContext(ctx);
 *   const petId = crudCtx?.params?.petId;
 *   // ...
 * }
 * ```
 */
export function getCrudContext<
  E extends PlainLiteralObject = PlainLiteralObject,
>(context: PlainLiteralObject | undefined): RocketsCrudContext<E> | undefined {
  if (!context || typeof context !== 'object') return undefined;
  if (
    typeof (context as { entity?: unknown }).entity !== 'string' ||
    typeof (context as { params?: unknown }).params !== 'object' ||
    typeof (context as { operation?: unknown }).operation !== 'string'
  ) {
    return undefined;
  }
  return context as RocketsCrudContext<E>;
}

export function hasOverlayAccessor(
  value: unknown,
): value is AppContextInterface {
  return (
    typeof value === 'object' &&
    value !== null &&
    'with' in value &&
    typeof (value as { with: unknown }).with === 'function' &&
    'supports' in value &&
    typeof (value as { supports: unknown }).supports === 'function'
  );
}
