import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INestApplication, Injectable } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  AuthServerGuard,
  defineAuthAdapter,
  defineResource,
  extractBearerToken,
  OwnerScopeHook,
  OwnerStampHook,
  RocketsCoreExceptionsFilter,
  RocketsCoreModule,
  type AuthAdapterInterface,
  type AuthAttemptResult,
  type AuthRequest,
  withOpenApi,
} from '@concepta/rockets-core';
import request from 'supertest';
import { z } from 'zod';

import { InMemoryFirestoreBackend } from '../backends/in-memory-firestore.backend';
import { defineFirestoreRepository } from '../integration/define-firestore-repository';
import { defineFirestoreEntity } from '../repository/firestore-entity-columns';

class RelationAuthorEntity {
  id!: string;
  name!: string;
}
defineFirestoreEntity(RelationAuthorEntity, { columns: ['id', 'name'] });

class RelationNoteEntity {
  id!: string;
  body!: string;
  authorId!: string;
  author?: RelationAuthorEntity;
}
defineFirestoreEntity(RelationNoteEntity, {
  columns: ['id', 'body', 'authorId'],
  relations: {
    author: { target: () => RelationAuthorEntity, from: 'authorId' },
  },
});

const authorResponseSchema = withOpenApi(
  z.object({ id: z.string(), name: z.string() }),
  'FirestoreRelationAuthorResponseDto',
);
const authorCreateSchema = withOpenApi(
  z.object({ name: z.string() }),
  'FirestoreRelationAuthorCreateDto',
);
const noteResponseSchema = withOpenApi(
  z.object({ id: z.string(), body: z.string(), authorId: z.string() }),
  'FirestoreRelationNoteResponseDto',
);
const noteCreateSchema = withOpenApi(
  z.object({ body: z.string(), authorId: z.string() }),
  'FirestoreRelationNoteCreateDto',
);
const noteUpdateSchema = withOpenApi(
  z.object({ body: z.string().optional() }),
  'FirestoreRelationNoteUpdateDto',
);

const authorResource = defineResource<RelationAuthorEntity>({
  entity: RelationAuthorEntity,
  path: 'firestore-relation-authors',
  operations: {
    create: { input: authorCreateSchema, output: authorResponseSchema },
  },
});

/**
 * A resource that joins a relation gets the update reload hook. Firestore
 * cannot join and rejects a read after a write inside a transaction, so
 * the hook must not read here: a transactional update would answer 400.
 */
const noteResource = defineResource<RelationNoteEntity>({
  entity: RelationNoteEntity,
  path: 'firestore-relation-notes',
  relations: (rel) => [
    rel(RelationAuthorEntity, 'author', { federated: true }),
  ],
  operations: {
    read: { output: noteResponseSchema },
    create: { input: noteCreateSchema, output: noteResponseSchema },
    update: {
      input: noteUpdateSchema,
      output: noteResponseSchema,
      transactional: true,
    },
  },
});

@Injectable()
class BearerAuthAdapter implements AuthAdapterInterface {
  async authenticate(authRequest: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(authRequest);
    if (token === null) return { matched: false };
    return { matched: true, user: { id: token, sub: token } };
  }
}

describe('Firestore update of a resource with a relation (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const backend = new InMemoryFirestoreBackend();
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(BearerAuthAdapter),
          providers: [BearerAuthAdapter],
          repository: defineFirestoreRepository({ backend }),
          resources: [authorResource, noteResource],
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

  it('answers a transactional update without reading after the write', async () => {
    const server = () => request(app.getHttpServer());
    const author = await server()
      .post('/firestore-relation-authors')
      .auth('u1', { type: 'bearer' })
      .send({ name: 'Ada' })
      .expect(201);
    const note = await server()
      .post('/firestore-relation-notes')
      .auth('u1', { type: 'bearer' })
      .send({ body: 'draft', authorId: author.body.id })
      .expect(201);

    const updated = await server()
      .patch(`/firestore-relation-notes/${note.body.id}`)
      .auth('u1', { type: 'bearer' })
      .send({ body: 'final' })
      .expect(200);
    expect(noteResponseSchema.parse(updated.body).body).toBe('final');
  });
});

class ScopedAuthorEntity {
  id!: string;
  name!: string;
  userId!: string;
}
defineFirestoreEntity(ScopedAuthorEntity, {
  columns: ['id', 'name', 'userId'],
});

class ScopedNoteEntity {
  id!: string;
  body!: string;
  authorId!: string;
  author?: ScopedAuthorEntity;
}
defineFirestoreEntity(ScopedNoteEntity, {
  columns: ['id', 'body', 'authorId'],
  relations: {
    author: { target: () => ScopedAuthorEntity, from: 'authorId' },
  },
});

const scopedNoteResponseSchema = withOpenApi(
  z.object({
    id: z.string(),
    body: z.string(),
    authorId: z.string(),
    author: z.object({ id: z.string() }).nullable().optional(),
  }),
  'FirestoreScopedNoteResponseDto',
);
const scopedNoteUpdateSchema = withOpenApi(
  z.object({ body: z.string().optional(), authorId: z.string().optional() }),
  'FirestoreScopedNoteUpdateDto',
);

describe('Firestore relation into an entity with a row scope (e2e)', () => {
  let app: INestApplication;
  const send = (user: string, method: 'get' | 'post' | 'patch', path: string) =>
    request(app.getHttpServer())[method](path).auth(user, { type: 'bearer' });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(BearerAuthAdapter),
          providers: [BearerAuthAdapter],
          repository: defineFirestoreRepository({
            backend: new InMemoryFirestoreBackend(),
          }),
          resources: [
            defineResource<ScopedAuthorEntity>({
              entity: ScopedAuthorEntity,
              path: 'scoped-authors',
              hooks: [
                OwnerStampHook.for(ScopedAuthorEntity),
                OwnerScopeHook.for(ScopedAuthorEntity),
              ],
              operations: {
                create: {
                  input: authorCreateSchema,
                  output: authorResponseSchema,
                },
              },
            }),
            defineResource<ScopedNoteEntity>({
              entity: ScopedNoteEntity,
              path: 'scoped-notes',
              relations: (rel) => [
                rel(ScopedAuthorEntity, 'author', { federated: true }),
              ],
              operations: {
                read: { output: scopedNoteResponseSchema },
                create: {
                  input: noteCreateSchema,
                  output: scopedNoteResponseSchema,
                  transactional: true,
                },
                update: {
                  input: scopedNoteUpdateSchema,
                  output: scopedNoteResponseSchema,
                  transactional: true,
                },
              },
            }),
          ],
        }),
      ],
      providers: [
        { provide: APP_GUARD, useClass: AuthServerGuard },
        { provide: APP_FILTER, useClass: RocketsCoreExceptionsFilter },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterAll(async () => app?.close());

  it('reads and accepts only references the caller can read', async () => {
    const author = await send('u1', 'post', '/scoped-authors')
      .send({ name: 'Ada' })
      .expect(201);
    const body = { body: 'draft', authorId: author.body.id };
    const note = await send('u1', 'post', '/scoped-notes')
      .send(body)
      .expect(201);
    const path = `/scoped-notes/${note.body.id}`;

    expect((await send('u1', 'get', path).expect(200)).body.author).toEqual({
      id: author.body.id,
    });
    expect((await send('u2', 'get', path).expect(200)).body.author).toBeNull();

    await send('u2', 'post', '/scoped-notes').send(body).expect(400);
    await send('u2', 'patch', path)
      .send({ authorId: author.body.id })
      .expect(400);
    await send('u1', 'patch', path)
      .send({ authorId: author.body.id })
      .expect(200);
  });
});
