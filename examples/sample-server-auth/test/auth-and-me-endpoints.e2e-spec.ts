import { DataSource } from 'typeorm';
import { RoleEntity } from '../src/modules/role/role.entity';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { CommandBus } from '@nestjs/cqrs';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { ExceptionsFilter } from '@concepta/rockets';
import { CreateRoleCommand, AssignRoleCommand } from '@concepta/nestjs-role';
import {
  ROLE_CRUD_ENTITY_KEY,
  SaveUserMetadataCommand,
  USER_ROLE_ENTITY_KEY,
} from '@concepta/rockets-auth';
import {
  AppContextHost,
  TransactionScope,
  USER_METADATA_MODULE_ENTITY_KEY,
  Where,
  getDynamicRepositoryToken,
  type RepositoryInterface,
} from '@concepta/rockets-core';
import { UserMetadataEntity } from '../src/modules/user/entities/user-metadata.entity';
import { AppModule } from '../src/app.module';

/**
 * Auth & Me Endpoints — full integration test.
 *
 * Uses NestFactory.create (same as production) so that all module wiring,
 * AppContextHost, and CQRS handlers resolve correctly.
 */
describe('Auth & Me Endpoints (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, {
      logger: ['error', 'warn'],
    });

    // Same filter `main.ts` installs; no global pipe there either — every
    // route validates against its own zod schema.
    const httpAdapterHost = app.get(HttpAdapterHost);
    app.useGlobalFilters(new ExceptionsFilter(httpAdapterHost));

    await app.init();

    // Seed required roles via CQRS (same pattern as role-based-access test).
    // `ctx` is typed `PlainLiteralObject`; `{}` yields the same fresh
    // `AppContextHost` that `null` produced.
    const commandBus = app.get(CommandBus);
    await commandBus.execute(
      new CreateRoleCommand({}, ROLE_CRUD_ENTITY_KEY, {
        name: 'admin',
        description: 'Administrator',
      }),
    );
    await commandBus.execute(
      new CreateRoleCommand({}, ROLE_CRUD_ENTITY_KEY, {
        name: 'user',
        description: 'Default user role',
      }),
    );
  }, 30000);

  afterAll(async () => {
    if (app) await app.close();
  });

  describe('Signup + Login Flow', () => {
    let accessToken: string;
    let refreshToken: string;
    let metadataId: string;

    it('POST /signup — creates new user', async () => {
      const res = await request(app.getHttpServer())
        .post('/signup')
        .send({
          username: 'testuser@test.com',
          email: 'testuser@test.com',
          password: 'Test@Pass123',
          active: true,
        })
        .expect(201);

      expect(res.body).toHaveProperty('id');
      expect(res.body.email).toBe('testuser@test.com');
    });

    it('POST /signup — rejects duplicate email', async () => {
      await request(app.getHttpServer())
        .post('/signup')
        .send({
          username: 'testuser@test.com',
          email: 'testuser@test.com',
          password: 'Test@Pass123',
          active: true,
        })
        .expect(400);
    });

    it('POST /token/password — login with correct credentials', async () => {
      const res = await request(app.getHttpServer())
        .post('/token/password')
        .send({
          username: 'testuser@test.com',
          password: 'Test@Pass123',
        })
        .expect(200);

      expect(res.body).toHaveProperty('accessToken');
      expect(res.body).toHaveProperty('refreshToken');
      accessToken = res.body.accessToken;
      refreshToken = res.body.refreshToken;
    });

    it('POST /token/password — rejects wrong password', async () => {
      await request(app.getHttpServer())
        .post('/token/password')
        .send({
          username: 'testuser@test.com',
          password: 'WrongPassword123',
        })
        .expect(401);
    });

    it('POST /token/refresh — refreshes access token', async () => {
      // Endpoint expects `refreshToken` in the request body, not in the
      // Authorization header — the `RefreshGuard` reads `body.refreshToken`.
      const res = await request(app.getHttpServer())
        .post('/token/refresh')
        .send({ refreshToken })
        .expect(200);

      expect(res.body).toHaveProperty('accessToken');
      accessToken = res.body.accessToken;
    });

    it('GET /me — returns authenticated user data', async () => {
      const res = await request(app.getHttpServer())
        .get('/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(res.body).toHaveProperty('id');
      expect(res.body).toHaveProperty('sub');
      expect(res.body.email).toBe('testuser@test.com');
      expect(res.body).toHaveProperty('userMetadata');
    });

    it('GET /me — 401 without token', async () => {
      await request(app.getHttpServer()).get('/me').expect(401);
    });

    it('GET /me — 401 with invalid token', async () => {
      await request(app.getHttpServer())
        .get('/me')
        .set('Authorization', 'Bearer invalid-jwt-token')
        .expect(401);
    });

    it('PATCH /me — updates user metadata', async () => {
      const res = await request(app.getHttpServer())
        .patch('/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          userMetadata: {
            firstName: 'Test',
            lastName: 'User',
            bio: 'E2e test user',
          },
        })
        .expect(200);

      expect(res.body.userMetadata).toMatchObject({
        firstName: 'Test',
        lastName: 'User',
        bio: 'E2e test user',
      });
      metadataId = res.body.userMetadata.id;
    });

    it('PATCH /me — partial metadata update preserves existing fields', async () => {
      const res = await request(app.getHttpServer())
        .patch('/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({
          userMetadata: {
            bio: 'Updated bio',
          },
        })
        .expect(200);

      expect(res.body.userMetadata.bio).toBe('Updated bio');
      expect(res.body.userMetadata.firstName).toBe('Test');
      // The update targets the existing row: its primary key is kept.
      expect(res.body.userMetadata.id).toBe(metadataId);
    });

    it('GET /me — reflects updated metadata', async () => {
      const res = await request(app.getHttpServer())
        .get('/me')
        .set('Authorization', `Bearer ${accessToken}`)
        .expect(200);

      expect(res.body.userMetadata).toMatchObject({
        firstName: 'Test',
        lastName: 'User',
        bio: 'Updated bio',
      });
    });
  });

  // The command is what `PATCH /me` dispatches; driving it directly is the
  // only way to hand it an outer transaction and a top-level `undefined`
  // (JSON cannot carry one).
  describe('SaveUserMetadataCommand — transaction context', () => {
    let owner: string;
    let bare: string;
    const fresh = () => AppContextHost.from();
    const metadata = (): RepositoryInterface<UserMetadataEntity> =>
      app.get(getDynamicRepositoryToken(USER_METADATA_MODULE_ENTITY_KEY));
    const readFresh = (userId: string) =>
      metadata().findOne({
        where: Where.eq<UserMetadataEntity>('userId', userId),
        ctx: fresh(),
      });
    const signup = async (email: string): Promise<string> => {
      const res = await request(app.getHttpServer())
        .post('/signup')
        .send({
          username: email,
          email,
          password: 'Test@Pass123',
          active: true,
        })
        .expect(201);
      return res.body.id;
    };

    beforeAll(async () => {
      owner = await signup('metadata-tx@test.com');
      bare = await signup('metadata-tx-bare@test.com');
      await app.get(CommandBus).execute(
        new SaveUserMetadataCommand(fresh(), owner, {
          firstName: 'Kept',
          lastName: 'Kept',
        }),
      );
    });

    it('an undefined field leaves the stored column alone', async () => {
      const before = await readFresh(owner);
      const row = await app.get(TransactionScope).run(fresh(), (txCtx) =>
        app.get(CommandBus).execute(
          new SaveUserMetadataCommand(txCtx, owner, {
            firstName: 'Cmd',
            lastName: undefined,
          }),
        ),
      );

      expect(row).toMatchObject({
        id: before?.id,
        userId: owner,
        firstName: 'Cmd',
        lastName: 'Kept',
      });
      expect(await readFresh(owner)).toMatchObject({ lastName: 'Kept' });
    });

    it('rolls an update back with the outer scope', async () => {
      const before = await readFresh(owner);
      await expect(
        app.get(TransactionScope).run(fresh(), async (txCtx) => {
          await app
            .get(CommandBus)
            .execute(
              new SaveUserMetadataCommand(txCtx, owner, { bio: 'gone' }),
            );
          throw new Error('probe: fail after the write');
        }),
      ).rejects.toThrow('probe: fail after the write');

      expect(await readFresh(owner)).toEqual(before);
    });

    it('rolls a create back with the outer scope', async () => {
      expect(await readFresh(bare)).toBeNull();
      await expect(
        app.get(TransactionScope).run(fresh(), async (txCtx) => {
          await app
            .get(CommandBus)
            .execute(new SaveUserMetadataCommand(txCtx, bare, { bio: 'gone' }));
          throw new Error('probe: fail after the write');
        }),
      ).rejects.toThrow('probe: fail after the write');

      expect(await readFresh(bare)).toBeNull();
    });
  });

  describe('Admin Endpoints', () => {
    let adminToken: string;

    beforeAll(async () => {
      const commandBus = app.get(CommandBus);

      // Create user via signup
      const signupRes = await request(app.getHttpServer())
        .post('/signup')
        .send({
          username: 'admin-test@admin.com',
          email: 'admin-test@admin.com',
          password: 'Admin@Pass123',
          active: true,
        });

      const adminUserId = signupRes.body.id;

      // Get admin role ID from DB
      const dataSource = app.get(DataSource);
      const roleRepo = dataSource.getRepository(RoleEntity);
      const adminRole = await roleRepo.findOne({ where: { name: 'admin' } });

      if (adminRole) {
        // Assign admin role
        await commandBus.execute(
          new AssignRoleCommand(
            {},
            USER_ROLE_ENTITY_KEY,
            adminRole.id,
            adminUserId,
          ),
        );
      }

      // Login
      const loginRes = await request(app.getHttpServer())
        .post('/token/password')
        .send({
          username: 'admin-test@admin.com',
          password: 'Admin@Pass123',
        });

      adminToken = loginRes.body.accessToken;
    });

    it('GET /admin/users — lists users (requires admin role)', async () => {
      const res = await request(app.getHttpServer())
        .get('/admin/users')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(res.body).toHaveProperty('data');
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThanOrEqual(2);
    });

    it('GET /admin/roles — lists roles (requires admin role)', async () => {
      const res = await request(app.getHttpServer())
        .get('/admin/roles')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);

      expect(res.body).toHaveProperty('data');
      const roleNames = res.body.data.map((r: { name: string }) => r.name);
      expect(roleNames).toContain('admin');
      expect(roleNames).toContain('user');
    });

    it('GET /admin/users — 401 without token', async () => {
      await request(app.getHttpServer()).get('/admin/users').expect(401);
    });
  });
});
