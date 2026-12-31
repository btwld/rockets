/**
 * A filter by a relation into a scoped entity, on a read that also joins an
 * unscoped one, against a real Postgres. The candidate lookup pages a joined
 * query, and every dialect builds that SQL its own way.
 *
 * Needs `ROCKETS_TEST_POSTGRES_URL`. It throws without it: a skipped suite
 * would read as a passing one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type INestApplication,
  Injectable,
  type PlainLiteralObject,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { AppContextHost } from '@concepta/nestjs-core';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';
import { typeOrmZodEntityCompiler } from '@concepta/rockets-repository-typeorm/zod';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import {
  type AuthAdapterInterface,
  type AuthAttemptResult,
  type AuthRequest,
  AuthServerGuard,
  defineAuthAdapter,
  extractBearerToken,
  getDynamicRepositoryToken,
  type RepositoryInterface,
  RocketsCoreModule,
  TransactionScope,
  Where,
} from '@concepta/rockets-core';
import { bindZodResources, f } from '@concepta/rockets-core/zod';

const { zodResource } = bindZodResources(typeOrmZodEntityCompiler);

const url = process.env.ROCKETS_TEST_POSTGRES_URL;
if (!url) {
  throw new Error(
    'ROCKETS_TEST_POSTGRES_URL is not set. This suite needs a Postgres ' +
      'database; it does not skip.',
  );
}

const SCHEMA = `rockets_scoped_${randomBytes(4).toString('hex')}`;
const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';

const sql = async (statement: string): Promise<void> => {
  const connection = new DataSource({ type: 'postgres', url });
  await connection.initialize();
  try {
    await connection.query(statement);
  } finally {
    await connection.destroy();
  }
};

@Injectable()
class Identity implements AuthAdapterInterface {
  async authenticate(req: AuthRequest): Promise<AuthAttemptResult> {
    const id = extractBearerToken(req);
    return id ? { matched: true, user: { id, sub: id } } : { matched: false };
  }
}

const folderSchema = z.object({
  id: f.pk(),
  name: f.string(),
  userId: f.owner(),
});
const topicSchema = z.object({ id: f.pk(), name: f.string() });
const noteSchema = z.object({
  id: f.pk(),
  title: f.string(),
  folderId: f.fk(() => folderSchema, { expose: true }),
  topicId: f.fk(() => topicSchema, { expose: true }),
});

const resources = [
  zodResource({
    name: 'PgScopeFolder',
    schema: folderSchema,
    path: 'folders',
    operations: ['create'],
  }),
  zodResource({
    name: 'PgScopeTopic',
    schema: topicSchema,
    path: 'topics',
    operations: ['create'],
  }),
  zodResource({
    name: 'PgScopeNote',
    schema: noteSchema,
    path: 'notes',
    operations: ['create', 'list'],
  }),
];

describe('a filter by a scoped relation beside a joined one on Postgres', () => {
  let app: INestApplication;

  const create = async (path: string, body: object): Promise<string> => {
    const res = await request(app.getHttpServer())
      .post(path)
      .auth(ALICE, { type: 'bearer' })
      .send(body)
      .expect(201);
    return res.body.id;
  };

  beforeAll(async () => {
    await sql(`CREATE SCHEMA "${SCHEMA}"`);
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(Identity),
          providers: [Identity],
          repository: defineTypeOrmRepository({
            type: 'postgres',
            url,
            schema: SCHEMA,
            synchronize: true,
          }),
          resources,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    const topicId = await create('/topics', { name: 'joined' });
    for (const name of ['wanted', 'other']) {
      const folderId = await create('/folders', { name });
      for (const suffix of ['a', 'b']) {
        await create('/notes', {
          title: `${name}-${suffix}`,
          folderId,
          topicId,
        });
      }
    }
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await sql(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
    }
  });

  it('pages the rows whose related row the caller can read', async () => {
    const list = (user: string) =>
      request(app.getHttpServer())
        .get(
          '/notes?filter=folder.name||$eq||wanted&sort=title,ASC&limit=1&page=2',
        )
        .auth(user, { type: 'bearer' })
        .expect(200);
    const mine = await list(ALICE);
    expect(mine.body.total).toBe(2);
    expect(mine.body.data).toMatchObject([
      {
        title: 'wanted-b',
        folder: { name: 'wanted' },
        topic: { name: 'joined' },
      },
    ]);
    expect((await list(BOB)).body.total).toBe(0);
  });

  it('answers the same inside a transaction', async () => {
    const notes = app.get<RepositoryInterface<PlainLiteralObject>>(
      getDynamicRepositoryToken('pgScopeNote'),
    );
    const rows = await app
      .get(TransactionScope)
      .run(new AppContextHost(), (ctx) =>
        notes.find({
          where: Where.rel(
            'folder',
            Where.eq<PlainLiteralObject>('name', 'wanted'),
          ),
          join: [{ relation: 'folder' }, { relation: 'topic' }],
          ctx,
        }),
      );
    expect(rows).toHaveLength(2);
    expect(
      await notes.findOne({
        where: Where.eq<PlainLiteralObject>('title', 'other-a'),
        select: ['title'],
        join: [{ relation: 'topic' }],
      }),
    ).toMatchObject({ title: 'other-a', topic: { name: 'joined' } });
  });
});
