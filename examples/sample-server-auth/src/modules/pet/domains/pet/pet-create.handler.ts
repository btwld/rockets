import {
  HttpException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import {
  CrudAdapter,
  CrudCreateCommand,
  CrudQueryException,
} from '@concepta/nestjs-crud';
import { CrudCommandHandlerBase } from '@concepta/rockets-core';
import type { CrudCommandInterface } from '@concepta/rockets-core';
import { getActorUserId } from '@concepta/rockets-core';
import { PetEntity } from './pet.entity';
import { PetCreatableInterface } from './pet.interface';
import { InjectCrudAdapter } from '@concepta/rockets-core';

/**
 * Stamps `userId` from the authenticated actor that `AccessContextOverlay`
 * publishes on the CRUD context. Replaces the v7 `UseCrudLocals` flow,
 * which is broken in v8 `@concepta/rockets-crud`
 * (`CrudLocalsInterceptor.reflectionService.getLocals` is no longer a
 * method).
 *
 * Admin-override of `userId` (previously gated on the user's roles) is
 * dropped here because the v8 `Actor` overlay only carries `{id, type}`.
 * Authorization is already enforced upstream by `AccessControlGuard`, so
 * the handler simply pins ownership to the caller.
 */
@Injectable()
export class PetCreateHandler extends CrudCommandHandlerBase<PetEntity> {
  constructor(
    @InjectCrudAdapter(PetEntity)
    crudAdapter: CrudAdapter<PetEntity>,
  ) {
    super(crudAdapter);
  }

  async execute(command: CrudCommandInterface<PetEntity>): Promise<PetEntity> {
    const withBody = command as CrudCreateCommand<
      PetEntity,
      PetCreatableInterface
    >;
    const body = withBody.dto as PetCreatableInterface;
    const userId = getActorUserId(withBody.context);
    if (!userId) {
      throw new UnauthorizedException();
    }
    const dto: PetCreatableInterface = {
      ...body,
      userId,
    };
    try {
      return await this.crudAdapter.create(withBody.context, dto);
    } catch (e) {
      if (e instanceof HttpException) {
        throw e;
      }
      throw new CrudQueryException(this.crudAdapter.entityName(), {
        originalError: e,
      });
    }
  }
}
