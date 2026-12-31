import { Injectable, PlainLiteralObject } from '@nestjs/common';
import {
  type RepositoryFindOneOptions,
  type RepositoryFindOptions,
  type RepositoryInterface,
  Where,
  type WhereClause,
} from '@concepta/nestjs-repository';
import { Operation } from '@concepta/nestjs-core';
import {
  EntityHook,
  type EntityHookContext,
  PassthroughEntityHookBase,
  getActorUserId,
  getCrudContext,
} from '@concepta/rockets-core';
import { PetEntity } from '../pet/pet.schema';
import { PetShareEntity } from './pet-share.entity';
import { InjectDynamicRepository } from '@concepta/rockets-core';

/**
 * Broadens pet visibility from strict "owner-only" to "owner OR shared
 * user" for read-side operations, while keeping write-side scoping
 * (update, delete) locked to the owner.
 *
 * - `beforeFind` → owner ids ∪ pet ids shared with me. `rowScope: true`
 *   below makes it the row scope of a pet: it answers list and count too,
 *   and the `pet` relation of another entity, such as a vaccination.
 * - `beforeFindOne` → same broader scope when the CRUD op is `Read`;
 *   narrows back to `userId = me` when the op is `Update`/`Delete`, since
 *   those route the findOne through the adapter's pre-mutation
 *   `getOneOrFail`. A shared user reading a pet succeeds; the same user
 *   trying to update it gets a 404 at the repository layer.
 *
 * Create is untouched — `OwnerStampHook` (paired on the resource) stamps
 * `userId` from the actor on every write.
 */
@EntityHook({ entity: PetEntity, rowScope: true })
@Injectable()
export class PetOwnerOrSharedHook extends PassthroughEntityHookBase<PlainLiteralObject> {
  constructor(
    @InjectDynamicRepository(PetShareEntity)
    private readonly shareRepo: RepositoryInterface<PetShareEntity>,
  ) {
    super();
  }

  override async beforeFind(
    options: RepositoryFindOptions<PlainLiteralObject>,
    ctx?: EntityHookContext,
  ): Promise<RepositoryFindOptions<PlainLiteralObject>> {
    return this.applyScope(options, ctx, { writeOnly: false });
  }

  override async beforeFindOne(
    options: RepositoryFindOneOptions<PlainLiteralObject>,
    ctx?: EntityHookContext,
  ): Promise<RepositoryFindOneOptions<PlainLiteralObject>> {
    const crudCtx = getCrudContext(ctx);
    const writeOps = new Set<string>([
      Operation.Update,
      Operation.Replace,
      Operation.Delete,
      Operation.SoftDelete,
      Operation.Restore,
    ]);
    const writeOnly =
      crudCtx?.operation !== undefined && writeOps.has(crudCtx.operation);
    return this.applyScope(options, ctx, { writeOnly });
  }

  private async applyScope<
    T extends
      | RepositoryFindOptions<PlainLiteralObject>
      | RepositoryFindOneOptions<PlainLiteralObject>,
  >(
    options: T,
    ctx: EntityHookContext | undefined,
    flags: { writeOnly: boolean },
  ): Promise<T> {
    const userId = getActorUserId(ctx);
    // No user (a system actor, or no actor at all) owns no pets: match
    // nothing rather than every row, like core's `OwnerScopeHook`.
    if (!userId) return { ...options, where: Where.never() };

    const ownerClause = Where.eq<PlainLiteralObject>('userId', userId);
    let clause: WhereClause = ownerClause;

    if (!flags.writeOnly) {
      const shares = await this.shareRepo.find({
        where: Where.eq<PetShareEntity>('userId', userId),
        ctx,
      });
      const sharedPetIds = shares.map((s) => s.petId);
      if (sharedPetIds.length > 0) {
        clause = Where.or(
          ownerClause,
          Where.in<PlainLiteralObject>('id', sharedPetIds),
        );
      }
    }

    return {
      ...options,
      where: options.where ? Where.and(options.where, clause) : clause,
    };
  }
}
