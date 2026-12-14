/**
 * Stored-row contract of explicit `defineResource` records with Zod rows,
 * compiled by the built TypeORM compiler and served over real SQLite.
 */
import {
  createServer,
  defineAuthAdapter,
  defineEntity,
  defineResource,
  extractBearerToken,
  type AuthAttemptResult,
  type AuthRequest,
} from '../index';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';
import { Injectable, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

@Injectable()
class Identity {
  async authenticate(req: AuthRequest): Promise<AuthAttemptResult> {
    const id = extractBearerToken(req);
    return id ? { matched: true, user: { id, sub: id } } : { matched: false };
  }
}

const memo = defineEntity({
  title: z.string().trim().min(1),
  note: z.string().optional(),
  tag: z.string().nullish(),
});
const memoInput = memo.omit({ id: true }).strict();

const memos = defineResource({
  name: 'Memo',
  entity: memo.extend({ ownerId: z.string() }),
  owner: 'ownerId',
  output: memo.strict(),
  operations: {
    list: true,
    read: true,
    create: { input: memoInput },
    update: { input: memoInput.partial() },
  },
});

const repository = defineTypeOrmRepository({
  type: 'sqlite',
  database: ':memory:',
  synchronize: true,
});

describe('explicit record writes over Zod rows', () => {
  let app: INestApplication;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        createServer({
          auth: { ...defineAuthAdapter(Identity), identity: { repository } },
          resources: [memos],
        }),
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => app?.close());

  const api = () => request(app.getHttpServer());
  const as = { type: 'bearer' } as const;

  it('keeps an omitted optional field omitted on every read and edit', async () => {
    const created = await api()
      .post('/memos')
      .auth('a', as)
      .send({ title: 'Plan' })
      .expect(201);
    const id = z.uuid().parse(created.body.id);
    expect(created.body).not.toHaveProperty('note');
    expect(
      await app.get(DataSource).query('SELECT note, tag FROM memos'),
    ).toEqual([{ note: null, tag: null }]);
    const read = await api().get(`/memos/${id}`).auth('a', as).expect(200);
    expect(read.body).toEqual({ id, title: 'Plan', tag: null });
    const list = await api().get('/memos').auth('a', as).expect(200);
    expect(list.body.data).toEqual([read.body]);
    await api()
      .patch(`/memos/${id}`)
      .auth('a', as)
      .send({ title: 'Ship' })
      .expect(200, { id, title: 'Ship', tag: null });
    await api()
      .patch(`/memos/${id}`)
      .auth('a', as)
      .send({ note: 'n' })
      .expect(200, { id, title: 'Ship', note: 'n', tag: null });
  });
});
