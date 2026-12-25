import { Injectable } from '@nestjs/common';
import {
  CrudAdapter,
  CrudListQuery,
  CrudResponsePaginatedInterface,
} from '@concepta/nestjs-crud';
import {
  CrudQueryHandlerBase,
  type CrudQueryInterface,
} from '@concepta/rockets-core';
import { getActorUserId } from '@concepta/rockets-core';
import { WhereOperator, type EntityColumn } from '@concepta/nestjs-repository';
import { PetEntity } from './pet.entity';
import { InjectCrudAdapter } from '@concepta/rockets-core';

/**
 * List handler: filters pets by the authenticated actor's user id so
 * callers see the pets they own, whatever their role. The actor carries
 * roles, so an app wanting admins to list every pet would branch on
 * `actor.roles` here. `AccessControlGuard` gates the route, so callers
 * without the right grant never reach this handler.
 */
@Injectable()
export class PetListHandler extends CrudQueryHandlerBase<PetEntity> {
  constructor(
    @InjectCrudAdapter(PetEntity)
    crudAdapter: CrudAdapter<PetEntity>,
  ) {
    super(crudAdapter);
  }

  async execute(
    query: CrudQueryInterface<PetEntity>,
  ): Promise<CrudResponsePaginatedInterface<PetEntity>> {
    const listQuery = query as CrudListQuery<PetEntity>;
    const userId = getActorUserId(listQuery.context);
    if (!userId) {
      return this.crudAdapter.list(listQuery.context);
    }

    // Mutate the existing context (an `AppContextHost` Proxy) so its
    // overlay accessors survive. Spreading into a new object would strip
    // them and the next `AppContextHost.from(...)` call inside the
    // repository adapter would throw
    // `Expected AppContextHost or nullish value, got object`.
    const ctx = listQuery.context;
    ctx.query.filter = [
      ...(ctx.query.filter ?? []),
      {
        field: 'userId' as EntityColumn<PetEntity>,
        operator: WhereOperator.EQ,
        value: userId,
      },
    ];
    return this.crudAdapter.list(ctx);
  }
}
