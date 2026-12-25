import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { getDataSourceToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { RepositoryAdapterInterface } from '@concepta/rockets-core';
import {
  defineTypeOrmRepository,
  type TypeOrmProviderOptionsInterface,
} from '@concepta/rockets-repository-typeorm';
import { UserMetadataTableFixture } from '../../__fixtures__/entities/user-metadata-table.entity.fixture';

const CONNECTION = 'rockets-server-e2e';

/** The two users the e2e auth adapters sign in, with their metadata. */
const SEEDED_USER_METADATA: Partial<UserMetadataTableFixture>[] = [
  {
    id: 'userMetadata-1',
    userId: 'serverauth-user-1',
    firstName: 'John',
    lastName: 'Doe',
    bio: 'Test user userMetadata',
    location: 'Test City',
  },
  {
    id: 'userMetadata-2',
    userId: 'firebase-user-1',
    firstName: 'Jane',
    lastName: 'Smith',
    bio: 'Firebase user userMetadata',
    location: 'Firebase City',
  },
];

/** Seeds the user-metadata table once the connection is open. */
@Injectable()
class SeedUserMetadata implements OnModuleInit {
  constructor(
    @Inject(getDataSourceToken(CONNECTION))
    private readonly dataSource: DataSource,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.dataSource.hasMetadata(UserMetadataTableFixture)) return;
    await this.dataSource
      .getRepository(UserMetadataTableFixture)
      .save(SEEDED_USER_METADATA);
  }
}

const memory = defineTypeOrmRepository({
  name: CONNECTION,
  type: 'better-sqlite3',
  database: ':memory:',
  synchronize: true,
  dropSchema: true,
});

/**
 * The repository adapter for Rockets server e2e apps: an in-memory
 * SQLite connection of its own, so it sits beside any connection a spec
 * opens, with the two signed-in users' metadata already stored.
 */
export const E2eMemoryRepository: RepositoryAdapterInterface<TypeOrmProviderOptionsInterface> =
  {
    name: memory.name,
    register(entities) {
      const registered = memory.register(entities);
      return {
        ...registered,
        providers: [...(registered.providers ?? []), SeedUserMetadata],
      };
    },
  };
