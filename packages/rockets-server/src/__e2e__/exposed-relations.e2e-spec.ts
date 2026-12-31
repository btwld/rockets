/**
 * Zod rows through the built compiler, like every zod suite here: the
 * compiler reads field meta from the built core, so the schemas must too.
 *
 * Relations are not eager: `expose: true` joins the relation on list and
 * read, the create reload and the update reload apply the same joins, and a
 * versioned update, whose repository re-reads the row without relations,
 * still answers with them. A create without the reload leaves them out.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Global,
  type INestApplication,
  Injectable,
  type PlainLiteralObject,
  Module,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';
import { typeOrmZodEntityCompiler } from '@concepta/rockets-repository-typeorm/zod';
import request from 'supertest';
import { z } from 'zod';
import {
  AuthServerGuard,
  defineAuthAdapter,
  EntityHook,
  extractBearerToken,
  getDynamicRepositoryToken,
  PassthroughEntityHookBase,
  RocketsCoreModule,
  USER_METADATA_MODULE_ENTITY_KEY,
  type AuthAdapterInterface,
  type AuthAttemptResult,
  type AuthRequest,
} from '@concepta/rockets-core';
import { bindZodResources, f } from '@concepta/rockets-core/zod';

const { zodResource, zodSubResource } = bindZodResources(
  typeOrmZodEntityCompiler,
);

@Injectable()
class Identity implements AuthAdapterInterface {
  async authenticate(req: AuthRequest): Promise<AuthAttemptResult> {
    const id = extractBearerToken(req);
    return id ? { matched: true, user: { id, sub: id } } : { matched: false };
  }
}

/**
 * Marks the update response. The generated reload must run before it,
 * or the re-read row would replace what this hook set.
 */
@EntityHook()
@Injectable()
class MarksUpdatedTitle extends PassthroughEntityHookBase<PlainLiteralObject> {
  override async afterUpdate(row: PlainLiteralObject) {
    row.title = `${String(row.title)} (updated)`;
    return row;
  }
}

const metaToken = getDynamicRepositoryToken(USER_METADATA_MODULE_ENTITY_KEY);

@Global()
@Module({
  providers: [{ provide: metaToken, useValue: {} }],
  exports: [metaToken],
})
class MetaModule {}

const authorSchema = z.object({ id: f.pk(), name: f.string() });

const chapterSchema = z.object({
  id: f.pk(),
  title: f.string(),
  bookId: f.fk((): unknown => bookSchema, {
    dto: { create: false },
    include: 'never',
  }),
  authorId: f.fk(() => authorSchema, { expose: true }),
});

const bookSchema = z.object({
  id: f.pk(),
  title: f.string(),
  version: f.version(),
  authorId: f.fk(() => authorSchema, { expose: true }),
  chapters: f.hasMany(chapterSchema, { mappedBy: 'bookId', expose: true }),
});

const authors = zodResource({
  name: 'ExposedAuthor',
  schema: authorSchema,
  table: 'exposed_authors',
  path: 'authors',
  operations: ['create'],
});

const books = (transactional: boolean) =>
  zodResource({
    name: 'ExposedBook',
    schema: bookSchema,
    table: 'exposed_books',
    path: 'books',
    hooks: [MarksUpdatedTitle],
    operations: {
      list: true,
      read: true,
      create: { transactional },
      update: { transactional },
    },
    subResources: {
      chapters: zodSubResource({
        name: 'ExposedChapter',
        schema: chapterSchema,
        table: 'exposed_chapters',
        parentKey: 'bookId',
        owner: false,
        reloadAfterCreate: true,
        operations: {
          list: true,
          create: { transactional },
        },
      }),
    },
  });

const boot = async (
  resources: Parameters<typeof RocketsCoreModule.forRoot>[0]['resources'],
) => {
  const moduleRef = await Test.createTestingModule({
    imports: [
      MetaModule,
      RocketsCoreModule.forRoot({
        auth: defineAuthAdapter(Identity),
        providers: [Identity],
        repository: defineTypeOrmRepository({
          type: 'better-sqlite3',
          database: ':memory:',
          synchronize: true,
        }),
        resources,
      }),
    ],
    providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
  }).compile();
  const app = moduleRef.createNestApplication();
  try {
    await app.init();
  } catch (error) {
    await app.close();
    throw error;
  }
  return app;
};

describe.each([false, true])(
  'exposed relations with transactional: %s (e2e)',
  (transactional) => {
    let app: INestApplication;
    let authorId: string;
    let bookId: string;
    let chapterId: string;
    const author = { name: 'Ursula' };

    beforeAll(async () => {
      app = await boot([authors, books(transactional)]);
      const created = await send('post', '/authors').send(author).expect(201);
      authorId = created.body.id;
    });
    afterAll(async () => app?.close());

    const send = (method: 'get' | 'post' | 'patch', path: string) =>
      request(app.getHttpServer())
        [method](path)
        .auth('reader', { type: 'bearer' });

    it('creates a sub-resource row with its exposed relation', async () => {
      const book = await send('post', '/books')
        .send({ title: 'Earthsea', authorId })
        .expect(201);
      bookId = book.body.id;
      // No create reload on the top-level resource, so no relations.
      expect(book.body).toEqual({
        id: bookId,
        title: 'Earthsea',
        version: 1,
        authorId,
      });
      const chapter = await send('post', `/books/${bookId}/chapters`)
        .send({ title: 'Warriors in the Mist', authorId })
        .expect(201);
      chapterId = chapter.body.id;
      expect(chapter.body).toEqual({
        id: chapterId,
        title: 'Warriors in the Mist',
        bookId,
        authorId,
        author: { id: authorId, ...author },
      });
    });

    it('lists and reads the exposed manyToOne and hasMany relations', async () => {
      const expected = {
        id: bookId,
        title: 'Earthsea',
        version: 1,
        authorId,
        author: { id: authorId, ...author },
        chapters: [
          { id: chapterId, title: 'Warriors in the Mist', bookId, authorId },
        ],
      };
      await send('get', `/books/${bookId}`).expect(200, expected);
      const list = await send('get', '/books').expect(200);
      expect(list.body.data).toEqual([expected]);
      const chapters = await send('get', `/books/${bookId}/chapters`).expect(
        200,
      );
      expect(chapters.body.data).toEqual([
        expect.objectContaining({ author: { id: authorId, ...author } }),
      ]);
    });

    it('answers a versioned update with the exposed relations and its hooks', async () => {
      const updated = await send('patch', `/books/${bookId}`)
        .send({ title: 'A Wizard of Earthsea' })
        .expect(200);
      expect(updated.body).toEqual({
        id: bookId,
        title: 'A Wizard of Earthsea (updated)',
        version: 2,
        authorId,
        author: { id: authorId, ...author },
        chapters: [
          { id: chapterId, title: 'Warriors in the Mist', bookId, authorId },
        ],
      });
    });
  },
);

/**
 * The update reload in three supported setups: a resource key that differs
 * from the one derived from its class, an after-update hook declared on the
 * operation instead of the resource, and `autoRegisterHandlers: false`.
 */
describe('update reload setups (e2e)', () => {
  const shelfSchema = (name: string) =>
    z
      .object({
        id: f.pk(),
        title: f.string(),
        authorId: f.fk(() => authorSchema, { expose: true }),
      })
      .describe(name);

  const run = async (
    resource: ReturnType<typeof zodResource>,
    path: string,
    title: string,
  ) => {
    const app = await boot([authors, resource]);
    try {
      const send = (method: 'post' | 'patch', url: string) =>
        request(app.getHttpServer())
          [method](url)
          .auth('reader', { type: 'bearer' });
      const author = await send('post', '/authors')
        .send({ name: 'Octavia' })
        .expect(201);
      const authorId = author.body.id;
      const created = await send('post', `/${path}`)
        .send({ title: 'Kindred', authorId })
        .expect(201);
      const updated = await send('patch', `/${path}/${created.body.id}`)
        .send({ title: 'Dawn' })
        .expect(200);
      expect(updated.body).toEqual({
        id: created.body.id,
        title,
        authorId,
        author: { id: authorId, name: 'Octavia' },
      });
    } finally {
      await app.close();
    }
  };

  it('reloads under a resource key that differs from the derived one', async () => {
    await run(
      zodResource({
        name: 'KeyedShelf',
        key: 'shelvesByKey',
        schema: shelfSchema('KeyedShelf'),
        table: 'keyed_shelves',
        path: 'keyed-shelves',
        operations: ['create', 'read', 'update'],
      }),
      'keyed-shelves',
      'Dawn',
    );
  });

  it('reloads before an after-update hook declared on the operation', async () => {
    await run(
      zodResource({
        name: 'HookedShelf',
        schema: shelfSchema('HookedShelf'),
        table: 'hooked_shelves',
        path: 'hooked-shelves',
        operations: {
          create: true,
          read: true,
          update: { hooks: [MarksUpdatedTitle] },
        },
        providers: [MarksUpdatedTitle],
      }),
      'hooked-shelves',
      'Dawn (updated)',
    );
  });

  it('registers the reload with autoRegisterHandlers: false', async () => {
    await run(
      zodResource({
        name: 'ManualShelf',
        schema: shelfSchema('ManualShelf'),
        table: 'manual_shelves',
        path: 'manual-shelves',
        operations: ['create', 'read', 'update'],
        autoRegisterHandlers: false,
      }),
      'manual-shelves',
      'Dawn',
    );
  });
});

describe('exposed relation setup (e2e)', () => {
  it('fails the boot when the exposed target is not registered', async () => {
    await expect(boot([books(false)])).rejects.toThrow(
      'relation "author" targets entity `ExposedAuthorEntity` which is not registered',
    );
  });

  it('rejects an exposed relation that is never joined', () => {
    expect(() =>
      zodResource({
        name: 'NeverJoined',
        schema: z.object({
          id: f.pk(),
          authorId: f.fk(() => authorSchema, {
            expose: true,
            include: 'never',
          }),
        }),
        table: 'never_joined',
      }),
    ).toThrow(`sets expose: true with include: 'never'.`);
  });
});
