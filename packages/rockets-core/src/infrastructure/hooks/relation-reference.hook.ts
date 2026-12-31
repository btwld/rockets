import {
  BadRequestException,
  Injectable,
  type PlainLiteralObject,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  getDynamicRepositoryToken,
  RepoCtx,
  RepositoryAdapter,
  Where,
} from '@concepta/nestjs-repository';
import { hasOverlayAccessor } from '../../utils/get-actor.helper';
import { hasCaller } from '../row-scope/request-context';
import {
  EntityHook,
  type EntityHookContext,
  PassthroughEntityHookBase,
} from './entity-hook';

/**
 * Checks that a foreign key in a write names a row the caller can read,
 * for every to-one relation into an entity with a row scope. Otherwise it
 * answers `400`, the same for a row that does not exist.
 *
 * The planner registers it on each entity that has such a relation, so it
 * runs on every write that forwards a caller's `ctx`. It runs before the
 * route's hooks, so it checks what the caller sent; a key one of those
 * hooks sets is the server's own choice.
 */
@EntityHook()
@Injectable()
export class RelationReferenceHook extends PassthroughEntityHookBase<PlainLiteralObject> {
  constructor(private readonly moduleRef: ModuleRef) {
    super();
  }

  override async beforeCreate(
    payload: PlainLiteralObject,
    ctx?: EntityHookContext,
  ): Promise<PlainLiteralObject> {
    return this.check(payload, ctx);
  }

  override async beforeUpdate(
    payload: PlainLiteralObject,
    ctx?: EntityHookContext,
  ): Promise<PlainLiteralObject> {
    return this.check(payload, ctx);
  }

  override async beforeReplace(
    payload: PlainLiteralObject,
    ctx?: EntityHookContext,
  ): Promise<PlainLiteralObject> {
    return this.check(payload, ctx);
  }

  override async beforeUpsert(
    payload: PlainLiteralObject,
    ctx?: EntityHookContext,
  ): Promise<PlainLiteralObject> {
    return this.check(payload, ctx);
  }

  override async beforeCreateMany(
    payload: PlainLiteralObject[],
    ctx?: EntityHookContext,
  ): Promise<PlainLiteralObject[]> {
    for (const row of payload) await this.check(row, ctx);
    return payload;
  }

  private async check(
    payload: PlainLiteralObject,
    ctx: EntityHookContext | undefined,
  ): Promise<PlainLiteralObject> {
    if (!hasCaller(ctx)) return payload;
    const repository = this.repositoryOf(ctx);
    if (!repository) return payload;

    for (const relation of repository.metadata.relations ?? []) {
      const target = repository.relationsIntoScoped.get(relation.name);
      const { from, to } = relation.on;
      // The side that holds the key. An adapter that reports `foreignKey`
      // says so, a key that is also the primary key included. Otherwise a
      // to-many relation, and the inverse of a one-to-one, start from this
      // row's own primary key.
      const holdsKey =
        relation.foreignKey !== undefined ||
        (relation.cardinality === 'one' &&
          !repository.metadata.columns.some(
            (column) => column.name === from && column.isPrimary,
          ));
      const value: unknown = payload[from];
      if (!target || !holdsKey || value === undefined || value === null) {
        continue;
      }
      const row = await target.findOne({
        where: Where.eq<PlainLiteralObject>(to, value),
        select: [to],
        ctx,
      });
      if (!row) {
        throw new BadRequestException(
          `${from} does not reference an available ${target.entityKey}`,
        );
      }
    }
    return payload;
  }

  private repositoryOf(
    ctx: PlainLiteralObject,
  ): RepositoryAdapter<PlainLiteralObject> | undefined {
    if (!hasOverlayAccessor(ctx) || !ctx.supports(RepoCtx)) return undefined;
    const repository: unknown = this.moduleRef.get(
      getDynamicRepositoryToken(ctx.with(RepoCtx).entity),
      { strict: false },
    );
    return repository instanceof RepositoryAdapter ? repository : undefined;
  }
}
