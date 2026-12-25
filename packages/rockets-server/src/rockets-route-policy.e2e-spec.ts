/**
 * `routePolicy` forwarded through `RocketsModule` — the composition path
 * the core README advertises coverage for, and the one where
 * package-owned controllers (the `/me` controller) actually exist.
 *
 * `AuthServerGuard` is what this module registers as the global guard,
 * and the audit recognises it as authentication WITHOUT `authGuards` —
 * that recognition is the load-bearing half of these tests.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { Controller, Get, INestApplication, Injectable } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { RouteAuditService } from '@concepta/rockets-core';

import { E2eMemoryRepository } from './__e2e__/helpers/e2e-memory-repository';
import { ServerAuthAdapterFixture } from './__fixtures__/providers/server-auth.adapter.fixture';
import type { RocketsOptions } from './rockets.module-definition';
import { userMetadataConfigFixture } from './__fixtures__/schemas/user-metadata.schema.fixture';
import { RocketsModule } from './rockets.module';
import { e2eAuthBootstrap } from './__fixtures__/providers/e2e-auth-bootstrap.fixture';

@Injectable()
class JwtLikeGuard {
  canActivate(): boolean {
    return true;
  }
}

const baseOptions: RocketsOptions = {
  settings: {},
  auth: e2eAuthBootstrap(ServerAuthAdapterFixture),
  userMetadata: userMetadataConfigFixture,
  repository: E2eMemoryRepository,
};

describe('RocketsModule routePolicy (e2e)', () => {
  let app: INestApplication;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined as unknown as INestApplication;
    }
  });

  it('audits package-owned routes: MeController appears guarded by AuthServerGuard', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [RocketsModule.forRoot({ ...baseOptions, routePolicy: {} })],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();

    const report = app.get(RouteAuditService).audit();

    // The guard this module registers is recognised as authentication
    // without any `authGuards` declaration.
    expect(report.authGuards).toEqual(['AuthServerGuard']);
    const me = report.routes.find((route) => route.id === 'GET /me');
    expect(me).toMatchObject({
      controller: 'MeController',
      authentication: 'guarded',
    });
  });

  // `/me` reads and writes only the caller's own record, so it carries
  // a recorded exemption instead of a grant: `requireAcl` accepts it and
  // the report says why.
  it('requireAcl accepts the package-owned /me through its exemption', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsModule.forRoot({
          ...baseOptions,
          routePolicy: { requireAcl: true },
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();

    const me = app
      .get(RouteAuditService)
      .audit()
      .routes.find((route) => route.id === 'GET /me');
    expect(me).toMatchObject({
      aclAction: null,
      aclExempt: expect.stringContaining("caller's own record"),
    });
  });

  it('allowControllers matches by identity, not by name', async () => {
    // An authenticated controller with neither a grant nor an exemption.
    @ApiTags('reports')
    @Controller('reports')
    class ReportsController {
      @Get()
      @ApiOkResponse({ description: 'Reports' })
      list(): void {}
    }

    // A decoy sharing the NAME must not exempt the real controller —
    // name matching would pass here; identity matching must not.
    class FakeReportsController {}
    Object.defineProperty(FakeReportsController, 'name', {
      value: 'ReportsController',
    });

    await expect(
      Test.createTestingModule({
        imports: [
          RocketsModule.forRoot({
            ...baseOptions,
            controllers: [ReportsController],
            routePolicy: {
              requireAcl: true,
              allowControllers: [FakeReportsController],
            },
          }),
        ],
      })
        .compile()
        .then((ref) => ref.createNestApplication().init()),
    ).rejects.toThrow(
      /requireAcl[\s\S]*GET \/reports[\s\S]*no AccessControlGrant/,
    );

    // The real class silences it.
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsModule.forRoot({
          ...baseOptions,
          controllers: [ReportsController],
          routePolicy: {
            requireAcl: true,
            allowControllers: [ReportsController],
          },
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    expect(app).toBeDefined();
  });
});

// ── The integration-owned-guard seam (the defineRocketsAuth shape) ──

describe('routePolicy with an integration-contributed guard (e2e)', () => {
  let app: INestApplication;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = undefined as unknown as INestApplication;
    }
  });

  // A bootstrap that swaps a global guard must also tell the audit WHICH
  // class the swap installs. Without the contribution merge this app
  // reports every route `unguarded-app`; the same mechanism carries
  // integration-owned authorization guards.
  it('recognises contributed guards without explicit guard lists', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsModule.forRoot({
          ...baseOptions,
          auth: {
            ...e2eAuthBootstrap(ServerAuthAdapterFixture),
            contributes: {
              enableGlobalGuard: false,
              providesAppGuard: true,
              authGuards: [JwtLikeGuard],
            },
          },
          routePolicy: { requireAuth: true },
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: JwtLikeGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();

    const report = app.get(RouteAuditService).audit();
    // The swap is recognised; AuthServerGuard was deliberately not
    // registered (enableGlobalGuard: false), so this is the ONLY guard.
    expect(report.authGuards).toEqual(['JwtLikeGuard']);
    expect(report.globalGuards).toEqual(['JwtLikeGuard']);
  });
});
