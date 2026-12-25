/**
 * E2E test for `defineModuleResource` integration with `RocketsCoreModule`.
 *
 * Validates:
 *  - `entities[]` rows produce resolvable `@InjectDynamicRepository(key)` tokens.
 *  - `module.providers` are instantiated with their dependencies (here, the
 *    dynamic repository registered by the same bundle).
 *  - `module.controllers` are mounted by Nest.
 *  - Per-entity `repository` override creates a separate adapter group.
 */
import { describe, it, expect, afterEach } from 'vitest';
import {
  Controller,
  Get,
  INestApplication,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { getDataSourceToken } from '@nestjs/typeorm';
import {
  Column,
  CreateDateColumn,
  DataSource,
  DeleteDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { APP_GUARD } from '@nestjs/core';
import { withOpenApi } from '@concepta/nestjs-core';
import {
  getDynamicRepositoryToken,
  type RepositoryInterface,
} from '@concepta/nestjs-repository';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';
import request from 'supertest';
import { z } from 'zod';
import { RocketsCoreModule } from '../rockets-core.module';
import { AuthServerGuard } from '../infrastructure/guards/auth-server.guard';
import { defineModuleResource } from '../infrastructure/resource/define-module-resource';
import type {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
} from '../domain/interfaces/auth-adapter.interface';
import { extractBearerToken } from '../infrastructure/auth/extract-bearer-token';
import { defineAuthAdapter } from '../infrastructure/auth/define-auth-adapter';
import { InjectDynamicRepository } from '../common';

@Injectable()
class FeatureE2eAuthAdapter implements AuthAdapterInterface {
  async authenticate(request: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(request);
    if (token === null) return { matched: false };
    if (token === 'valid')
      return { matched: true, user: { id: 'u1', sub: 'u1' } };
    return { matched: true, error: new UnauthorizedException() };
  }
}

@Entity('feature_widgets')
class WidgetEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
}

@Entity('feature_gadgets')
class GadgetEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
}

/** The default adapter: one in-memory database per test. */
function defaultAdapter() {
  return defineTypeOrmRepository({
    type: 'better-sqlite3',
    database: ':memory:',
    synchronize: true,
    dropSchema: true,
  });
}

/** A second, named connection: its entities live in another database. */
function alternateAdapter() {
  return defineTypeOrmRepository({
    name: 'alternate',
    type: 'better-sqlite3',
    database: ':memory:',
    synchronize: true,
    dropSchema: true,
  });
}

@Injectable()
class WidgetService {
  constructor(
    @InjectDynamicRepository('widget')
    private readonly repo: RepositoryInterface<WidgetEntity>,
  ) {}

  ping(): string {
    return this.repo.metadata.name;
  }
}

@ApiTags('widgets-e2e')
@Controller('widgets')
class WidgetController {
  constructor(private readonly widgetService: WidgetService) {}

  @Get('ping')
  @ApiOkResponse({
    schema: {
      type: 'object',
      properties: { value: { type: 'string' } },
    },
  })
  ping(): { value: string } {
    return { value: this.widgetService.ping() };
  }
}

@Entity('feature_user_metadata')
class FeatureUserMetadataEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column() userId!: string;
  @CreateDateColumn() dateCreated!: Date;
  @UpdateDateColumn() dateUpdated!: Date;
  @DeleteDateColumn() dateDeleted!: Date | null;
  @VersionColumn() version!: number;
}

const featureUserMetadataConfig = {
  entity: FeatureUserMetadataEntity,
  updateSchema: withOpenApi(z.object({}), 'FeatureMetadataUpdateDto'),
  responseSchema: withOpenApi(
    z.object({ id: z.uuid(), userId: z.string() }),
    'FeatureMetadataResponseDto',
  ),
};

describe('RocketsCoreModule + defineModuleResource (e2e)', () => {
  let app: INestApplication;

  afterEach(async () => {
    if (app) await app.close();
  });

  it('mounts the controller, instantiates the service, and resolves the dynamic repo', async () => {
    const widgetFeature = defineModuleResource({
      entities: [{ key: 'widget', entity: WidgetEntity }],
      controllers: [WidgetController],
      providers: [WidgetService],
    });

    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(FeatureE2eAuthAdapter),
          providers: [FeatureE2eAuthAdapter],
          userMetadata: featureUserMetadataConfig,
          repository: defaultAdapter(),
          resources: [widgetFeature],
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();

    const widgetRepo = app.get<RepositoryInterface<WidgetEntity>>(
      getDynamicRepositoryToken('widget'),
    );
    expect(widgetRepo.metadata.name).toBe('WidgetEntity');

    await request(app.getHttpServer())
      .get('/widgets/ping')
      .set('Authorization', 'Bearer valid')
      .expect(200, { value: 'WidgetEntity' });
  });

  it('routes a per-entity `repository` override to a separate adapter group', async () => {
    const mixedFeature = defineModuleResource({
      entities: [
        { key: 'widget', entity: WidgetEntity },
        {
          key: 'gadget',
          entity: GadgetEntity,
          repository: alternateAdapter(),
        },
      ],
    });

    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(FeatureE2eAuthAdapter),
          providers: [FeatureE2eAuthAdapter],
          userMetadata: featureUserMetadataConfig,
          repository: defaultAdapter(),
          resources: [mixedFeature],
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();

    const defaultSource = app.get<DataSource>(getDataSourceToken());
    const alternateSource = app.get<DataSource>(
      getDataSourceToken('alternate'),
    );
    expect(defaultSource.hasMetadata(WidgetEntity)).toBe(true);
    expect(defaultSource.hasMetadata(GadgetEntity)).toBe(false);
    expect(alternateSource.hasMetadata(GadgetEntity)).toBe(true);
    expect(alternateSource.hasMetadata(WidgetEntity)).toBe(false);
  });

  it('allows a module resource with empty entities (Nest wiring only)', async () => {
    const cqrsOnly = defineModuleResource({
      entities: [],
      controllers: [WidgetController],
      providers: [WidgetService],
    });

    // WidgetService still depends on the `widget` repo, so we register it
    // through a separate sibling bundle to mirror the production pattern
    // where one bundle owns the table and others consume it.
    const widgetReposFeature = defineModuleResource({
      entities: [{ key: 'widget', entity: WidgetEntity }],
    });

    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(FeatureE2eAuthAdapter),
          providers: [FeatureE2eAuthAdapter],
          userMetadata: featureUserMetadataConfig,
          repository: defaultAdapter(),
          resources: [widgetReposFeature, cqrsOnly],
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();

    await request(app.getHttpServer())
      .get('/widgets/ping')
      .set('Authorization', 'Bearer valid')
      .expect(200, { value: 'WidgetEntity' });
  });
});
