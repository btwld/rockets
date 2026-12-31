import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INestApplication, Injectable } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  AuthServerGuard,
  defineAuthAdapter,
  extractBearerToken,
  RocketsCoreModule,
  type AuthAdapterInterface,
  type AuthAttemptResult,
  type AuthRequest,
} from '@concepta/rockets-core';
import { bindZodResources, f } from '@concepta/rockets-core/zod';
import request from 'supertest';
import { z } from 'zod';

import { InMemoryFirestoreBackend } from '../backends/in-memory-firestore.backend';
import { defineFirestoreRepository } from '../integration/define-firestore-repository';
import { firestoreZodEntityCompiler } from '../zod';

const { zodResource } = bindZodResources(firestoreZodEntityCompiler);

const memoSchema = z.object({
  id: f.pk(),
  title: f.string(),
  body: f.string().nullable().optional(),
  status: f.string({ default: 'draft' }),
  dateDeleted: f.deletedAt(),
});

const memos = zodResource({
  name: 'FirestoreMemo',
  schema: memoSchema,
  table: 'zod_memos',
  path: 'memos',
  operations: {
    list: true,
    read: true,
    create: true,
    update: true,
    replace: true,
    delete: { soft: true },
    restore: true,
  },
});

const folderSchema = z.object({ id: f.pk(), name: f.string() });

/** Owned rows with a plain foreign key: core's owner hooks on Firestore. */
const notes = zodResource({
  name: 'FirestoreNote',
  schema: z.object({
    id: f.pk(),
    title: f.string(),
    folderId: f.fk(() => folderSchema),
    userId: f.owner(),
  }),
  table: 'zod_notes',
  path: 'notes',
  operations: ['list', 'read', 'create', 'update'],
});

@Injectable()
class BearerAuthAdapter implements AuthAdapterInterface {
  async authenticate(authRequest: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(authRequest);
    if (token === null) return { matched: false };
    return { matched: true, user: { id: token, sub: token } };
  }
}

describe('zod resource on Firestore (e2e)', () => {
  let app: INestApplication;
  const backend = new InMemoryFirestoreBackend();

  const send = (
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    user = 'u1',
  ) =>
    request(app.getHttpServer())[method](path).auth(user, { type: 'bearer' });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(BearerAuthAdapter),
          providers: [BearerAuthAdapter],
          repository: defineFirestoreRepository({ backend }),
          resources: [memos, notes],
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('creates, reads, updates, soft-deletes and restores', async () => {
    const created = await send('post', '/memos')
      .send({ title: 'Plan', body: 'draft' })
      .expect(201);
    const id = z.uuid().parse(created.body.id);
    expect(created.body).toEqual({
      id,
      title: 'Plan',
      body: 'draft',
      status: 'draft',
      dateDeleted: null,
    });

    await send('patch', `/memos/${id}`).send({ title: 'Ship' }).expect(200);
    const read = await send('get', `/memos/${id}`).expect(200);
    expect(read.body).toEqual({
      id,
      title: 'Ship',
      body: 'draft',
      status: 'draft',
      dateDeleted: null,
    });

    await send('delete', `/memos/${id}`).expect(204);
    await send('get', `/memos/${id}`).expect(404);
    const listed = await send('get', '/memos').expect(200);
    expect(listed.body.data).toEqual([]);

    await send('patch', `/memos/restore/${id}`).expect(204);
    await send('get', `/memos/${id}`).expect(200);
  });

  it('stores the schema fields in the collection named by table', async () => {
    const created = await send('post', '/memos')
      .send({ title: 'Stored' })
      .expect(201);
    expect(await backend.get('zod_memos', created.body.id)).toEqual({
      id: created.body.id,
      title: 'Stored',
      status: 'draft',
      dateDeleted: null,
    });
  });

  it('replace keeps stored fields the schema does not declare', async () => {
    const id = '0b0f6a52-6a0c-4c7e-9d43-0f1f0a5f2c11';
    await backend.create('zod_memos', id, {
      id,
      title: 'Before',
      body: 'old body',
      status: 'draft',
      dateDeleted: null,
      legacy: { owner: 'billing' },
    });

    const replaced = await send('put', `/memos/${id}`)
      .send({ title: 'After' })
      .expect(200);
    expect(replaced.body).not.toHaveProperty('legacy');

    const stored = await backend.get('zod_memos', id);
    expect(stored).toMatchObject({
      title: 'After',
      dateDeleted: null,
      legacy: { owner: 'billing' },
    });
    // A declared field the request omits is still replaced away.
    expect(stored).not.toHaveProperty('body');
  });

  it('reads a field a document lacks as its default, or null', async () => {
    const id = '5f0d2b38-2f2e-4f4f-9a51-2c0f7e7d6a10';
    await backend.create('zod_memos', id, {
      id,
      title: 'Written before body existed',
      dateDeleted: null,
    });
    const listed = await send('get', '/memos').expect(200);
    expect(listed.body.data).toContainEqual({
      id,
      title: 'Written before body existed',
      body: null,
      status: 'draft',
      dateDeleted: null,
    });
  });

  it('stamps the owner, keeps the foreign key and hides other owners', async () => {
    const folderId = 'c1a7a1e2-6f0e-4b2f-8f8e-3d1f6f0b7a55';
    // The token is the user id, and `f.owner()` stores a uuid.
    const owner = '4a0f7f7e-3f0e-4c1a-9f0c-6f1f0a5b8c21';
    const other = '9b2d6c54-1d7b-4e6e-8a35-7c2e4d9f1b63';
    const created = await send('post', '/notes', owner)
      .send({ title: 'Mine', folderId })
      .expect(201);
    const { id } = created.body;
    expect(created.body).toEqual({
      id,
      title: 'Mine',
      folderId,
      userId: owner,
    });

    await send('get', `/notes/${id}`, other).expect(404);
    await send('patch', `/notes/${id}`, other)
      .send({ title: 'Taken' })
      .expect(404);
    const others = await send('get', '/notes', other).expect(200);
    expect(others.body.data).toEqual([]);
    const own = await send('get', '/notes', owner).expect(200);
    expect(own.body.data).toEqual([created.body]);
  });
});
