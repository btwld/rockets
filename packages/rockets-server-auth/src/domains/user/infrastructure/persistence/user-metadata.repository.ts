import { Injectable } from '@nestjs/common';
import { UserMetadataRepositoryInterface } from '../../domain/repositories/user-metadata-repository.interface';
import { RocketsAuthUserMetadataEntityInterface } from '../../interfaces/rockets-auth-user-metadata-entity.interface';
import { USER_METADATA_MODULE_ENTITY_KEY } from '../../../../shared/constants/repository-entity-keys.constants';
import {
  InjectDynamicRepository,
  RepositoryInterface,
  UserMetadataRepository as CoreUserMetadataRepository,
} from '@concepta/rockets-core';

/**
 * Binds core's shared user-metadata writer to auth's dynamic repository
 * key. Lookup, sanitization, update and create are core's; this class only
 * supplies the injection.
 */
@Injectable()
export class UserMetadataRepository
  extends CoreUserMetadataRepository<RocketsAuthUserMetadataEntityInterface>
  implements UserMetadataRepositoryInterface
{
  constructor(
    @InjectDynamicRepository(USER_METADATA_MODULE_ENTITY_KEY)
    repo: RepositoryInterface<RocketsAuthUserMetadataEntityInterface>,
  ) {
    super(repo);
  }
}
