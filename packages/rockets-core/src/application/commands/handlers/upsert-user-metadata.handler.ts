import { Injectable, Logger } from '@nestjs/common';

import { RepositoryInterface } from '@concepta/nestjs-repository';
import { AbstractUpsertUserMetadataHandler } from './abstract-upsert-user-metadata.handler';
import { UpsertUserMetadataCommand } from '../impl/upsert-user-metadata.command';
import { UserMetadataEntityInterface } from '../../../domain/interfaces/user-metadata.interface';
import { USER_METADATA_MODULE_ENTITY_KEY } from '../../../rockets-core.constants';
import { InjectDynamicRepository } from '../../../common';
import { UserMetadataRepository } from '../../../infrastructure/user-metadata/user-metadata.repository';

@Injectable()
export class UpsertUserMetadataHandler extends AbstractUpsertUserMetadataHandler {
  private readonly logger = new Logger(UpsertUserMetadataHandler.name);
  private readonly writer: UserMetadataRepository<UserMetadataEntityInterface>;

  constructor(
    @InjectDynamicRepository(USER_METADATA_MODULE_ENTITY_KEY)
    repo: RepositoryInterface<UserMetadataEntityInterface>,
  ) {
    super();
    this.writer = new UserMetadataRepository(repo);
  }

  // Ownership, managed-field stripping and `ctx` forwarding live in the
  // shared writer — the same one `@concepta/rockets-auth` binds.
  async execute(
    command: UpsertUserMetadataCommand,
  ): Promise<UserMetadataEntityInterface> {
    const { ctx, userId, data } = command;
    this.logger.debug(`Upserting metadata for user ${userId}`);
    return this.writer.createOrUpdate(ctx, userId, data);
  }
}
