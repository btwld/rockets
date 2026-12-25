/**
 * `rowScope` forwarded through `RocketsModule` (#119).
 *
 * Apps composed through this module never call `RocketsCoreModule.forRoot`
 * themselves, so an option core accepts but this module drops would be
 * silently unusable here. The probe route returns the request's actor and
 * row scope as the core overlays published them.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { Controller, Get, INestApplication, Req } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import {
  ActorCtx,
  RowScopeCtx,
  getAppContext,
  getRowScope,
  type Actor,
  type RocketsRowScopeResolver,
} from '@concepta/rockets-core';
import request from 'supertest';

import { E2eMemoryRepository } from './__e2e__/helpers/e2e-memory-repository';
import { ServerAuthAdapterFixture } from './__fixtures__/providers/server-auth.adapter.fixture';
import type { RocketsOptions } from './rockets.module-definition';
import { userMetadataConfigFixture } from './__fixtures__/schemas/user-metadata.schema.fixture';
import { RocketsModule } from './rockets.module';
import { e2eAuthBootstrap } from './__fixtures__/providers/e2e-auth-bootstrap.fixture';

interface ProbeResult {
  readonly actor: Actor | null;
  readonly rowScope: Readonly<Record<string, unknown>> | null;
}

@ApiTags('actor-probe')
@Controller('actor-probe')
class ActorProbeController {
  @Get()
  @ApiOkResponse({ description: 'probe' })
  read(@Req() req: object): ProbeResult {
    const ctx = getAppContext(req);
    return {
      actor: ctx.supports(ActorCtx) ? ctx.with(ActorCtx) : null,
      rowScope: ctx.supports(RowScopeCtx) ? getRowScope(ctx) : null,
    };
  }
}

const baseOptions: RocketsOptions = {
  settings: {},
  auth: e2eAuthBootstrap(ServerAuthAdapterFixture),
  userMetadata: userMetadataConfigFixture,
  repository: E2eMemoryRepository,
};

const rolesScope: RocketsRowScopeResolver = (user) => ({
  roles: user.claims?.roles,
});

describe('RocketsModule rowScope (e2e)', () => {
  let app: INestApplication;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined as unknown as INestApplication;
    }
  });

  async function boot(options: RocketsOptions): Promise<void> {
    const moduleRef = await Test.createTestingModule({
      imports: [RocketsModule.forRoot(options)],
      controllers: [ActorProbeController],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  }

  it('publishes the mapped user data as the row scope, not on the actor', async () => {
    await boot({ ...baseOptions, rowScope: rolesScope });

    const res = await request(app.getHttpServer())
      .get('/actor-probe')
      .set('Authorization', 'Bearer valid-token')
      .expect(200);

    expect(res.body).toEqual({
      actor: { kind: 'role', roles: ['admin'], userId: 'serverauth-user-1' },
      rowScope: { roles: ['admin'] },
    });
  });

  it('publishes the actor alone when the option is omitted', async () => {
    await boot(baseOptions);

    const res = await request(app.getHttpServer())
      .get('/actor-probe')
      .set('Authorization', 'Bearer valid-token')
      .expect(200);

    expect(res.body).toEqual({
      actor: { kind: 'role', roles: ['admin'], userId: 'serverauth-user-1' },
      rowScope: null,
    });
  });
});
