/**
 * E2E test for the top-level `repository` adapter and feature-bundle
 * persistence wiring on `RocketsCoreModule`.
 *
 * Validates that:
 *  - `extras.repository` registers the user-metadata entity through
 *    `RepositoryModule.forRoot`.
 *  - `defineModuleResource({ entities: [...] })` rows are folded into the
 *    same registration plan as CRUD bundles.
 *  - CQRS handlers can resolve the registered repositories.
 */
import { describe, it, expect, afterAll } from 'vitest';
import {
  INestApplication,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_GUARD } from '@nestjs/core';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { withOpenApi } from '@concepta/nestjs-core';
import { getDynamicRepositoryToken } from '@concepta/nestjs-repository';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';
import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import type {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
} from '../domain/interfaces/auth-adapter.interface';
import { extractBearerToken } from '../infrastructure/auth/extract-bearer-token';
import { RocketsCoreModule } from '../rockets-core.module';
import { AuthServerGuard } from '../infrastructure/guards/auth-server.guard';
import { USER_METADATA_MODULE_ENTITY_KEY } from '../rockets-core.constants';
import { defineModuleResource } from '../infrastructure/resource/define-module-resource';
import { UpsertUserMetadataCommand } from '../application/commands/impl/upsert-user-metadata.command';
import { GetUserMetadataQuery } from '../application/queries/impl/get-user-metadata.query';
import { defineAuthAdapter } from '../infrastructure/auth/define-auth-adapter';
import { z } from 'zod';

// ────────────────────────────────────────────────────────────────────
// Fixtures
// ────────────────────────────────────────────────────────────────────

@Injectable()
class MockAuthAdapter implements AuthAdapterInterface {
  async authenticate(request: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(request);
    if (token === null) return { matched: false };
    if (token === 'valid')
      return { matched: true, user: { id: 'u1', sub: 'u1' } };
    return { matched: true, error: new UnauthorizedException() };
  }
}

@Entity('persistence_user_metadata')
class UserMetadataEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column() userId!: string;
  @Column({ type: 'varchar', nullable: true }) firstName?: string | null;
  @Column({ type: 'varchar', nullable: true }) bio?: string | null;
  @CreateDateColumn() dateCreated!: Date;
  @UpdateDateColumn() dateUpdated!: Date;
  @DeleteDateColumn() dateDeleted!: Date | null;
  @VersionColumn() version!: number;
}

@Entity('persistence_audit')
class AuditEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
}

/** A fresh in-memory database per test. */
function sqliteRepository() {
  return defineTypeOrmRepository({
    type: 'better-sqlite3',
    database: ':memory:',
    synchronize: true,
    dropSchema: true,
  });
}

const coreE2eUserMetadataConfig = {
  entity: UserMetadataEntity,
  updateSchema: withOpenApi(
    z.object({ firstName: z.string().optional(), bio: z.string().optional() }),
    'CoreE2eUserMetadataUpdateDto',
  ),
  responseSchema: withOpenApi(
    z.object({
      id: z.string(),
      userId: z.string(),
      firstName: z.string().optional(),
      bio: z.string().optional(),
    }),
    'CoreE2eUserMetadataResponseDto',
  ),
} as const;

// ────────────────────────────────────────────────────────────────────
// Tests
// ────────────────────────────────────────────────────────────────────

describe('RocketsCoreModule — top-level repository + module resources (e2e)', () => {
  let app: INestApplication;

  afterAll(async () => {
    if (app) await app.close();
  });

  it('registers userMetadata repo from the top-level `repository` adapter', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(MockAuthAdapter),
          providers: [MockAuthAdapter],
          userMetadata: coreE2eUserMetadataConfig,
          repository: sqliteRepository(),
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();

    const metadataRepo = app.get(
      getDynamicRepositoryToken(USER_METADATA_MODULE_ENTITY_KEY),
    );
    expect(metadataRepo).toBeDefined();
    expect(metadataRepo).toHaveProperty('findOne');

    const commandBus = app.get(CommandBus);
    const result = await commandBus.execute(
      new UpsertUserMetadataCommand({}, 'test-user', { firstName: 'Test' }),
    );
    expect(result).toHaveProperty('userId', 'test-user');
  });

  it('registers additional entities via a defineModuleResource bundle', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(MockAuthAdapter),
          providers: [MockAuthAdapter],
          userMetadata: coreE2eUserMetadataConfig,
          repository: sqliteRepository(),
          resources: [
            defineModuleResource({
              entities: [{ key: 'audit', entity: AuditEntity }],
            }),
          ],
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();

    const metadataRepo = app.get(
      getDynamicRepositoryToken(USER_METADATA_MODULE_ENTITY_KEY),
    );
    expect(metadataRepo).toBeDefined();

    const auditRepo = app.get(getDynamicRepositoryToken('audit'));
    expect(auditRepo).toBeDefined();
    expect(auditRepo).toHaveProperty('findOne');
  });

  it('GetUserMetadataQuery works against the registered repo', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(MockAuthAdapter),
          providers: [MockAuthAdapter],
          userMetadata: coreE2eUserMetadataConfig,
          repository: sqliteRepository(),
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();

    const commandBus = app.get(CommandBus);
    const queryBus = app.get(QueryBus);

    await commandBus.execute(
      new UpsertUserMetadataCommand({}, 'query-user', { bio: 'hello' }),
    );

    const result = await queryBus.execute(
      new GetUserMetadataQuery({}, 'query-user'),
    );
    expect(result).toHaveProperty('userId', 'query-user');
  });
});
