import { Injectable, type PlainLiteralObject, type Type } from '@nestjs/common';
import {
  InjectDynamicRepository,
  type RepositoryInterface,
  type RepositoryFindOneOptions,
  type RepositoryFindOptions,
} from '@concepta/nestjs-repository';

import { deriveEntityKey } from '../../common';

import type { Actor } from '@concepta/nestjs-core';
import { getActor } from '../../utils/get-actor.helper';
import {
  EntityHook,
  EntityHookBase,
  PassthroughEntityHookBase,
  type EntityHookContext,
  type EntityHookOptions,
} from './entity-hook';

/**
 * Curated toolbox handed to every functional hook. Covers the common
 * needs (the bound entity's repository + the request actor) without the
 * hook author wiring DI by hand. For anything beyond this (injecting an
 * arbitrary service), author a class hook with `@EntityHook` instead —
 * `defineHook` is sugar for the 80% case, not a replacement.
 */
export interface EntityHookTools<E extends PlainLiteralObject> {
  readonly repo: RepositoryInterface<E>;
  readonly actor: Actor | undefined;
}

type Ctx = EntityHookContext | undefined;

/**
 * Lifecycle functions accepted by {@link defineHook}. Mirrors the
 * {@link EntityHookBase} method signatures, with a third `tools` argument.
 * Declare only the keys you need.
 */
export interface EntityHookFns<E extends PlainLiteralObject> {
  beforeFindOne?(
    options: RepositoryFindOneOptions<E>,
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): RepositoryFindOneOptions<E> | Promise<RepositoryFindOneOptions<E>>;
  afterFindOne?(
    entity: E | null,
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): (E | null) | Promise<E | null>;
  beforeFindAndCount?(
    options: RepositoryFindOptions<E>,
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): RepositoryFindOptions<E> | Promise<RepositoryFindOptions<E>>;
  beforeFind?(
    options: RepositoryFindOptions<E>,
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): RepositoryFindOptions<E> | Promise<RepositoryFindOptions<E>>;
  afterFind?(
    entities: E[],
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): E[] | Promise<E[]>;
  beforeCount?(
    options: RepositoryFindOptions<E>,
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): RepositoryFindOptions<E> | Promise<RepositoryFindOptions<E>>;
  afterCount?(
    total: number,
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): number | Promise<number>;
  afterFindAndCount?(
    result: [E[], number],
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): [E[], number] | Promise<[E[], number]>;
  beforeCreate?(
    payload: E,
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): E | Promise<E>;
  afterCreate?(entity: E, ctx: Ctx, tools: EntityHookTools<E>): E | Promise<E>;
  beforeUpdate?(
    payload: E,
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): E | Promise<E>;
  afterUpdate?(entity: E, ctx: Ctx, tools: EntityHookTools<E>): E | Promise<E>;
  beforeReplace?(
    payload: E,
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): E | Promise<E>;
  afterReplace?(entity: E, ctx: Ctx, tools: EntityHookTools<E>): E | Promise<E>;
  beforeUpsert?(
    payload: E,
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): E | Promise<E>;
  afterUpsert?(entity: E, ctx: Ctx, tools: EntityHookTools<E>): E | Promise<E>;
  beforeCreateMany?(
    payload: E[],
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): E[] | Promise<E[]>;
  afterCreateMany?(
    entities: E[],
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): E[] | Promise<E[]>;
  beforeDelete?(entity: E, ctx: Ctx, tools: EntityHookTools<E>): E | Promise<E>;
  afterDelete?(entity: E, ctx: Ctx, tools: EntityHookTools<E>): E | Promise<E>;
  beforeSoftDelete?(
    entity: E,
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): E | Promise<E>;
  afterSoftDelete?(
    entity: E,
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): E | Promise<E>;
  beforeRestore?(
    entity: E,
    ctx: Ctx,
    tools: EntityHookTools<E>,
  ): E | Promise<E>;
  afterRestore?(entity: E, ctx: Ctx, tools: EntityHookTools<E>): E | Promise<E>;
}

/**
 * Runtime inventory of {@link EntityHookFns} keys. The interface itself
 * cannot be enumerated, so the channel-parity suite compares this list
 * to `LIFECYCLE_DECORATORS` and the passthrough base. `satisfies` fails
 * the build if a key here is not on the interface; a missing interface
 * key fails the suite.
 */
export const ENTITY_HOOK_FN_KEYS = [
  'beforeFindOne',
  'afterFindOne',
  'beforeFindAndCount',
  'beforeFind',
  'afterFind',
  'beforeCount',
  'afterCount',
  'afterFindAndCount',
  'beforeCreate',
  'afterCreate',
  'beforeUpdate',
  'afterUpdate',
  'beforeReplace',
  'afterReplace',
  'beforeUpsert',
  'afterUpsert',
  'beforeCreateMany',
  'afterCreateMany',
  'beforeDelete',
  'afterDelete',
  'beforeSoftDelete',
  'afterSoftDelete',
  'beforeRestore',
  'afterRestore',
] as const satisfies ReadonlyArray<keyof EntityHookFns<PlainLiteralObject>>;

type LifecycleFn<E extends PlainLiteralObject> = (
  arg0: unknown,
  ctx: Ctx,
  tools: EntityHookTools<E>,
) => unknown;

/**
 * Builds an `@EntityHook`-decorated, DI-ready hook class from a plain
 * object of lifecycle functions — the functional counterpart to writing
 * a `PassthroughEntityHookBase` subclass by hand.
 *
 * The generated class is bound to `entity` (so it only fires on that
 * table, like `@EntityHook({ entity })`) and is registered as a provider
 * with the entity's dynamic repository injected, surfaced to every
 * function via `tools.repo`. `tools.actor` comes from the CRUD context.
 *
 * Only the keys present in `fns` become real lifecycle methods — the rest
 * stay passthrough no-ops, and the `@EntityHook` typo guard still applies.
 *
 * `options.rowScope` marks the hook's `beforeFind` filter as the entity's
 * row scope, as on `@EntityHook({ entity, rowScope: true })`.
 */
export function defineHook<E extends PlainLiteralObject>(
  entity: Type<E>,
  fns: EntityHookFns<E>,
  options: Pick<EntityHookOptions<E>, 'rowScope'> = {},
): Type<EntityHookBase<E>> {
  class GeneratedEntityHook extends PassthroughEntityHookBase<E> {
    constructor(readonly repo: RepositoryInterface<E>) {
      super();
    }
  }

  Object.defineProperty(GeneratedEntityHook, 'name', {
    value: `${entity.name}FunctionalHook`,
  });

  for (const key of Object.keys(fns)) {
    const fn = fns[key as keyof EntityHookFns<E>] as LifecycleFn<E> | undefined;
    if (typeof fn !== 'function') continue;

    Object.defineProperty(GeneratedEntityHook.prototype, key, {
      configurable: true,
      writable: true,
      enumerable: false,
      value: async function (
        this: GeneratedEntityHook,
        arg0: unknown,
        ctx?: EntityHookContext,
      ): Promise<unknown> {
        const tools: EntityHookTools<E> = {
          repo: this.repo,
          actor: ctx === undefined ? undefined : getActor(ctx),
        };
        // A hook throws its domain exception (`ConflictException`,
        // `ForbiddenException`, …) and the repository membrane wraps it in
        // `RepositoryQueryException` with the original on
        // `context.originalError`, which the exceptions filter walks back
        // to the right status. No pre-wrap needed since alpha.10.
        //
        // The write-payload merge-back that used to live here now runs in
        // `@EntityHook()` (applied below), so a class hook and a
        // functional one behave identically. Do NOT reinstate it here —
        // the seam is one place on purpose.
        return fn(arg0, ctx, tools);
      },
    });
  }

  EntityHook<E>({ entity, ...options })(GeneratedEntityHook);
  Injectable()(GeneratedEntityHook);
  InjectDynamicRepository(deriveEntityKey(entity))(
    GeneratedEntityHook,
    undefined,
    0,
  );

  return GeneratedEntityHook;
}
