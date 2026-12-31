import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  INestApplication,
  Injectable,
  UnauthorizedException,
  Global,
  Module,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TypeOrmSqliteRepositoryModule } from '@concepta/rockets-repository-typeorm/sqlite';
import { Entity, PrimaryGeneratedColumn, Column } from 'typeorm';
import { withOpenApi } from '@concepta/nestjs-core';
import { getDynamicRepositoryToken } from '@concepta/nestjs-repository';
import {
  AccessControlCreateOne,
  AccessControlReadMany,
  type AccessGrants,
} from '@concepta/nestjs-access-control';
import request from 'supertest';
import { z } from 'zod';
import type {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
} from '../domain/interfaces/auth-adapter.interface';
import { extractBearerToken } from '../infrastructure/auth/extract-bearer-token';
import { RocketsCoreModule } from '../rockets-core.module';
import { USER_METADATA_MODULE_ENTITY_KEY } from '../rockets-core.constants';
import { APP_GUARD } from '@nestjs/core';
import { AuthServerGuard } from '../infrastructure/guards/auth-server.guard';
import { defineResource } from '../infrastructure/resource/define-resource';
import { defineAuthAdapter } from '../infrastructure/auth/define-auth-adapter';

// ── Fixtures ──

@Injectable()
class RoleAuthProvider implements AuthAdapterInterface {
  async authenticate(request: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(request);
    if (token === null) return { matched: false };
    if (token === 'admin') {
      return {
        matched: true,
        user: {
          id: 'admin-1',
          sub: 'admin-1',
          userRoles: [{ role: { name: 'admin' } }],
        },
      };
    }
    if (token === 'user') {
      return {
        matched: true,
        user: {
          id: 'user-1',
          sub: 'user-1',
          userRoles: [{ role: { name: 'user' } }],
        },
      };
    }
    return { matched: true, error: new UnauthorizedException() };
  }
}

// Rockets' default actor resolver turns `user.userRoles` into the
// `role:<name>` keys these grants are filed under.
const acGrants: AccessGrants = {
  'role:admin': [{ action: ['create', 'read'], subject: 'gizmo' }],
  'role:user': [{ action: 'read', subject: 'gizmo' }],
};

@Entity('gizmos')
class GizmoEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) label!: string;
}

const gizmoCreateSchema = withOpenApi(
  z.object({ label: z.string() }),
  'GizmoCreateDto',
);

const gizmoResponseSchema = withOpenApi(
  z.object({ id: z.uuid(), label: z.string() }),
  'GizmoResponseDto',
);

class InMemoryMetadataRepo {
  async findOne() {
    return null;
  }
  async create(data: Record<string, unknown>) {
    return { id: '1', ...data };
  }
  async update(e: Record<string, unknown>, d: Record<string, unknown>) {
    return { ...e, ...d };
  }
}

const metaToken = getDynamicRepositoryToken(USER_METADATA_MODULE_ENTITY_KEY);

@Global()
@Module({
  providers: [{ provide: metaToken, useValue: new InMemoryMetadataRepo() }],
  exports: [metaToken],
})
class MetaRepoModule {}

// ── Tests ──

describe('RocketsCoreModule — opt-in accessControl (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: 'better-sqlite3',
          database: ':memory:',
          entities: [GizmoEntity],
          synchronize: true,
          dropSchema: true,
        }),
        MetaRepoModule,
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(RoleAuthProvider),
          providers: [RoleAuthProvider],
          repository: TypeOrmSqliteRepositoryModule,
          resources: [
            defineResource({
              key: 'gizmo',
              entity: GizmoEntity,
              path: 'gizmos',
              tags: ['Gizmos'],
              dto: {
                response: gizmoResponseSchema,
                create: gizmoCreateSchema,
              },
              operations: {
                list: {
                  decorators: [AccessControlReadMany('gizmo')],
                },
                create: {
                  decorators: [AccessControlCreateOne('gizmo')],
                },
              },
            }),
          ],
          accessControl: {
            settings: { grants: acGrants },
            appFilter: false,
          },
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('admin (granted create) can POST /gizmos', async () => {
    const res = await request(app.getHttpServer())
      .post('/gizmos')
      .set('Authorization', 'Bearer admin')
      .send({ label: 'ac-gizmo' })
      .expect(201);

    expect(res.body.label).toBe('ac-gizmo');
  });

  it('user (read-only grant) gets 403 on POST /gizmos', async () => {
    await request(app.getHttpServer())
      .post('/gizmos')
      .set('Authorization', 'Bearer user')
      .send({ label: 'nope' })
      .expect(403);
  });

  it('user (read grant) can GET /gizmos', async () => {
    const res = await request(app.getHttpServer())
      .get('/gizmos')
      .set('Authorization', 'Bearer user')
      .expect(200);

    expect(res.body).toHaveProperty('data');
  });

  it('unauthenticated request is rejected before ACL evaluation', async () => {
    await request(app.getHttpServer()).get('/gizmos').expect(401);
  });
});

// ── Field-level grants ──

@Entity('ledger_entries')
class LedgerEntryEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) label!: string;
  @Column({ type: 'varchar', nullable: true }) costCenter?: string | null;
}

const ledgerCreateSchema = withOpenApi(
  z.object({ label: z.string(), costCenter: z.string().optional() }),
  'LedgerEntryCreateDto',
);

const ledgerResponseSchema = withOpenApi(
  z.object({
    id: z.uuid(),
    label: z.string(),
    costCenter: z.string().nullish(),
  }),
  'LedgerEntryResponseDto',
);

/**
 * `user` reads and creates ledger entries, but only their `id` and
 * `label`: `costCenter` is hidden from them. `admin` holds every field.
 */
const ledgerGrants: AccessGrants = {
  'role:admin': [{ action: ['create', 'read'], subject: 'ledger-entry' }],
  'role:user': [
    { action: 'read', subject: 'ledger-entry', fields: ['id', 'label'] },
    { action: 'create', subject: 'ledger-entry', fields: ['label'] },
  ],
};

describe('RocketsCoreModule — field-level grants (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: 'better-sqlite3',
          database: ':memory:',
          entities: [LedgerEntryEntity],
          synchronize: true,
          dropSchema: true,
        }),
        MetaRepoModule,
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(RoleAuthProvider),
          providers: [RoleAuthProvider],
          repository: TypeOrmSqliteRepositoryModule,
          resources: [
            defineResource({
              key: 'ledgerEntry',
              entity: LedgerEntryEntity,
              path: 'ledger-entries',
              tags: ['Ledger'],
              acl: { resource: 'ledger-entry' },
              dto: {
                response: ledgerResponseSchema,
                create: ledgerCreateSchema,
              },
              operations: { list: {}, create: {} },
            }),
          ],
          // Upstream's default `appFilter` drops the fields the caller
          // cannot read from each response.
          accessControl: { settings: { grants: ledgerGrants } },
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();

    await request(app.getHttpServer())
      .post('/ledger-entries')
      .set('Authorization', 'Bearer admin')
      .send({ label: 'rent', costCenter: 'cc-1' })
      .expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  it('refuses to sort by a field the caller cannot read', async () => {
    await request(app.getHttpServer())
      .get('/ledger-entries?sort=costCenter,ASC')
      .set('Authorization', 'Bearer user')
      .expect(403);
  });

  it('refuses to filter by a field the caller cannot read', async () => {
    await request(app.getHttpServer())
      .get('/ledger-entries?filter=costCenter||$eq||cc-1')
      .set('Authorization', 'Bearer user')
      .expect(403);
  });

  it('leaves the hidden field out of the response', async () => {
    const res = await request(app.getHttpServer())
      .get('/ledger-entries')
      .set('Authorization', 'Bearer user')
      .expect(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toEqual({
      id: expect.any(String),
      label: 'rent',
    });

    const admin = await request(app.getHttpServer())
      .get('/ledger-entries')
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(admin.body.data[0].costCenter).toBe('cc-1');
  });

  it('refuses a write that sets the hidden field', async () => {
    await request(app.getHttpServer())
      .post('/ledger-entries')
      .set('Authorization', 'Bearer user')
      .send({ label: 'mine', costCenter: 'cc-2' })
      .expect(403);

    await request(app.getHttpServer())
      .post('/ledger-entries')
      .set('Authorization', 'Bearer user')
      .send({ label: 'mine' })
      .expect(201);
  });
});
