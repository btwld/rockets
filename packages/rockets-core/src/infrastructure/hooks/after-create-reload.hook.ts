import { Injectable, type PlainLiteralObject, type Type } from '@nestjs/common';
import {
  type JoinClause,
  RepositoryAdapter,
  type RepositoryInterface,
  Where,
  type WhereClause,
} from '@concepta/nestjs-repository';

import {
  EntityHook,
  type EntityHookContext,
  PassthroughEntityHookBase,
} from './entity-hook';
import { deriveEntityKey } from '../../common';
import { InjectDynamicRepository } from '../../common';

/**
 * The joins a write response reloads on `repo`: relations its metadata
 * declares that are not federated, plus those federated because their
 * target has a row scope, which the response must still carry. Any other
 * federated relation is left out: Firestore refuses its second query after
 * a write inside a transaction. A relation the metadata does not declare
 * would fail the read.
 *
 * alpha.16 records federation on the repository's registration, not in
 * its metadata, so it is read from the bound `RepositoryAdapter` — the
 * class every repository registered through `RepositoryModule` extends.
 */
export function loadableJoins<E extends PlainLiteralObject>(
  repo: RepositoryInterface<E>,
  joins: readonly JoinClause[],
): JoinClause[] {
  const adapter = repo instanceof RepositoryAdapter ? repo : undefined;
  const declared = new Set(
    (repo.metadata.relations ?? [])
      .map((relation) => relation.name)
      .filter(
        (name) =>
          !adapter?.federatedRelations.has(name) ||
          adapter.relationsIntoScoped.has(name),
      ),
  );
  return joins.filter((join) => declared.has(join.relation));
}

/**
 * Re-reads `row` by its primary key with the joins `repo` can load, and
 * copies the read view onto it, keeping the caller's object identity.
 * Shared by the create and update reload hooks. A row missing any primary
 * key value is returned unchanged.
 */
export async function reloadWithJoins<E extends PlainLiteralObject>(
  repo: RepositoryInterface<E>,
  joins: readonly JoinClause[],
  row: E,
  ctx?: EntityHookContext,
): Promise<E> {
  const conditions: WhereClause[] = [];
  for (const column of repo.metadata.columns) {
    if (!column.isPrimary) continue;
    const value: unknown = row[column.name];
    if (value === undefined || value === null || value === '') return row;
    conditions.push(Where.eq<E>(column.name, value));
  }
  if (!conditions.length) return row;
  const where =
    conditions.length === 1 ? conditions[0] : Where.and(...conditions);
  const join = loadableJoins(repo, joins);
  const reloaded = (await repo.findOne({
    where,
    ...(join.length ? { join } : {}),
    ctx,
  })) as E | null;
  if (!reloaded) return row;
  // Assign alone cannot REMOVE a key: a column a read hook deleted
  // from `reloaded` (the whole point of reloading through the read
  // path) stayed on `row` from the raw write result — the hidden
  // column leaked exactly on the write response the hook promises it
  // will not. Drop keys the read view does not carry, then merge; the
  // object identity is preserved for the callers holding the reference.
  const record = row as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(key in reloaded)) {
      delete record[key];
    }
  }
  Object.assign(record, reloaded);
  return row;
}

/**
 * Re-fetches the persisted row by primary key after an entity is created
 * and copies the loaded fields onto the original `created` instance.
 *
 * Why this exists: many ORMs (notably TypeORM) return only persisted
 * columns from `save()`, so the relations a read joins are absent on the
 * create response. Re-fetching by id with the resource's joins loads
 * them. We mutate the `created`
 * object in place; `@EntityHook()` would also merge a returned object
 * back onto it, so either shape works — in place is kept because the
 * reloaded row is copied field by field anyway.
 *
 * Bind via `AfterCreateReloadHook.for(EntityClass, joins)` and add to a
 * resource via `hooks: [AfterCreateReloadHook.for(PetEntity, joins)]`,
 * passing the relations its read joins. The generated
 * subclass is decorated with `@EntityHook({ entity })` so it only fires
 * on its own entity's writes — internal repository writes to other
 * entities (from sibling hooks) never re-trigger it.
 *
 * Trade-off: each create triggers an extra DB read. Use only on resources
 * whose create response must carry joined relations.
 *
 * The reload forwards the hook's `ctx`, which matters twice:
 *
 * - **Transaction.** `getRepo(ctx)` on the TypeORM adapter returns the
 *   transaction's repository only when the context carries `TrxCtx`;
 *   otherwise it returns the default one, backed by a different
 *   `EntityManager`. Under `transactional: true` the row is still
 *   uncommitted, so on any driver that hands transactions a dedicated
 *   connection (Postgres, MySQL) the reload finds nothing and the joined
 *   relation silently vanishes from the create response. It happens to
 *   work on in-memory SQLite because the transaction shares the one
 *   connection — which is exactly why no e2e here can catch it.
 * - **Hooks.** The reload now runs the entity's own read hooks, so the
 *   create response shows what a read would show. A column a read hook
 *   hides no longer reappears on the way out of a create.
 */
@EntityHook()
@Injectable()
export abstract class AfterCreateReloadHook<
  E extends PlainLiteralObject,
> extends PassthroughEntityHookBase<E> {
  protected repo!: RepositoryInterface<E>;
  /** The relations the resource's read joins. */
  protected joins: readonly JoinClause[] = [];

  override async afterCreate(created: E, ctx?: EntityHookContext): Promise<E> {
    return reloadWithJoins(this.repo, this.joins, created, ctx);
  }

  /**
   * Static factory binding the entity and its joins on a cached named
   * subclass. Subclass cache keyed by `entity` class and joins so distinct
   * bindings receive distinct provider tokens. The cached subclass is decorated with
   * `@EntityHook({ entity })` so the upstream hook resolver scopes it
   * to that entity's writes only.
   */
  static for<E extends PlainLiteralObject>(
    entity: Type<E>,
    joins?: readonly JoinClause[],
  ): Type<AfterCreateReloadHook<E>>;
  static for(
    entity: Type<PlainLiteralObject>,
    joins: readonly JoinClause[] = [],
  ): Type<AfterCreateReloadHook<PlainLiteralObject>> {
    return getAfterCreateReloadSubclass(entity, joins);
  }
}

// WeakMap, not Map: the key is the entity CLASS. A strong-keyed cache
// would pin every entity (and its module closure) for the process
// lifetime. Matches schema-registry.ts / paginated-dto.factory.ts. The
// inner map is keyed by the serialized joins.
const subclassCache = new WeakMap<
  Type<PlainLiteralObject>,
  Map<string, Type<AfterCreateReloadHook<PlainLiteralObject>>>
>();

function getAfterCreateReloadSubclass(
  entity: Type<PlainLiteralObject>,
  joins: readonly JoinClause[],
): Type<AfterCreateReloadHook<PlainLiteralObject>> {
  const byJoins =
    subclassCache.get(entity) ??
    new Map<string, Type<AfterCreateReloadHook<PlainLiteralObject>>>();
  subclassCache.set(entity, byJoins);
  const joinKey = JSON.stringify(joins);
  const existing = byJoins.get(joinKey);
  if (existing) return existing;

  const entityKey = deriveEntityKey(entity);
  const className = `AfterCreateReloadHook_${entity.name}`;
  const Subclass: Type<
    AfterCreateReloadHook<PlainLiteralObject>
  > = class extends AfterCreateReloadHook<PlainLiteralObject> {
    constructor(repo: RepositoryInterface<PlainLiteralObject>) {
      super();
      this.repo = repo;
      this.joins = joins;
    }
  };
  Object.defineProperty(Subclass, 'name', { value: className });

  const inject: ParameterDecorator = InjectDynamicRepository(entityKey);
  inject(Subclass, undefined, 0);
  EntityHook({ entity })(Subclass);
  Injectable()(Subclass);

  byJoins.set(joinKey, Subclass);
  return Subclass;
}
