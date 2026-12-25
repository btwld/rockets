import { Injectable, Inject, Logger } from '@nestjs/common';
import {
  AccessControlContextInterface,
  CanAccess,
} from '@concepta/nestjs-access-control';
import { PetModelService } from './pet-model.service';

/**
 * The record check behind the pet routes. The grants say which roles may
 * attempt an action; this decides whether the caller may act on THIS pet.
 */
@Injectable()
export class PetAccessQueryService implements CanAccess {
  private readonly logger = new Logger(PetAccessQueryService.name);

  constructor(
    @Inject(PetModelService)
    private readonly petModelService: PetModelService,
  ) {}

  async canAccess(context: AccessControlContextInterface): Promise<boolean> {
    const actor = context.getActor();
    const { action } = context.getQuery();
    if (actor.kind !== 'role' || !actor.userId) return false;
    const roles = actor.roles;

    this.logger.debug(
      `[PetAccessQuery] Action: ${action}, roles: ${roles.join(',')}`,
    );

    if (roles.includes('admin')) return true;

    // Manager has no delete grant, but managers also keep the default
    // "user" role, whose grant does include delete; deny it here.
    if (roles.includes('manager')) return action !== 'delete';

    // A user acts on their own pets only. Creating makes them the owner,
    // and a list is filtered by owner in the handler.
    if (action === 'create') return true;
    const petId = context
      .getExecutionContext()
      .switchToHttp()
      .getRequest<{ params?: { id?: string } }>().params?.id;
    if (!petId) return true;

    try {
      const pet = await this.petModelService.byIdInContext(
        context.getContext(),
        petId,
      );
      const isOwner = Boolean(pet && pet.userId === actor.userId);
      this.logger.debug(
        `[PetAccessQuery] Ownership check: Pet ${petId} ${
          isOwner ? 'belongs to' : 'does not belong to'
        } user ${actor.userId}`,
      );
      return isOwner;
    } catch (error) {
      this.logger.error(`[PetAccessQuery] Error checking ownership: ${error}`);
      return false;
    }
  }
}
