import { describe, it, expect, afterAll } from 'vitest';
import 'reflect-metadata';

import { Controller, Get, INestApplication, Type } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import request from 'supertest';
import type { AccessGrants } from '@concepta/nestjs-access-control';
import { RouteAuditService } from '@concepta/rockets-core';

import { DataSource } from 'typeorm';
import { AccessControlReadMany } from '../index';
import { RoleEntityFixture } from '../__fixtures__/role/role.entity.fixture';
import { UserRoleEntityFixture } from '../__fixtures__/role/user-role.entity.fixture';
import {
  applyRocketsAuthE2eAppGlobals,
  createRocketsAuthStandardE2eTestingModule,
} from './helpers/rockets-auth-e2e-app.factory';

/**
 * Access control set on `defineRocketsAuth` is the app's: core registers
 * `AccessControlModule` from it once and applies its defaults. The grant
 * decorator puts upstream's `AccessControlGuard` on the route itself, so
 * the grants decide each request with no global guard to wire.
 */
@Controller('acl-widgets')
@ApiTags('Test')
class GrantedWidgetController {
  @Get()
  @AccessControlReadMany('widget')
  @ApiOkResponse({ description: 'Granted test route' })
  list(): { ok: true } {
    return { ok: true };
  }
}

/** Authenticated, but carries neither a grant nor an exemption. */
@Controller('ungranted-widgets')
@ApiTags('Test')
class UngrantedWidgetController {
  @Get()
  @ApiOkResponse({ description: 'Ungranted test route' })
  list(): { ok: true } {
    return { ok: true };
  }
}

async function boot(
  grants: AccessGrants,
  extraControllers: Type[] = [GrantedWidgetController],
): Promise<INestApplication> {
  const module = await createRocketsAuthStandardE2eTestingModule({
    mockEmailService: { sendMail: async () => undefined },
    extraControllers,
    rocketsAuthOverrides: {
      accessControl: { settings: { grants }, appFilter: false },
    },
  });
  const app = module.createNestApplication();
  applyRocketsAuthE2eAppGlobals(app);
  await app.init();
  return app;
}

async function signIn(app: INestApplication, username: string) {
  const credentials = {
    username,
    email: `${username}@example.com`,
    password: 'Str0ng!Passw0rd',
    active: true,
  };
  await request(app.getHttpServer())
    .post('/signup')
    .send(credentials)
    .expect(201);
  const login = await request(app.getHttpServer())
    .post('/token/password')
    .send({ username, password: credentials.password })
    .expect(200);
  return login.body.accessToken as string;
}

/** Stores `roleName` and assigns it to the signed-in caller. */
async function giveRole(
  app: INestApplication,
  token: string,
  roleName: string,
) {
  const me = await request(app.getHttpServer())
    .get('/me')
    .set('Authorization', `Bearer ${token}`)
    .expect(200);
  const dataSource = app.get(DataSource);
  const role = await dataSource
    .getRepository(RoleEntityFixture)
    .save({ name: roleName });
  await dataSource
    .getRepository(UserRoleEntityFixture)
    .save({ roleId: role.id, assigneeId: me.body.id as string });
}

describe('built-in auth — access control grants (e2e)', () => {
  const apps: INestApplication[] = [];

  afterAll(async () => {
    await Promise.all(apps.map((app) => app.close()));
  });

  it('fails the boot on a route with no grant (requireAcl is on)', async () => {
    await expect(
      boot({}, [GrantedWidgetController, UngrantedWidgetController]),
    ).rejects.toThrow(
      /\[requireAcl\] GET \/ungranted-widgets[\s\S]*no AccessControlGrant/,
    );
  });

  it('records the grant the route declares', async () => {
    const app = await boot({});
    apps.push(app);

    const route = app
      .get(RouteAuditService)
      .audit()
      .routes.find((r) => r.id === 'GET /acl-widgets');
    expect(route).toMatchObject({ aclAction: 'read', aclResource: 'widget' });
  });

  it('denies a caller whose roles hold no grant for the route', async () => {
    const app = await boot({
      'role:admin': [{ action: 'read', subject: 'widget' }],
    });
    apps.push(app);
    const token = await signIn(app, 'aclnogrant');

    await request(app.getHttpServer())
      .get('/acl-widgets')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
  });

  it('admits a caller whose role holds the grant', async () => {
    const app = await boot({
      'role:user': [{ action: 'read', subject: 'widget' }],
    });
    apps.push(app);
    const token = await signIn(app, 'aclgranted');
    await giveRole(app, token, 'user');

    await request(app.getHttpServer())
      .get('/acl-widgets')
      .set('Authorization', `Bearer ${token}`)
      .expect(200, { ok: true });
  });
});
