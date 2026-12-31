import { Injectable, type PlainLiteralObject, type Type } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type {
  RepositoryFindOptions,
  RowScopeInterface,
  RowScopeQueryParams,
  RowScopeRegistration,
  RowScopeWriteParams,
  WhereClause,
} from '@concepta/nestjs-repository';
import { getEntityHookBinding } from '../hooks/entity-hook';
import { hasCaller, routeRunsHook } from './request-context';

/** The one method of an entity hook that states its entity's row scope. */
interface RowScopeHook {
  beforeFind(
    options: RepositoryFindOptions<PlainLiteralObject>,
    ctx?: PlainLiteralObject,
  ):
    | RepositoryFindOptions<PlainLiteralObject>
    | Promise<RepositoryFindOptions<PlainLiteralObject>>;
}

/**
 * The row scope registration for an entity whose resource lists hooks
 * marked `rowScope: true` (`OwnerScopeHook.for`, `TenantScopeHook.for`, or
 * the app's own), or `undefined` when it lists none.
 *
 * On the entity's own routes the hooks already run, once, where the
 * resource lists them. The registration covers every other way a caller
 * reaches the entity: a relation of another resource, another entity's
 * hook, a handler that forwards `ctx`. There the same hooks add the same
 * filter, so the two can not disagree.
 *
 * It scopes reads. A write is checked where it is today: generated update
 * and delete routes look the row up first, and the stamp hooks own the
 * owner and tenant columns.
 */
export function rowScopeFromHooks(
  entity: Type<PlainLiteralObject>,
  hooks: readonly Type<PlainLiteralObject>[],
): RowScopeRegistration | undefined {
  const scoping = hooks.filter((hook) => {
    const binding = getEntityHookBinding(hook);
    return binding?.rowScope === true && binding.entity === entity;
  });
  if (scoping.length === 0) return undefined;

  @Injectable()
  class HookRowScope implements RowScopeInterface {
    constructor(private readonly moduleRef: ModuleRef) {}

    async scopeQuery<Options extends { where?: WhereClause }>({
      options,
      ctx,
    }: RowScopeQueryParams<Options>): Promise<Options> {
      if (!hasCaller(ctx)) return options;
      let { where } = options;
      for (const hook of scoping) {
        if (routeRunsHook(ctx, hook)) continue;
        // Looked up per call: hooks may inject repositories, which exist
        // only once every resolver is bound.
        const instance = this.moduleRef.get<RowScopeHook>(hook, {
          strict: false,
        });
        ({ where } = await instance.beforeFind({ where }, ctx));
      }
      return { ...options, where };
    }

    scopeWrite<Value extends PlainLiteralObject>({
      value,
    }: RowScopeWriteParams<Value>): Value {
      return value;
    }
  }
  Object.defineProperty(HookRowScope, 'name', {
    value: `HookRowScope_${entity.name}`,
  });

  return { access: 'scoped', resolver: HookRowScope };
}
