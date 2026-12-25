/**
 * Token claims reaching a tenant resolver through `rowScope` (#119).
 *
 * The auth adapter already puts the token's claims on the authenticated
 * user, but a hook never sees the user, so a `TenantScopeHook` resolving
 * tenants from a claim had nothing to read and every scoped list came back
 * empty. `rowScope` on the module maps the user into the request's
 * `RowScopeCtx`, which the resolver receives as `scope`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  ExecutionContext,
  INestApplication,
  Injectable,
  Provider,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Column, DataSource, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { TypeOrmSqliteRepositoryModule } from '@concepta/rockets-repository-typeorm/sqlite';
import {
  ContextOverlayInterceptor,
  getAppContext,
  withOpenApi,
} from '@concepta/nestjs-core';
import { RowScopeCtx } from '@concepta/nestjs-repository';
import request from 'supertest';
import { z } from 'zod';
import type { AuthorizedUser } from '../domain/interfaces/auth-user.interface';
import type {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
} from '../domain/interfaces/auth-adapter.interface';
import { AuthPublic } from '../decorators/auth-public.decorator';
import { extractBearerToken } from '../infrastructure/auth/extract-bearer-token';
import { defineAuthAdapter } from '../infrastructure/auth/define-auth-adapter';
import { RocketsCoreExceptionsFilter } from '../infrastructure/filters/exceptions.filter';
import { AuthServerGuard } from '../infrastructure/guards/auth-server.guard';
import {
  TenantScopeHook,
  type TenantIdsResolver,
} from '../infrastructure/hooks/tenant-scope.hook';
import { TenantStampHook } from '../infrastructure/hooks/tenant-stamp.hook';
import type { RocketsRowScopeResolver } from '../infrastructure/interceptors/row-scope.overlay';
import { defineResource } from '../infrastructure/resource/define-resource';
import { defineSubResource } from '../infrastructure/resource/define-sub-resource';
import { RocketsCoreModule } from '../rockets-core.module';

/** u1 and u2 carry their dealers as a claim; u3 has no claims at all. */
@Injectable()
class ClaimsAuthAdapter implements AuthAdapterInterface {
  async authenticate(req: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(req);
    if (token === null) return { matched: false };
    if (token === 'u1') {
      return {
        matched: true,
        user: { id: 'u1', sub: 'u1', claims: { dealers: ['d1'] } },
      };
    }
    if (token === 'u2') {
      return {
        matched: true,
        user: { id: 'u2', sub: 'u2', claims: { dealers: ['d2'] } },
      };
    }
    if (token === 'u3') {
      return { matched: true, user: { id: 'u3', sub: 'u3' } };
    }
    return { matched: true, error: new UnauthorizedException() };
  }
}

@Entity('row_scope_cars')
class CarEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) name!: string;
  @Column({ type: 'varchar' }) dealerId!: string;
}

const carCreateSchema = withOpenApi(
  z.object({ name: z.string(), dealerId: z.string() }),
  'CarCreateDto',
);
const carResponseSchema = withOpenApi(
  z.object({ id: z.uuid(), name: z.string(), dealerId: z.string() }),
  'CarResponseDto',
);

function stringList(value: unknown): readonly string[] {
  return Array.isArray(value) &&
    value.every((item): item is string => typeof item === 'string')
    ? value
    : [];
}

const dealersFromScope: TenantIdsResolver = ({ scope }) =>
  stringList(scope.dealerIds);

const DealerScope = TenantScopeHook.for<CarEntity>(CarEntity, {
  tenantKey: 'dealerId',
  resolve: dealersFromScope,
});

const carResource = defineResource<CarEntity>({
  key: 'car',
  entity: CarEntity,
  path: 'cars',
  hooks: [DealerScope],
  operations: {
    list: { output: carResponseSchema },
    create: { input: carCreateSchema, output: carResponseSchema },
  },
});

/** The write side: the same claim decides which dealer a row may name. */
@Entity('row_scope_offers')
class OfferEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) name!: string;
  @Column({ type: 'varchar' }) dealerId!: string;
}

const offerSchema = z.object({ name: z.string(), dealerId: z.string() });
const offerCreateSchema = withOpenApi(offerSchema, 'OfferCreateDto');
const offerUpdateSchema = withOpenApi(offerSchema.partial(), 'OfferUpdateDto');
const offerResponseSchema = withOpenApi(
  offerSchema.extend({ id: z.uuid() }),
  'OfferResponseDto',
);

const offerScope = {
  tenantKey: 'dealerId',
  resolve: dealersFromScope,
} as const;

const offerResource = defineResource<OfferEntity>({
  key: 'offer',
  entity: OfferEntity,
  path: 'offers',
  hooks: [
    TenantScopeHook.for<OfferEntity>(OfferEntity, offerScope),
    TenantStampHook.for<OfferEntity>(OfferEntity, offerScope),
  ],
  operations: {
    create: { input: offerCreateSchema, output: offerResponseSchema },
    update: { input: offerUpdateSchema, output: offerResponseSchema },
  },
});

/**
 * A public route over a tenant-scoped entity, with a resolver that would
 * grant everyone `d1`. Only the hook's own "no actor, no rows" stands
 * between an anonymous caller and the table.
 */
@Entity('row_scope_listings')
class ListingEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) name!: string;
  @Column({ type: 'varchar' }) dealerId!: string;
}

const listingResponseSchema = withOpenApi(
  z.object({ id: z.uuid(), name: z.string(), dealerId: z.string() }),
  'ListingResponseDto',
);

const listingResource = defineResource<ListingEntity>({
  key: 'listing',
  entity: ListingEntity,
  path: 'listings',
  hooks: [
    TenantScopeHook.for<ListingEntity>(ListingEntity, {
      tenantKey: 'dealerId',
      resolve: () => ['d1'],
    }),
  ],
  operations: {
    list: { output: listingResponseSchema, decorators: [AuthPublic()] },
    read: { output: listingResponseSchema },
  },
});

/**
 * Sub-resource case: the parent is tenant-scoped from a claim, and
 * `/dealers/:dealerId/cars` looks the parent up in a guard that runs before
 * the row-scope overlay. That guard has to build the row scope the same way,
 * or the parent lookup never sees the claim.
 */
@Entity('row_scope_dealers')
class DealerEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) name!: string;
  @Column({ type: 'varchar' }) tenantId!: string;
  // Typed only: `subResources` keys must name a property of the parent.
  cars?: DealerCarEntity[];
  visits?: DealerVisitEntity[];
}

@Entity('row_scope_dealer_cars')
class DealerCarEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) name!: string;
  @Column({ type: 'varchar' }) dealerId!: string;
}

/** Tenant-scoped itself, unlike `DealerCarEntity`, on top of its parent. */
@Entity('row_scope_dealer_visits')
class DealerVisitEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) note!: string;
  @Column({ type: 'varchar' }) dealerId!: string;
  @Column({ type: 'varchar' }) tenantId!: string;
}

const dealerCreateSchema = withOpenApi(
  z.object({ name: z.string(), tenantId: z.string() }),
  'DealerCreateDto',
);
const dealerResponseSchema = withOpenApi(
  z.object({ id: z.uuid(), name: z.string(), tenantId: z.string() }),
  'DealerResponseDto',
);
const dealerCarCreateSchema = withOpenApi(
  z.object({ name: z.string() }),
  'DealerCarCreateDto',
);
const dealerCarResponseSchema = withOpenApi(
  z.object({ id: z.uuid(), name: z.string(), dealerId: z.string() }),
  'DealerCarResponseDto',
);

const dealerVisitCreateSchema = withOpenApi(
  z.object({ note: z.string() }),
  'DealerVisitCreateDto',
);
const dealerVisitResponseSchema = withOpenApi(
  z.object({ id: z.uuid(), note: z.string(), tenantId: z.string() }),
  'DealerVisitResponseDto',
);

const TenantDealerScope = TenantScopeHook.for<DealerEntity>(DealerEntity, {
  tenantKey: 'tenantId',
  resolve: dealersFromScope,
});

const visitScope = {
  tenantKey: 'tenantId',
  resolve: dealersFromScope,
} as const;

const dealerResource = defineResource<DealerEntity>({
  key: 'dealer',
  entity: DealerEntity,
  path: 'dealers',
  hooks: [TenantDealerScope],
  operations: {
    list: { output: dealerResponseSchema },
    read: { output: dealerResponseSchema },
    create: { input: dealerCreateSchema, output: dealerResponseSchema },
  },
  subResources: {
    cars: defineSubResource<DealerCarEntity>({
      key: 'dealerCar',
      entity: DealerCarEntity,
      parentKey: 'dealerId',
      owner: false,
      operations: {
        list: { output: dealerCarResponseSchema },
        create: {
          input: dealerCarCreateSchema,
          output: dealerCarResponseSchema,
        },
      },
    }),
    visits: defineSubResource<DealerVisitEntity>({
      key: 'dealerVisit',
      entity: DealerVisitEntity,
      parentKey: 'dealerId',
      owner: false,
      hooks: [
        TenantScopeHook.for<DealerVisitEntity>(DealerVisitEntity, visitScope),
        TenantStampHook.for<DealerVisitEntity>(DealerVisitEntity, visitScope),
      ],
      operations: {
        list: { output: dealerVisitResponseSchema },
        create: {
          input: dealerVisitCreateSchema,
          output: dealerVisitResponseSchema,
        },
      },
    }),
  },
});

const dealerScope: RocketsRowScopeResolver = (user) =>
  user.claims ? { dealerIds: user.claims.dealers } : undefined;

/** An app that already attaches the overlay itself, as upstream documents. */
@Injectable()
class AppOwnedRowScopeOverlay extends ContextOverlayInterceptor {
  readonly ref = RowScopeCtx;

  attach(context: ExecutionContext): void {
    const req = context.switchToHttp().getRequest<{ user?: AuthorizedUser }>();
    getAppContext(req).defineOverlay(
      this.ref,
      { dealerIds: req.user?.claims?.dealers },
      { immutable: true },
    );
  }
}

async function bootApp(
  rowScope?: RocketsRowScopeResolver,
  appProviders: Provider[] = [],
): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      TypeOrmModule.forRoot({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [CarEntity, ListingEntity, OfferEntity],
        synchronize: true,
        dropSchema: true,
      }),
      RocketsCoreModule.forRoot({
        auth: defineAuthAdapter(ClaimsAuthAdapter),
        providers: [ClaimsAuthAdapter],
        repository: TypeOrmSqliteRepositoryModule,
        resources: [carResource, listingResource, offerResource],
        ...(rowScope ? { rowScope } : {}),
        global: true,
      }),
    ],
    providers: [
      { provide: APP_GUARD, useClass: AuthServerGuard },
      { provide: APP_FILTER, useClass: RocketsCoreExceptionsFilter },
      ...appProviders,
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return app;
}

async function seed(app: INestApplication): Promise<void> {
  for (const [token, dealerId] of [
    ['u1', 'd1'],
    ['u2', 'd2'],
  ] as const) {
    await request(app.getHttpServer())
      .post('/cars')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: `car-${dealerId}`, dealerId })
      .expect(201);
  }
}

function dealersIn(body: { data: { dealerId: string }[] }): string[] {
  return body.data.map((row) => row.dealerId);
}

describe('rowScope carries token claims to the tenant resolver (e2e, #119)', () => {
  describe('with rowScope', () => {
    let app: INestApplication;

    beforeAll(async () => {
      app = await bootApp(dealerScope);
      await seed(app);
    }, 30000);

    afterAll(async () => {
      if (app) await app.close();
    });

    it('scopes each user to the dealers in their token', async () => {
      const u1 = await request(app.getHttpServer())
        .get('/cars')
        .set('Authorization', 'Bearer u1')
        .expect(200);
      expect(dealersIn(u1.body)).toEqual(['d1']);

      const u2 = await request(app.getHttpServer())
        .get('/cars')
        .set('Authorization', 'Bearer u2')
        .expect(200);
      expect(dealersIn(u2.body)).toEqual(['d2']);
    });

    it('still fails closed for a user whose token has no claims', async () => {
      const u3 = await request(app.getHttpServer())
        .get('/cars')
        .set('Authorization', 'Bearer u3')
        .expect(200);
      expect(u3.body.data).toEqual([]);
    });

    it("refuses to write a row into another user's dealer", async () => {
      const send = (method: 'post' | 'patch', path: string, body: object) =>
        request(app.getHttpServer())
          [method](path)
          .set('Authorization', 'Bearer u1')
          .send(body);

      const own = await send('post', '/offers', {
        name: 'mine',
        dealerId: 'd1',
      }).expect(201);
      await send('post', '/offers', { name: 'theirs', dealerId: 'd2' }).expect(
        403,
      );
      await send('patch', `/offers/${own.body.id}`, { dealerId: 'd2' }).expect(
        403,
      );

      const stored = await app
        .get(DataSource)
        .getRepository(OfferEntity)
        .find();
      expect(stored).toEqual([
        { id: own.body.id, name: 'mine', dealerId: 'd1' },
      ]);
    });

    it('returns no rows to an anonymous caller, whatever the resolver grants', async () => {
      const listing = await app
        .get(DataSource)
        .getRepository(ListingEntity)
        .save({ name: 'listed', dealerId: 'd1' });

      // The row is there, and the resolver grants it to anyone with an actor.
      await request(app.getHttpServer())
        .get(`/listings/${listing.id}`)
        .set('Authorization', 'Bearer u3')
        .expect(200);

      const anonymous = await request(app.getHttpServer())
        .get('/listings')
        .expect(200);
      expect(anonymous.body.data).toEqual([]);
    });
  });

  describe('without rowScope', () => {
    let app: INestApplication;

    beforeAll(async () => {
      app = await bootApp();
      await seed(app);
    }, 30000);

    afterAll(async () => {
      if (app) await app.close();
    });

    // The gap the option closes: the claim is on the user, but nothing
    // copies it to the row scope, so the resolver sees no dealers.
    it('never shows the resolver the claim', async () => {
      const u1 = await request(app.getHttpServer())
        .get('/cars')
        .set('Authorization', 'Bearer u1')
        .expect(200);
      expect(u1.body.data).toEqual([]);
    });
  });

  // `RowScopeCtx` belongs to upstream, so an app may attach it itself. Core
  // must not register a second, competing overlay unless `rowScope` asks.
  describe('without rowScope, in an app that attaches its own RowScopeCtx', () => {
    let app: INestApplication;

    beforeAll(async () => {
      app = await bootApp(undefined, [
        { provide: APP_INTERCEPTOR, useClass: AppOwnedRowScopeOverlay },
      ]);
      await seed(app);
    }, 30000);

    afterAll(async () => {
      if (app) await app.close();
    });

    it('boots, serves requests and scopes rows by the overlay of the app', async () => {
      const u1 = await request(app.getHttpServer())
        .get('/cars')
        .set('Authorization', 'Bearer u1')
        .expect(200);
      expect(dealersIn(u1.body)).toEqual(['d1']);

      const u3 = await request(app.getHttpServer())
        .get('/cars')
        .set('Authorization', 'Bearer u3')
        .expect(200);
      expect(u3.body.data).toEqual([]);
    });
  });

  describe('on a sub-resource', () => {
    let app: INestApplication;
    let ownDealer: string;
    let otherDealer: string;

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          TypeOrmModule.forRoot({
            type: 'better-sqlite3',
            database: ':memory:',
            entities: [DealerEntity, DealerCarEntity, DealerVisitEntity],
            synchronize: true,
            dropSchema: true,
          }),
          RocketsCoreModule.forRoot({
            auth: defineAuthAdapter(ClaimsAuthAdapter),
            providers: [ClaimsAuthAdapter],
            repository: TypeOrmSqliteRepositoryModule,
            resources: [dealerResource],
            rowScope: dealerScope,
            global: true,
          }),
        ],
        providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
      }).compile();
      app = moduleRef.createNestApplication();
      await app.init();

      const own = await request(app.getHttpServer())
        .post('/dealers')
        .set('Authorization', 'Bearer u1')
        .send({ name: 'own', tenantId: 'd1' })
        .expect(201);
      ownDealer = own.body.id;
      const other = await request(app.getHttpServer())
        .post('/dealers')
        .set('Authorization', 'Bearer u2')
        .send({ name: 'other', tenantId: 'd2' })
        .expect(201);
      otherDealer = other.body.id;
    }, 30000);

    afterAll(async () => {
      if (app) await app.close();
    });

    it('lets the parent lookup see the claim, so nested routes work', async () => {
      await request(app.getHttpServer())
        .get(`/dealers/${ownDealer}`)
        .set('Authorization', 'Bearer u1')
        .expect(200);

      await request(app.getHttpServer())
        .post(`/dealers/${ownDealer}/cars`)
        .set('Authorization', 'Bearer u1')
        .send({ name: 'nested' })
        .expect(201);

      const cars = await request(app.getHttpServer())
        .get(`/dealers/${ownDealer}/cars`)
        .set('Authorization', 'Bearer u1')
        .expect(200);
      expect(cars.body.data).toHaveLength(1);
    });

    it("still keeps another tenant's parent out of reach", async () => {
      await request(app.getHttpServer())
        .get(`/dealers/${otherDealer}/cars`)
        .set('Authorization', 'Bearer u1')
        .expect(404);
    });

    // An empty list is a 200, so losing the claims anywhere on the way to
    // the resolver looks like a working request with nothing to show. These
    // assert that the rows are THERE, on the two routes that build the row
    // scope separately: the interceptor's and, for the parent, the guard's.
    it('returns rows from a tenant-scoped list for a user with claims', async () => {
      const dealers = await request(app.getHttpServer())
        .get('/dealers')
        .set('Authorization', 'Bearer u1')
        .expect(200);
      expect(dealers.body.data).not.toHaveLength(0);
      expect(dealers.body.data).toEqual([
        { id: ownDealer, name: 'own', tenantId: 'd1' },
      ]);
    });

    it('returns rows from a tenant-scoped list through a parent route', async () => {
      await request(app.getHttpServer())
        .post(`/dealers/${ownDealer}/visits`)
        .set('Authorization', 'Bearer u1')
        .send({ note: 'mine' })
        .expect(201);
      // Under the same parent, for another tenant. Without it an unscoped
      // nested list would pass too.
      await app
        .get(DataSource)
        .getRepository(DealerVisitEntity)
        .save({ note: 'theirs', dealerId: ownDealer, tenantId: 'd2' });

      const visits = await request(app.getHttpServer())
        .get(`/dealers/${ownDealer}/visits`)
        .set('Authorization', 'Bearer u1')
        .expect(200);
      expect(visits.body.data).not.toHaveLength(0);
      expect(
        visits.body.data.map((row: { note: string; tenantId: string }) => [
          row.note,
          row.tenantId,
        ]),
      ).toEqual([['mine', 'd1']]);
    });
  });
});
