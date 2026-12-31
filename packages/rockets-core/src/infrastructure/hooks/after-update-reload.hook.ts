import { Injectable, type PlainLiteralObject, type Type } from '@nestjs/common';
import {
  type JoinClause,
  type RepositoryInterface,
} from '@concepta/nestjs-repository';

import {
  EntityHook,
  type EntityHookContext,
  PassthroughEntityHookBase,
} from './entity-hook';
import { loadableJoins, reloadWithJoins } from './after-create-reload.hook';
import { InjectDynamicRepository } from '../../common';

/**
 * Re-reads an updated or replaced row with the resource's joins, so the
 * write response carries the relations a read would. A repository may
 * answer an update with a row it re-read on its own, without relations:
 * TypeORM does for a versioned entity. The joined relation would then be
 * missing from the response with no error.
 *
 * `defineResource` adds it, ahead of the resource's own hooks, to every
 * resource whose list/read joins a relation and that generates update or
 * replace. Like {@link AfterCreateReloadHook} it forwards `ctx`, so the
 * re-read joins the write's transaction and runs the entity's read hooks.
 *
 * It re-reads only when the repository can load one of those joins
 * itself (see {@link loadableJoins}). A federated relation, or a store
 * with no joins such as Firestore, gains nothing from the read, and
 * Firestore rejects a read after a write inside a transaction.
 */
@EntityHook()
@Injectable()
export abstract class AfterUpdateReloadHook<
  E extends PlainLiteralObject,
> extends PassthroughEntityHookBase<E> {
  protected repo!: RepositoryInterface<E>;
  protected joins: readonly JoinClause[] = [];

  override async afterUpdate(updated: E, ctx?: EntityHookContext): Promise<E> {
    return this.reload(updated, ctx);
  }

  override async afterReplace(
    replaced: E,
    ctx?: EntityHookContext,
  ): Promise<E> {
    return this.reload(replaced, ctx);
  }

  private async reload(row: E, ctx?: EntityHookContext): Promise<E> {
    if (!loadableJoins(this.repo, this.joins).length) return row;
    return reloadWithJoins(this.repo, this.joins, row, ctx);
  }

  /**
   * Static factory: one cached subclass per entity class, repository key
   * and joins.
   */
  static for<E extends PlainLiteralObject>(
    entity: Type<E>,
    key: string,
    joins: readonly JoinClause[],
  ): Type<AfterUpdateReloadHook<E>>;
  static for(
    entity: Type<PlainLiteralObject>,
    key: string,
    joins: readonly JoinClause[],
  ): Type<AfterUpdateReloadHook<PlainLiteralObject>> {
    return getAfterUpdateReloadSubclass(entity, key, joins);
  }
}

const subclassCache = new WeakMap<
  Type<PlainLiteralObject>,
  Map<string, Type<AfterUpdateReloadHook<PlainLiteralObject>>>
>();

function getAfterUpdateReloadSubclass(
  entity: Type<PlainLiteralObject>,
  key: string,
  joins: readonly JoinClause[],
): Type<AfterUpdateReloadHook<PlainLiteralObject>> {
  const byJoins =
    subclassCache.get(entity) ??
    new Map<string, Type<AfterUpdateReloadHook<PlainLiteralObject>>>();
  subclassCache.set(entity, byJoins);
  const joinKey = JSON.stringify([key, joins]);
  const existing = byJoins.get(joinKey);
  if (existing) return existing;

  const Subclass: Type<
    AfterUpdateReloadHook<PlainLiteralObject>
  > = class extends AfterUpdateReloadHook<PlainLiteralObject> {
    constructor(repo: RepositoryInterface<PlainLiteralObject>) {
      super();
      this.repo = repo;
      this.joins = joins;
    }
  };
  Object.defineProperty(Subclass, 'name', {
    value: `AfterUpdateReloadHook_${entity.name}`,
  });

  InjectDynamicRepository(key)(Subclass, undefined, 0);
  // Bound to the resource's key, which may differ from the one derived
  // from the class: the repository above is injected by the same key.
  EntityHook({ entity, entityKey: key })(Subclass);
  Injectable()(Subclass);

  byJoins.set(joinKey, Subclass);
  return Subclass;
}
