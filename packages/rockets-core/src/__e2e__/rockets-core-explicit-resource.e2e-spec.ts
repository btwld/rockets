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
  ConflictException,
  Global,
  Inject,
  Injectable,
  Module,
  UnauthorizedException,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { APP_GUARD, REQUEST } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TypeOrmRepositoryModule } from '@concepta/rockets-repository-typeorm';
import {
  Where,
  getDynamicRepositoryToken,
  type RepositoryInterface,
} from '@concepta/nestjs-repository';
import type { AccessControlServiceInterface } from '@concepta/nestjs-access-control';
import { AccessControl } from 'accesscontrol';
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
  EntityHook,
  PassthroughEntityHookBase,
} from '../infrastructure/hooks/entity-hook';
import { InjectDynamicRepository } from '../common';
import type { OperationContext } from '../domain/interfaces/operation-resource.interface';
import type { AuthorizedUser } from '../domain/interfaces/auth-user.interface';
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

type Draft = z.output<typeof draft>;
type ById = { id: string };

// Every call a handler receives, so a test can prove one never ran.
const handled: string[] = [];
// Every `beforeFindOne` the opt-in hook observed.
const audited: string[] = [];

@Injectable()
class Stamp {
  readonly value = 'graded';
}

// Nothing provides this token: auto-registering the bare hook class next
// to the author's factory would fail the boot.
const AUDIT_LABEL = Symbol('AUDIT_LABEL');

@EntityHook({ entity: NoteEntity })
@Injectable()
class AuditNoteHook extends PassthroughEntityHookBase<NoteEntity> {
  constructor(@Inject(AUDIT_LABEL) private readonly label: string) {
    super();
  }

  override beforeFindOne(
    options: Parameters<
      PassthroughEntityHookBase<NoteEntity>['beforeFindOne']
    >[0],
  ) {
    audited.push(this.label + ':beforeFindOne');
    return options;
  }
}

@Injectable()
class NoteReader {
  constructor(
    @InjectDynamicRepository('note')
    readonly notes: RepositoryInterface<NoteEntity>,
  ) {}
}

// Class handler: Nest DI, the request and the owner-scoped repository.
@Injectable()
class GradeNote {
  constructor(
    private readonly stamp: Stamp,
    private readonly reader: NoteReader,
    @Inject(REQUEST) private readonly req: { headers: Record<string, string> },
  ) {}

  async handle({ params, input, context }: OperationContext<Draft, ById>) {
    handled.push('grade:' + params.id);
    const row = await this.reader.notes.findOne({
      where: Where.eq<NoteEntity>('id', params.id),
      ctx: context,
    });
    const trace = this.req.headers['x-trace'] ?? '-';
    return {
      title: [this.stamp.value, row?.title, input.title, trace].join(' '),
    };
  }
}

// Reads by id through `ctx.context`, bypassing the guard on purpose.
@Injectable()
class PeekNote {
  constructor(private readonly reader: NoteReader) {}

  async handle({ input, context }: OperationContext<{ id: string }>) {
    const row = await this.reader.notes.findOne({
      where: Where.eq<NoteEntity>('id', input.id),
      ctx: context,
    });
    return { title: row?.title ?? 'none' };
  }
}

@Injectable()
class ListMine {
  constructor(private readonly reader: NoteReader) {}

  async handle({ context }: OperationContext) {
    const rows = await this.reader.notes.find({ ctx: context });
    return { titles: rows.map((row) => row.title).sort() };
  }
}

@Injectable()
class CreateNote {
  constructor(private readonly reader: NoteReader) {}

  async handle({ input, context }: OperationContext<Draft>) {
    const row = await this.reader.notes.create(
      { title: input.title, ownerId: 'spoofed' },
      { ctx: context },
    );
    if (input.title === 'rollback') {
      throw new ConflictException('rolled back');
    }
    return { id: row.id, title: row.title };
  }
}

const created = z.object({ id: z.string(), title: z.string() });

const notes = defineResource({
  name: 'Note',
  entity: NoteEntity,
  owner: 'ownerId',
  output: Note.strict(),
  providers: [
    Stamp,
    NoteReader,
    // A configured hook: the record must use this provider, not add its own.
    {
      provide: AuditNoteHook,
      useFactory: () => new AuditNoteHook('configured'),
    },
  ],
  operations: {
    list: true,
    read: true,
    create: { input: draft },
    update: { input: draft },
    delete: true,
  },
  actions: (op) => ({
    shout: op.write({
      input: draft,
      output: draft,
      handler: ({ input }) => ({ title: input.title.toUpperCase() }),
    }),
    grade: op.write({
      path: ':id/grade',
      input: draft,
      output: draft,
      handler: GradeNote,
    }),
    peek: op.write({
      acl: false,
      input: z.object({ id: z.string() }),
      output: draft,
      handler: PeekNote,
    }),
    audit: op.write({
      acl: false,
      input: z.object({ id: z.string() }),
      output: draft,
      hooks: [AuditNoteHook],
      handler: PeekNote,
    }),
    mine: op.read({
      path: 'mine/titles',
      output: z.object({ titles: z.array(z.string()) }),
      handler: ListMine,
    }),
    quick: op.write({
      status: 201,
      input: draft,
      output: created,
      handler: CreateNote,
    }),
    atomic: op.write({
      transactional: true,
      input: draft,
      output: created,
      handler: CreateNote,
    }),
  }),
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
  actions: (op) => ({
    // Shared rows: the item lookup still runs, with no owner filter.
    flip: op.write({
      path: ':id/flip',
      output: z.object({ id: z.string() }),
      handler: ({ params }) => {
        handled.push('flip:' + params.id);
        return { id: params.id };
      },
    }),
  }),
});

const echo = defineResource({
  path: 'echo',
  actions: (op) => ({
    ping: op.read({
      public: true,
      output: z.object({ ok: z.boolean() }),
      handler: () => ({ ok: true }),
    }),
  }),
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
    await db.getRepository(CardEntity).clear();
    handled.length = 0;
    audited.length = 0;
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
  const randomMissingId = '00000000-0000-4000-8000-000000000000';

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

  describe('record actions', () => {
    const create = async (user: string, title: string) =>
      z
        .uuid()
        .parse((await as(user).post('/notes', { title }).expect(201)).body.id);

    it('looks up the addressed row with the owner policy before an item action', async () => {
      const id = await create('user-a', 'Essay');
      await as('user-b')
        .post(`/notes/${id}/grade`, { title: 'A+' })
        .expect(404);
      await request(app.getHttpServer())
        .post(`/notes/${id}/grade`)
        .send({ title: 'A+' })
        .expect(401);
      await as('user-a')
        .post(`/notes/${randomMissingId}/grade`, { title: 'A+' })
        .expect(404);
      expect(handled).toEqual([]);

      await as('user-a')
        .post(`/notes/${id}/grade`, { title: 'A+' })
        .set('x-trace', 't1')
        .expect(200, { title: 'graded Essay A+ t1' });
      expect(handled).toEqual([`grade:${id}`]);
    });

    it('keeps the existence check on a shared record', async () => {
      const card = await as('user-a').post('/cards', { title: 'Shared' });
      const id = z.uuid().parse(card.body.id);
      await as('user-b').post(`/cards/${randomMissingId}/flip`, {}).expect(404);
      await as('user-b').post(`/cards/${id}/flip`, {}).expect(200, { id });
      expect(handled).toEqual([`flip:${id}`]);
    });

    it('scopes and stamps repository calls made with ctx.context', async () => {
      const mine = await create('user-a', 'Mine');
      await create('user-b', 'Theirs');
      await as('user-a')
        .get('/notes/mine/titles')
        .expect(200, { titles: ['Mine'] });
      // A collection action has no guard; the owner hook still scopes it.
      await as('user-b')
        .post('/notes/peek', { id: mine })
        .expect(200, { title: 'none' });
      await as('user-a')
        .post('/notes/peek', { id: mine })
        .expect(200, { title: 'Mine' });

      const quick = await as('user-a')
        .post('/notes/quick', { title: 'Quick' })
        .expect(201);
      const row = await db
        .getRepository(NoteEntity)
        .findOneByOrFail({ id: z.uuid().parse(quick.body.id) });
      expect(row).toEqual({
        id: quick.body.id,
        ownerId: 'user-a',
        title: 'Quick',
      });
    });

    it('runs an opt-in, author-configured hook only on the action that lists it', async () => {
      const id = await create('user-a', 'Watched');
      await as('user-a').post('/notes/peek', { id }).expect(200);
      await as('user-a').get(`/notes/${id}`).expect(200);
      expect(audited).toEqual([]);
      await as('user-a')
        .post('/notes/audit', { id })
        .expect(200, { title: 'Watched' });
      expect(audited).toEqual(['configured:beforeFindOne']);
    });

    it('rolls back a transactional action that writes through ctx.context', async () => {
      await as('user-a')
        .post('/notes/atomic', { title: 'rollback' })
        .expect(409);
      // Without the transaction the same write stays committed.
      await as('user-a')
        .post('/notes/quick', { title: 'rollback' })
        .expect(409);
      expect((await storedNotes()).map(({ title }) => title)).toEqual([
        'rollback',
      ]);
      await as('user-a').post('/notes/atomic', { title: 'kept' }).expect(200);
      expect(await storedNotes()).toHaveLength(2);
    });

    it('documents bearer auth, the path parameter and named components', () => {
      const doc = app.get(SwaggerUiService).createDocument(app);
      const grade = doc.paths['/notes/{id}/grade']?.post;
      expect(grade?.security).toEqual([{ bearer: [] }]);
      // Documented exactly like the generated item routes.
      const itemParam = doc.paths['/notes/{id}'].get?.parameters?.find(
        (param) => 'name' in param && param.name === 'id',
      );
      expect(itemParam).toBeDefined();
      expect(grade?.parameters).toEqual([itemParam]);
      const ref = (value: unknown) =>
        String(Reflect.get(Object(value), '$ref'))
          .split('/')
          .pop() ?? '';
      const body = ref(
        grade?.requestBody &&
          'content' in grade.requestBody &&
          grade.requestBody.content['application/json'].schema,
      );
      const response = grade?.responses[200];
      const out = ref(
        response &&
          'content' in response &&
          response.content?.['application/json'].schema,
      );
      expect(doc.components?.schemas?.[body]).toBeDefined();
      expect(doc.components?.schemas?.[out]).toBeDefined();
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

describe('record actions under access control (e2e)', () => {
  // `<role>:<id>` bearer tokens.
  @Injectable()
  class RoleIdentity implements AuthAdapterInterface {
    async authenticate(req: AuthRequest): Promise<AuthAttemptResult> {
      const [role, id] = (extractBearerToken(req) ?? '').split(':');
      if (!role || !id) return { matched: false };
      return {
        matched: true,
        user: { id, sub: id, userRoles: [{ role: { name: role } }] },
      };
    }
  }

  class Roles implements AccessControlServiceInterface {
    async getUser(context: ExecutionContext): Promise<unknown> {
      return context.switchToHttp().getRequest().user;
    }
    async getUserRoles(context: ExecutionContext): Promise<string[]> {
      const user: Pick<AuthorizedUser, 'userRoles'> | undefined = context
        .switchToHttp()
        .getRequest().user;
      if (!user) throw new UnauthorizedException();
      return user.userRoles?.map(({ role }) => role.name) ?? [];
    }
  }

  const rules = new AccessControl();
  rules.grant('editor').resource('note').createAny().readAny().updateAny();
  rules.grant('viewer').resource('note').createAny().readAny();

  const guarded = defineResource({
    name: 'Note',
    entity: NoteEntity,
    owner: 'ownerId',
    output: Note.strict(),
    acl: { resource: 'note' },
    operations: { create: { input: draft }, read: true },
    actions: (op) => ({
      rename: op.write({
        path: ':id/rename',
        acl: 'update',
        input: draft,
        output: draft,
        handler: ({ input }) => ({ title: input.title }),
      }),
    }),
  });

  let app: INestApplication;
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: 'sqlite',
          database: ':memory:',
          entities: [NoteEntity],
          synchronize: true,
          dropSchema: true,
        }),
        MetaModule,
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(RoleIdentity),
          providers: [RoleIdentity],
          repository: TypeOrmRepositoryModule,
          resources: [guarded],
          accessControl: {
            service: new Roles(),
            settings: { rules },
            appFilter: false,
            enforceGrants: true,
          },
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterAll(async () => app?.close());

  it('applies the record acl to its actions', async () => {
    const api = request(app.getHttpServer());
    const note = await api
      .post('/notes')
      .auth('viewer:alice', { type: 'bearer' })
      .send({ title: 'Draft' })
      .expect(201);
    const path = `/notes/${z.uuid().parse(note.body.id)}/rename`;
    await api
      .post(path)
      .auth('viewer:alice', { type: 'bearer' })
      .send({ title: 'Final' })
      .expect(403);
    // Granted, yet still owner-scoped.
    await api
      .post(path)
      .auth('editor:bob', { type: 'bearer' })
      .send({ title: 'Final' })
      .expect(404);
    await api
      .post(path)
      .auth('editor:alice', { type: 'bearer' })
      .send({ title: 'Final' })
      .expect(200, { title: 'Final' });
  });
});

describe('one mapped class under two record names (e2e)', () => {
  // Lists rows through `ctx.context`, so only the owner hook bound to this
  // record's key can scope it.
  const record = (name: string, key: string) => {
    @Injectable()
    class ListMine {
      constructor(
        @InjectDynamicRepository(key)
        private readonly rows: RepositoryInterface<NoteEntity>,
      ) {}

      async handle({ context }: OperationContext) {
        const rows = await this.rows.find({ ctx: context });
        return { titles: rows.map((row) => row.title) };
      }
    }
    return defineResource({
      name,
      entity: NoteEntity,
      owner: 'ownerId',
      output: Note.strict(),
      operations: { create: { input: draft }, read: true },
      actions: (op) => ({
        mine: op.read({
          path: 'mine/titles',
          output: z.object({ titles: z.array(z.string()) }),
          handler: ListMine,
        }),
        rename: op.write({
          path: ':id/rename',
          input: draft,
          output: draft,
          handler: ({ input }) => input,
        }),
      }),
    });
  };

  const boot = async (resource: RecordResource) => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: 'sqlite',
          database: ':memory:',
          entities: [NoteEntity],
          synchronize: true,
          dropSchema: true,
        }),
        MetaModule,
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(Identity),
          providers: [Identity],
          repository: TypeOrmRepositoryModule,
          resources: [resource],
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    return app;
  };

  // Both stay open, so the class is active under two keys at once.
  const apps = new Map<string, INestApplication>();
  beforeAll(async () => {
    apps.set('note', await boot(record('Note', 'note')));
    apps.set('memo', await boot(record('Memo', 'memo')));
  });
  afterAll(async () => {
    await Promise.all([...apps.values()].map((app) => app.close()));
  });

  it.each([
    ['note', '/notes'],
    ['memo', '/memos'],
  ])(
    'scopes %s rows to their owner on generated and action routes',
    async (key, path) => {
      const app = apps.get(key);
      if (!app) throw new Error(`${key} did not boot`);
      const call = (user: string, method: 'get' | 'post', url: string) =>
        request(app.getHttpServer())
          [method](url)
          .auth(user, { type: 'bearer' });
      const created = await call('user-a', 'post', path)
        .send({ title: 'Mine' })
        .expect(201);
      const id = z.uuid().parse(created.body.id);
      await call('user-b', 'get', `${path}/${id}`).expect(404);
      await call('user-b', 'post', `${path}/${id}/rename`)
        .send({ title: 'Stolen' })
        .expect(404);
      await call('user-a', 'post', `${path}/${id}/rename`)
        .send({ title: 'Renamed' })
        .expect(200, { title: 'Renamed' });
      await call('user-b', 'get', `${path}/mine/titles`).expect(200, {
        titles: [],
      });
      await call('user-a', 'get', `${path}/mine/titles`).expect(200, {
        titles: ['Mine'],
      });
      expect(
        await app.get(DataSource).getRepository(NoteEntity).find(),
      ).toEqual([{ id, ownerId: 'user-a', title: 'Mine' }]);
    },
  );

  it('registers and documents the record name, not the class name', () => {
    const app = apps.get('memo');
    if (!app) throw new Error('memo did not boot');
    expect(app.get(getDynamicRepositoryToken('memo'))).toBeDefined();
    expect(() => app.get(getDynamicRepositoryToken('note'))).toThrow();
    const doc = app.get(SwaggerUiService).createDocument(app);
    expect(Object.keys(doc.paths).sort()).toEqual([
      '/memos',
      '/memos/mine/titles',
      '/memos/{id}',
      '/memos/{id}/rename',
    ]);
    expect(doc.paths['/memos']?.post?.operationId).toBe('memo_create');
    expect(doc.paths['/memos/{id}/rename']?.post?.operationId).toBe(
      'OperationResource_memos_post_rename_id_rename',
    );
  });
});
