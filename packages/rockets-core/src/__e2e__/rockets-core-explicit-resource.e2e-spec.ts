/**
 * Write and response contract of the explicit `defineResource` form, booted
 * from this package's source. HTTP rows use mapped TypeORM classes: the dist
 * `@concepta/rockets-repository-typeorm/zod` compiler reads the dist copy of
 * the field-meta registry, not this package's `src/zod` one. Zod rows are
 * covered here at registration time and over HTTP in the facade suite
 * (`rockets-server/src/__e2e__/unified-resource.e2e-spec.ts`).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  Global,
  Injectable,
  Module,
  type INestApplication,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TypeOrmRepositoryModule } from '@concepta/rockets-repository-typeorm';
import { getDynamicRepositoryToken } from '@concepta/nestjs-repository';
import request from 'supertest';
import { Column, DataSource, Entity, PrimaryGeneratedColumn } from 'typeorm';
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
  defineResource,
  type RecordResource,
} from '../infrastructure/resource/define-resource';
import { buildAppRegistrationPlan } from '../infrastructure/resource/planner/build-app-registration-plan';
import { SwaggerUiService } from '../common/swagger-ui/swagger-ui.service';
import { RocketsCoreModule } from '../rockets-core.module';
import { USER_METADATA_MODULE_ENTITY_KEY } from '../rockets-core.constants';
import { defineEntity } from '../zod/base-entity';
import { f } from '../zod/fields';

@Injectable()
class Identity implements AuthAdapterInterface {
  async authenticate(req: AuthRequest): Promise<AuthAttemptResult> {
    const id = extractBearerToken(req);
    return id ? { matched: true, user: { id, sub: id } } : { matched: false };
  }
}

const metaToken = getDynamicRepositoryToken(USER_METADATA_MODULE_ENTITY_KEY);

@Global()
@Module({
  providers: [{ provide: metaToken, useValue: {} }],
  exports: [metaToken],
})
class MetaModule {}

@Entity('explicit_notes')
class NoteEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) ownerId!: string;
  @Column({ type: 'varchar' }) title!: string;
}

@Entity('explicit_cards')
class CardEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) title!: string;
}

// No decorators: TypeScript-only fields leave nothing to check at runtime.
class PlainRow {
  id!: string;
  title!: string;
}

// Partial metadata: `note` has no decorator yet may be mapped elsewhere, such
// as by an EntitySchema. Decorated siblings must not make it look unmapped.
class AnnotatedNote extends NoteEntity {
  note!: string;
}

const title = z.string().trim().min(1);
const draft = z.strictObject({ title });
const Note = defineEntity(draft.shape);

const notes = defineResource({
  name: 'Note',
  entity: NoteEntity,
  owner: 'ownerId',
  output: Note.strict(),
  operations: {
    list: true,
    read: true,
    create: { input: draft },
    update: { input: draft },
    delete: true,
    shout: {
      method: 'POST',
      input: draft,
      output: draft,
      handler: ({ input }) => ({ title: input.title.toUpperCase() }),
    },
  },
});

// An intentional projection derives a field the row does not store.
const cards = defineResource({
  name: 'Card',
  entity: CardEntity,
  owner: false,
  output: z.preprocess(
    (row) =>
      typeof row === 'object' && row !== null
        ? { ...row, label: `#${String(Reflect.get(row, 'title'))}` }
        : row,
    Note.extend({ label: z.string() }).strict(),
  ),
  operations: { create: { input: draft }, read: true },
});

const echo = defineResource({
  path: 'echo',
  operations: {
    ping: {
      method: 'GET',
      public: true,
      output: z.object({ ok: z.boolean() }),
      handler: () => ({ ok: true }),
    },
  },
});

describe('explicit defineResource write and response contract (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: 'sqlite',
          database: ':memory:',
          entities: [NoteEntity, CardEntity],
          synchronize: true,
          dropSchema: true,
        }),
        MetaModule,
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(Identity),
          providers: [Identity],
          repository: TypeOrmRepositoryModule,
          resources: [notes, cards, echo],
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    db = app.get(DataSource);
  });
  beforeEach(async () => {
    await db.getRepository(NoteEntity).clear();
  });
  afterAll(async () => app?.close());

  const as = (user: string) => ({
    post: (path: string, body: object) =>
      request(app.getHttpServer())
        .post(path)
        .auth(user, { type: 'bearer' })
        .send(body),
    patch: (path: string, body: object) =>
      request(app.getHttpServer())
        .patch(path)
        .auth(user, { type: 'bearer' })
        .send(body),
    get: (path: string) =>
      request(app.getHttpServer()).get(path).auth(user, { type: 'bearer' }),
  });
  const storedNotes = () => db.getRepository(NoteEntity).find();

  it('projects a strict output on create, read, list and edit while storing the owner', async () => {
    const created = await as('user-a')
      .post('/notes', { title: ' First ' })
      .expect(201);
    const id = z.uuid().parse(created.body.id);
    expect(created.body).toEqual({ id, title: 'First' });
    expect(await storedNotes()).toEqual([
      { id, ownerId: 'user-a', title: 'First' },
    ]);

    await as('user-a').get(`/notes/${id}`).expect(200, created.body);
    const list = await as('user-a').get('/notes').expect(200);
    expect(list.body.data).toEqual([created.body]);
    expect(list.body.total).toBe(1);
    expect((await as('user-b').get('/notes').expect(200)).body.data).toEqual(
      [],
    );
    await as('user-b').get(`/notes/${id}`).expect(404);

    await as('user-a').patch(`/notes/${id}`, { title: 'Second' }).expect(200, {
      id,
      title: 'Second',
    });
    await as('user-a').get(`/notes/${id}`).expect(200, { id, title: 'Second' });
    expect(await storedNotes()).toEqual([
      { id, ownerId: 'user-a', title: 'Second' },
    ]);
    await as('user-a').post('/notes/shout', { title: 'hey' }).expect(200, {
      title: 'HEY',
    });
  });

  it('rejects undeclared or invalid writes and keeps the stored values', async () => {
    await as('user-a').post('/notes', { title: 'Original' }).expect(201);
    const before = await storedNotes();
    expect(before).toHaveLength(1);
    const [{ id }] = before;
    for (const body of [
      { title: 'x', note: 'n' },
      { title: 'x', ownerId: 'user-b' },
      {},
    ]) {
      await as('user-a').post('/notes', body).expect(400);
    }
    for (const body of [
      { title: 'x', note: 'n' },
      { title: '' },
      { title: 'x', id },
    ]) {
      await as('user-a').patch(`/notes/${id}`, body).expect(400);
    }
    await as('user-b').patch(`/notes/${id}`, { title: 'Stolen' }).expect(404);
    expect(await storedNotes()).toEqual(before);
  });

  it('keeps an intentional preprocess projection that derives fields', async () => {
    const created = await as('user-a')
      .post('/cards', { title: 'Plan' })
      .expect(201);
    const id = z.uuid().parse(created.body.id);
    expect(created.body).toEqual({ id, title: 'Plan', label: '#Plan' });
    await as('user-b').get(`/cards/${id}`).expect(200, created.body);
    expect(await db.getRepository(CardEntity).find()).toEqual([
      { id, title: 'Plan' },
    ]);
    await request(app.getHttpServer())
      .get('/echo/ping')
      .expect(200, { ok: true });
  });

  it('documents the strict projection under the named components', () => {
    const doc = app.get(SwaggerUiService).createDocument(app);
    const schemas = doc.components?.schemas ?? {};
    expect(schemas.NoteResponseDto).toMatchObject({
      properties: { id: { type: 'string' }, title: { type: 'string' } },
      additionalProperties: false,
    });
    expect(schemas.NoteResponseDto).not.toHaveProperty('properties.ownerId');
    expect(schemas.NoteResponseDtoPaginatedDto).toBeDefined();
    expect(schemas.NoteCreateInputDto).toMatchObject({
      additionalProperties: false,
    });
    expect(schemas.CardResponseDto).toHaveProperty('properties.label');
  });

  describe('checks Zod rows before any route or write exists', () => {
    // Isolate the source registry from the installed compiler.
    class TaskEntity {}
    class Store extends TypeOrmRepositoryModule {
      static readonly entityCompiler = { compileEntity: () => TaskEntity };
    }
    const plan = (resource: RecordResource) =>
      buildAppRegistrationPlan({ resources: [resource], repository: Store });
    const Task = defineEntity(draft.shape);
    const row = {
      name: 'Task',
      entity: Task.extend({ ownerId: z.string() }),
      owner: 'ownerId',
    } as const;

    it('rejects a required output field the row does not store', () => {
      expect(() =>
        plan(
          defineResource({
            ...row,
            output: Task.extend({ titel: z.string() }),
            operations: { read: true },
          }),
        ),
      ).toThrow(
        'Task output requires "titel", which the entity does not store.',
      );
      // Zod rejects a missing key unless it is marked optional, even here.
      for (const extra of [z.unknown(), z.any()]) {
        expect(z.object({ extra }).safeParse({}).success).toBe(false);
        expect(() =>
          plan(
            defineResource({
              ...row,
              output: Task.extend({ extra }),
              operations: { read: true },
            }),
          ),
        ).toThrow('Task output requires "extra"');
      }
      // A computed schema field is response-only, never a stored column.
      const computed = Task.extend({
        ownerId: z.string(),
        slug: f.compute(z.string(), () => 'x'),
      });
      expect(() =>
        plan(
          defineResource({
            ...row,
            entity: computed,
            output: Task.extend({ slug: z.string() }),
            operations: { read: true },
          }),
        ),
      ).toThrow('Task output requires "slug"');
    });

    it('rejects a generated input field the row does not store', () => {
      const input = draft.extend({ note: z.string() });
      expect(() =>
        plan(
          defineResource({
            ...row,
            output: Task,
            operations: { create: { input } },
          }),
        ),
      ).toThrow('Task.create input "note" is not stored by the entity.');
      expect(() =>
        plan(
          defineResource({
            ...row,
            output: Task,
            operations: { read: true, update: { input } },
          }),
        ),
      ).toThrow('Task.update input "note" is not stored by the entity.');
    });

    it('reads field presence structurally without running schema code', () => {
      const calls: string[] = [];
      const record =
        <T>(label: string, value: T) =>
        () => {
          calls.push(label);
          return value;
        };
      const entity = Task.extend({
        ownerId: z.string(),
        rank: z.string().default(record('entity default', 'a')),
      });
      const resource = defineResource({
        ...row,
        entity,
        output: Task.extend({
          title: title.refine(record('refine', true)),
          badge: z.string().default(record('output default', 'b')),
          later: z
            .string()
            .optional()
            .transform(async () => record('async transform', 'c')()),
        }).strict(),
        operations: { create: { input: draft }, read: true },
      });
      expect(plan(resource).entityRegistrations[0].entities).toHaveLength(1);
      expect(() =>
        plan(
          defineResource({
            ...row,
            entity,
            output: Task.extend({
              titel: z.string().refine(record('required refine', true)),
            }),
            operations: { read: true },
          }),
        ),
      ).toThrow('Task output requires "titel"');
      expect(calls).toEqual([]);
    });

    it('accepts optional extras, relation properties, preprocess outputs and mapped classes', () => {
      const parent = defineEntity({ title });
      const child = Task.extend({
        ownerId: z.string(),
        parentId: f.fk(() => parent),
      });
      const note = draft.extend({ note: z.string() });
      const accepted = [
        defineResource({
          ...row,
          output: Task.extend({ note: z.string().optional() }).strict(),
          operations: { read: true },
        }),
        defineResource({
          ...row,
          entity: child,
          output: Task.extend({ parent: Note }),
          operations: { read: true },
        }),
        defineResource({
          ...row,
          output: z.preprocess(
            (value) => value,
            Task.extend({ titel: z.string() }),
          ),
          operations: { read: true },
        }),
        defineResource({
          name: 'AnnotatedNote',
          entity: AnnotatedNote,
          owner: 'ownerId',
          output: Note.extend({ note: z.string() }).strict(),
          operations: { create: { input: note }, update: { input: note } },
        }),
        defineResource({
          name: 'Plain',
          entity: PlainRow,
          owner: false,
          output: Note.extend({ titel: z.string() }),
          operations: { create: { input: note } },
        }),
      ];
      for (const resource of accepted.slice(0, 3)) {
        expect(plan(resource).entityRegistrations[0].entities).toHaveLength(1);
      }
      expect(
        buildAppRegistrationPlan({
          resources: accepted.slice(3),
          repository: TypeOrmRepositoryModule,
        }).entityRegistrations[0].entities.map(({ entity }) => entity),
      ).toEqual([AnnotatedNote, PlainRow]);
    });
  });
});
