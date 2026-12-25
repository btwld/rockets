/**
 * A sub-resource's parent lookup replays the parent's hooks with the actor
 * the app's own resolver builds. With access control on, that is its
 * configured `actorResolver`, not Rockets' default: the guard runs before
 * the overlay that defines the route's actor, so it resolves the actor
 * itself, and must not build a different one than the route's hooks see.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type ExecutionContext,
  Global,
  type INestApplication,
  Injectable,
  Module,
  type PlainLiteralObject,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { TypeOrmSqliteRepositoryModule } from '@concepta/rockets-repository-typeorm/sqlite';
import {
  getDynamicRepositoryToken,
  type RepositoryFindOneOptions,
  type RepositoryInterface,
  Where,
} from '@concepta/nestjs-repository';
import { type RoleActorInterface, withOpenApi } from '@concepta/nestjs-core';
import {
  AccessControlReadMany,
  AccessControlReadOne,
  type AccessActorResolverInterface,
} from '@concepta/nestjs-access-control';
import request from 'supertest';
import { z } from 'zod';
import type {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
} from '../domain/interfaces/auth-adapter.interface';
import type { AuthorizedUser } from '../domain/interfaces/auth-user.interface';
import { extractBearerToken } from '../infrastructure/auth/extract-bearer-token';
import { defineAuthAdapter } from '../infrastructure/auth/define-auth-adapter';
import { AuthServerGuard } from '../infrastructure/guards/auth-server.guard';
import {
  EntityHook,
  type EntityHookContext,
  PassthroughEntityHookBase,
} from '../infrastructure/hooks/entity-hook';
import { defineResource } from '../infrastructure/resource/define-resource';
import { defineSubResource } from '../infrastructure/resource/define-sub-resource';
import { RocketsCoreModule } from '../rockets-core.module';
import { USER_METADATA_MODULE_ENTITY_KEY } from '../rockets-core.constants';
import { getActorUserId } from '../utils/get-actor.helper';

@Injectable()
class Identity implements AuthAdapterInterface {
  async authenticate(req: AuthRequest): Promise<AuthAttemptResult> {
    const id = extractBearerToken(req);
    return id ? { matched: true, user: { id, sub: id } } : { matched: false };
  }
}

/** The app's resolver: acts as a keeper under an alias of the user id. */
const aliasResolver: AccessActorResolverInterface = {
  async actorFor(
    _ctx: PlainLiteralObject,
    context?: ExecutionContext,
  ): Promise<RoleActorInterface | undefined> {
    const user = context
      ?.switchToHttp()
      .getRequest<{ user?: AuthorizedUser }>()?.user;
    return user?.id
      ? { kind: 'role', roles: ['keeper'], userId: `alias-${user.id}` }
      : undefined;
  },
};

@Entity('resolver_vaults')
class VaultEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) holder!: string;
  coins?: CoinEntity[];
}

@Entity('resolver_coins')
class CoinEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) label!: string;
  @Column({ type: 'uuid' }) vaultId!: string;
}

/** Shows a vault to its holder only; no actor sees nothing. */
@EntityHook({ entity: VaultEntity })
@Injectable()
class HolderOnly extends PassthroughEntityHookBase<VaultEntity> {
  override beforeFindOne(
    options: RepositoryFindOneOptions<VaultEntity>,
    ctx?: EntityHookContext,
  ): RepositoryFindOneOptions<VaultEntity> {
    const clause = Where.eq<VaultEntity>(
      'holder',
      getActorUserId(ctx) ?? '__no_actor__',
    );
    return {
      ...options,
      where: options.where ? Where.and(options.where, clause) : clause,
    };
  }
}

const vaultResponse = withOpenApi(
  z.object({ id: z.uuid(), holder: z.string() }),
  'ResolverVaultResponseDto',
);
const coinResponse = withOpenApi(
  z.object({ id: z.uuid(), label: z.string(), vaultId: z.uuid() }),
  'ResolverCoinResponseDto',
);

const metaToken = getDynamicRepositoryToken(USER_METADATA_MODULE_ENTITY_KEY);

@Global()
@Module({
  providers: [{ provide: metaToken, useValue: {} }],
  exports: [metaToken],
})
class MetaModule {}

describe('PathScopeGuard with a configured actor resolver (e2e)', () => {
  let app: INestApplication;
  let vaultId: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: 'better-sqlite3',
          database: ':memory:',
          entities: [VaultEntity, CoinEntity],
          synchronize: true,
        }),
        MetaModule,
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(Identity),
          providers: [Identity],
          repository: TypeOrmSqliteRepositoryModule,
          resources: [
            defineResource<VaultEntity>({
              key: 'vault',
              entity: VaultEntity,
              path: 'vaults',
              tags: ['Vaults'],
              hooks: [HolderOnly],
              operations: {
                read: {
                  output: vaultResponse,
                  decorators: [AccessControlReadOne('vault')],
                },
              },
              subResources: {
                coins: defineSubResource<CoinEntity>({
                  key: 'coin',
                  entity: CoinEntity,
                  parentKey: 'vaultId',
                  tags: ['Coins'],
                  owner: false,
                  operations: {
                    list: {
                      output: coinResponse,
                      decorators: [AccessControlReadMany('coin')],
                    },
                  },
                }),
              },
            }),
          ],
          accessControl: {
            settings: {
              grants: {
                'role:keeper': [{ action: 'read', subject: ['vault', 'coin'] }],
              },
            },
            actorResolver: aliasResolver,
            appFilter: false,
          },
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();

    const vaults = app.get<RepositoryInterface<VaultEntity>>(
      getDynamicRepositoryToken('vault'),
    );
    vaultId = (await vaults.create({ holder: 'alias-u1' })).id;
  });
  afterAll(async () => app?.close());

  it('reads the parent through the same actor as its own route', async () => {
    await request(app.getHttpServer())
      .get(`/vaults/${vaultId}`)
      .auth('u1', { type: 'bearer' })
      .expect(200);
    const coins = await request(app.getHttpServer())
      .get(`/vaults/${vaultId}/coins`)
      .auth('u1', { type: 'bearer' })
      .expect(200);
    expect(coins.body.data).toEqual([]);
  });

  it("hides another holder's parent from the sub-resource", async () => {
    await request(app.getHttpServer())
      .get(`/vaults/${vaultId}/coins`)
      .auth('u2', { type: 'bearer' })
      .expect(404);
  });
});
