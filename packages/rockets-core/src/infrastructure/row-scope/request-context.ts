import type { PlainLiteralObject, Type } from '@nestjs/common';
import { AppContextHost, HooksCtx, OverlayRef } from '@concepta/nestjs-core';
import { getActor, hasOverlayAccessor } from '../../utils/get-actor.helper';

const WithoutRowScopeCtx = new OverlayRef<
  'withoutRowScope',
  PlainLiteralObject
>('withoutRowScope');

/**
 * A copy of `ctx` whose repository calls skip the row scope of the entities
 * they reach, for server code that must read or link rows the caller may
 * not: an approval, a transfer, a report. The transaction, the actor and
 * the route's own hooks stay, so reading through the entity's own resource
 * is still filtered. Never pass it to a read whose rows go back to the
 * caller unchecked.
 */
export function withoutRowScope(ctx: PlainLiteralObject): PlainLiteralObject {
  const unscoped = AppContextHost.from(Object.create(AppContextHost.from(ctx)));
  unscoped.defineOverlay(WithoutRowScopeCtx, {});
  return unscoped;
}

/**
 * Whether `ctx` belongs to a caller: a request (every HTTP and RPC handler
 * gets the hooks overlay, signed in or not) or work that names its actor.
 * A job, a seeder or a call with no `ctx` is neither, so the row scope and
 * the reference check leave it alone, as entity hooks do.
 */
export function hasCaller(
  ctx: PlainLiteralObject | undefined,
): ctx is PlainLiteralObject {
  if (hasOverlayAccessor(ctx) && ctx.supports(WithoutRowScopeCtx)) {
    return false;
  }
  return (
    getActor(ctx) !== undefined ||
    (hasOverlayAccessor(ctx) && ctx.supports(HooksCtx))
  );
}

/** Whether the route behind `ctx` runs `hook` itself. */
export function routeRunsHook(
  ctx: PlainLiteralObject,
  hook: Type<PlainLiteralObject>,
): boolean {
  return (
    hasOverlayAccessor(ctx) &&
    ctx.supports(HooksCtx) &&
    ctx.with(HooksCtx).hooks.some((entry) => entry.hook === hook)
  );
}
