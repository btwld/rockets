/**
 * Overlapping `If-Match` writes against a real Postgres.
 *
 * SQLite serialises every write on one connection, so it cannot show
 * whether two requests that both read version N can both write. Postgres
 * runs them concurrently. A versioned resource's writes are transactional
 * by default (interim, until upstream checks the version in the write
 * statement itself); this proves that default gives exactly one winner.
 *
 * Needs `ROCKETS_TEST_POSTGRES_URL`. It throws without it: a skipped suite
 * would read as a passing one.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  INestApplication,
  Injectable,
  type PlainLiteralObject,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { Column, Entity, PrimaryGeneratedColumn, VersionColumn } from 'typeorm';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';
import request from 'supertest';
import { z } from 'zod';
import type {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
} from '../domain/interfaces/auth-adapter.interface';
import { extractBearerToken } from '../infrastructure/auth/extract-bearer-token';
import { defineAuthAdapter } from '../infrastructure/auth/define-auth-adapter';
import { AuthServerGuard } from '../infrastructure/guards/auth-server.guard';
import {
  EntityHook,
  PassthroughEntityHookBase,
} from '../infrastructure/hooks/entity-hook';
import { RocketsCoreModule } from '../rockets-core.module';
import { defineResource } from '../infrastructure/resource/define-resource';
import { Operation, withOpenApi } from '@concepta/nestjs-core';
import { f, zodResource } from '../zod';
import { createRendezvous } from '../__fixtures__/rendezvous.fixture';

const url = process.env.ROCKETS_TEST_POSTGRES_URL;
if (!url) {
  throw new Error(
    'ROCKETS_TEST_POSTGRES_URL is not set. This suite needs a Postgres ' +
      'database; it does not skip.',
  );
}

const PAIRS = 20;

/**
 * The suite creates its tables in a schema of its own and drops only that
 * schema, so the URL may name a database that holds other data. A sentinel
 * table in `public`, the schema TypeORM uses by default, proves nothing
 * outside the suite's schema is dropped or changed.
 */
const suffix = randomBytes(4).toString('hex');
const SCHEMA = `rockets_versioned_${suffix}`;
const SENTINEL = `public."rockets_sentinel_${suffix}"`;

const sql = async (statements: readonly string[]): Promise<unknown[][]> => {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const rows: unknown[][] = [];
    for (const statement of statements) {
      rows.push((await client.query(statement)).rows);
    }
    return rows;
  } finally {
    await client.end();
  }
};

@Injectable()
class StubAuthAdapter implements AuthAdapterInterface {
  async authenticate(req: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(req);
    if (token === null) return { matched: false };
    if (token === 'u1') return { matched: true, user: { id: 'u1', sub: 'u1' } };
    return { matched: true, error: new UnauthorizedException() };
  }
}

@Entity('pg_versioned_rows')
class VersionedRowEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) name!: string;
  @VersionColumn() version!: number;
}

/**
 * When armed, holds each write until the pair has arrived, so both have
 * read the row before either writes.
 */
let hold: (() => Promise<void>) | undefined;
const armPair = (): void => {
  hold = createRendezvous(2);
};

@EntityHook({ entity: VersionedRowEntity })
@Injectable()
class HoldWritesHook extends PassthroughEntityHookBase<PlainLiteralObject> {
  override async beforeUpdate(payload: PlainLiteralObject) {
    await hold?.();
    return payload;
  }
  override async beforeReplace(payload: PlainLiteralObject) {
    await hold?.();
    return payload;
  }
  override async beforeDelete(payload: PlainLiteralObject) {
    await hold?.();
    return payload;
  }
}

const rowResource = zodResource({
  name: 'PgVersionedRow',
  schema: z.object({ id: f.pk(), name: f.string(), version: f.version() }),
  entity: VersionedRowEntity,
  path: 'pg-versioned-rows',
  tags: ['PgVersionedRows'],
  hooks: [HoldWritesHook],
  operations: ['read', 'create', 'update', 'replace', 'delete'],
});

/** The same shape, hand-written: only TypeORM knows about its version. */
@Entity('pg_class_versioned_rows')
class ClassVersionedRowEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) name!: string;
  @VersionColumn() version!: number;
}

@EntityHook({ entity: ClassVersionedRowEntity })
@Injectable()
class HoldClassWritesHook extends PassthroughEntityHookBase<ClassVersionedRowEntity> {
  override async beforeUpdate(payload: ClassVersionedRowEntity) {
    await hold?.();
    return payload;
  }
  override async beforeReplace(payload: ClassVersionedRowEntity) {
    await hold?.();
    return payload;
  }
  override async beforeDelete(payload: ClassVersionedRowEntity) {
    await hold?.();
    return payload;
  }
}

const classInput = (name: string) =>
  withOpenApi(z.object({ name: z.string() }), name);

const classRowResource = defineResource<ClassVersionedRowEntity>({
  entity: ClassVersionedRowEntity,
  path: 'pg-class-versioned-rows',
  tags: ['PgClassVersionedRows'],
  hooks: [HoldClassWritesHook],
  dto: {
    response: withOpenApi(
      z.object({ id: z.uuid(), name: z.string(), version: z.number() }),
      'PgClassVersionedRowResponseDto',
    ),
    create: classInput('PgClassVersionedRowCreateDto'),
    update: classInput('PgClassVersionedRowUpdateDto'),
    replace: classInput('PgClassVersionedRowReplaceDto'),
  },
  operations: [
    Operation.Read,
    Operation.Create,
    Operation.Update,
    Operation.Replace,
    Operation.Delete,
  ],
});

describe.each([
  ['a zod resource', 'pg-versioned-rows'],
  ['a class-based resource', 'pg-class-versioned-rows'],
])('overlapping If-Match writes on Postgres: %s', (_label, path) => {
  let app: INestApplication;

  const create = async () => {
    const res = await request(app.getHttpServer())
      .post(`/${path}`)
      .set('Authorization', 'Bearer u1')
      .send({ name: 'first' })
      .expect(201);
    return res.body as { id: string; version: number };
  };

  const write = (
    method: 'patch' | 'put' | 'delete',
    row: { id: string; version: number },
    name: string,
  ) => {
    const req = request(app.getHttpServer())
      [method](`/${path}/${row.id}`)
      .set('Authorization', 'Bearer u1')
      .set('If-Match', `"${row.version}"`);
    return method === 'delete' ? req : req.send({ name });
  };

  const version = async (id: string) => {
    const res = await request(app.getHttpServer())
      .get(`/${path}/${id}`)
      .set('Authorization', 'Bearer u1')
      .expect(200);
    return res.body.version as number;
  };

  beforeAll(async () => {
    await sql([
      `CREATE SCHEMA "${SCHEMA}"`,
      `CREATE TABLE ${SENTINEL} (id int)`,
      `INSERT INTO ${SENTINEL} VALUES (1)`,
    ]);
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(StubAuthAdapter),
          providers: [StubAuthAdapter],
          repository: defineTypeOrmRepository({
            type: 'postgres',
            url,
            schema: SCHEMA,
            synchronize: true,
          }),
          resources: [rowResource, classRowResource],
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    try {
      if (app) await app.close();
    } finally {
      await sql([
        `DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`,
        `DROP TABLE IF EXISTS ${SENTINEL}`,
      ]);
    }
  });

  it(`gives one 200 and one 409 for each of ${PAIRS} overlapping PATCH pairs`, async () => {
    for (let pair = 0; pair < PAIRS; pair += 1) {
      const row = await create();
      armPair();
      const responses = await Promise.all([
        write('patch', row, 'a'),
        write('patch', row, 'b'),
      ]);
      hold = undefined;

      expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
      expect(await version(row.id)).toBe(row.version + 1);
    }
  });

  it('gives one 200 and one 409 for overlapping PUTs', async () => {
    const row = await create();
    armPair();
    const responses = await Promise.all([
      write('put', row, 'a'),
      write('put', row, 'b'),
    ]);
    hold = undefined;

    expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(await version(row.id)).toBe(row.version + 1);
  });

  it('lets one of an overlapping DELETE and PATCH win', async () => {
    const row = await create();
    armPair();
    const responses = await Promise.all([
      write('delete', row, ''),
      write('patch', row, 'b'),
    ]);
    hold = undefined;

    const statuses = responses.map((res) => res.status);
    expect(statuses.filter((status) => status === 409)).toHaveLength(1);
    expect(statuses.filter((status) => status < 300)).toHaveLength(1);
  });

  it('lets overlapping writes to two different rows both succeed', async () => {
    const first = await create();
    const second = await create();
    armPair();
    const responses = await Promise.all([
      write('patch', first, 'a'),
      write('patch', second, 'b'),
    ]);
    hold = undefined;

    expect(responses.map((res) => res.status)).toEqual([200, 200]);
  });

  // Last, so it sees the database after every write above.
  it('writes only to its own schema', async () => {
    const [tables, sentinel] = await sql([
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = '${SCHEMA}' ORDER BY table_name`,
      `SELECT id FROM ${SENTINEL}`,
    ]);
    expect(tables).toEqual([
      { table_name: 'pg_class_versioned_rows' },
      { table_name: 'pg_versioned_rows' },
    ]);
    expect(sentinel).toEqual([{ id: 1 }]);
  });
});
