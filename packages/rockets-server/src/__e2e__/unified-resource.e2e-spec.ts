import { f, zodResource } from '@concepta/rockets-core/zod';
import type { OperationContext } from '@concepta/rockets-core';
import {
  createServer,
  SwaggerUiService,
  buildAppRegistrationPlan,
  defineAuthAdapter,
  defineEntity,
  defineResource,
  extractBearerToken,
  InjectDynamicRepository,
  Where,
  type AuthAttemptResult,
  type RecordResource,
  type AuthRequest,
  type RepositoryInterface,
} from '../index';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';
import {
  Injectable,
  UseGuards,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { Column, DataSource, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

@Injectable()
class Identity {
  async authenticate(req: AuthRequest): Promise<AuthAttemptResult> {
    const id = extractBearerToken(req);
    return id ? { matched: true, user: { id, sub: id } } : { matched: false };
  }
}

const title = z.string().trim().min(1);
const draft = z.strictObject({ title });
const task = defineEntity({ title });
const model = {
  name: 'Task',
  entity: task.extend({ ownerId: z.string() }),
  owner: 'ownerId',
  output: task,
} as const;

type TaskRow = z.output<typeof model.entity>;
// Every item handler call, so a test can prove a rejected one never ran.
const handled: string[] = [];

@Injectable()
class CopyTask {
  constructor(
    @InjectDynamicRepository('task')
    private readonly tasks: RepositoryInterface<TaskRow>,
  ) {}

  async handle({ params, context }: OperationContext<unknown, { id: string }>) {
    handled.push(params.id);
    const source = await this.tasks.findOne({
      where: Where.eq<TaskRow>('id', params.id),
      ctx: context,
    });
    if (!source) throw new Error('the guard admitted a missing row');
    return this.tasks.create(
      { title: source.title + ' copy', ownerId: 'spoofed' },
      { ctx: context },
    );
  }
}

const tasks = defineResource({
  ...model,
  operations: {
    list: true,
    read: true,
    create: { input: draft },
    update: { input: draft },
    delete: true,
  },
  actions: (op) => ({
    preview: op.write({
      input: draft,
      output: task.pick({ title: true }),
      handler: ({ input, signal }) => ({
        title: input.title,
        aborted: signal.aborted,
      }),
    }),
    copy: op.write({
      path: ':id/copy',
      status: 201,
      output: task,
      handler: CopyTask,
    }),
  }),
});

@Entity('articles')
class ArticleEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column() ownerId!: string;
  @Column() title!: string;
}

@Injectable()
class Prefix {
  value = 'Article';
}

@Injectable()
class Format {
  constructor(private readonly prefix: Prefix) {}
  handle({
    params,
    input,
  }: OperationContext<z.output<typeof draft>, { id: string }>) {
    return { title: this.prefix.value + ' ' + params.id + ' ' + input.title };
  }
}

const articles = defineResource({
  name: 'Article',
  entity: ArticleEntity,
  owner: 'ownerId',
  output: task,
  path: 'posts',
  providers: [Prefix],
  tags: ['Writing'],
  decorators: [
    UseGuards({
      canActivate(ctx: ExecutionContext) {
        const req = ctx
          .switchToHttp()
          .getRequest<{ headers: Record<string, string> }>();
        return !req.headers['x-block'];
      },
    }),
  ],
  operations: { create: { input: draft } },
  actions: (op) => ({
    format: op.write({
      path: ':id/format',
      input: draft,
      output: draft,
      handler: Format,
    }),
  }),
});

const board = z.object({ board: z.enum(['work', 'home']) });
const boards = defineResource({
  path: 'boards/:board',
  params: board,
  actions: (op) => ({
    list: op.read({
      public: true,
      output: board,
      handler: ({ params }) => ({ board: params.board }),
    }),
  }),
});

const catalog = defineResource({
  name: 'Label',
  entity: task,
  owner: false,
  output: task,
  operations: { create: { input: draft }, read: true },
});

// Strict output over a row that also stores the owner column.
const strictTasks = defineResource({
  ...model,
  name: 'StrictTask',
  output: task.strict(),
  operations: {
    list: true,
    read: true,
    create: { input: draft },
    update: { input: draft },
  },
});

// An intentional projection that derives a field the row does not store.
const stickers = defineResource({
  name: 'Sticker',
  entity: task,
  owner: false,
  output: z.preprocess(
    (row) =>
      typeof row === 'object' && row !== null
        ? { ...row, label: `#${String(Reflect.get(row, 'title'))}` }
        : row,
    task.extend({ label: z.string() }).strict(),
  ),
  operations: { create: { input: draft }, read: true },
});

const repository = defineTypeOrmRepository({
  type: 'sqlite',
  database: ':memory:',
  synchronize: true,
});

describe('defineResource with explicit operations', () => {
  let app: INestApplication;
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        createServer({
          auth: { ...defineAuthAdapter(Identity), identity: { repository } },
          resources: [tasks, articles, boards, catalog, strictTasks, stickers],
        }),
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => app?.close());

  it('keeps the authored schemas and runs the preview without writing a row', async () => {
    expect(tasks.entity).toBe(model.entity);
    expect(tasks.output).toBe(task);
    expect(tasks.key).toBe('task');
    const api = request(app.getHttpServer());
    await api.post('/tasks/preview').send({ title: 'a' }).expect(401);
    await api
      .post('/tasks/preview')
      .auth('a', { type: 'bearer' })
      .send({ title: ' Read ' })
      .expect(200, { title: 'Read' });
    const list = await api
      .get('/tasks')
      .auth('a', { type: 'bearer' })
      .expect(200);
    expect(list.body.data).toEqual([]);
  });

  it('rejects extra write keys, stamps the owner, scopes every route and projects responses', async () => {
    const api = request(app.getHttpServer());
    for (const route of ['/tasks', '/tasks/preview']) {
      await api
        .post(route)
        .auth('a', { type: 'bearer' })
        .send({ title: 'a', ownerId: 'b' })
        .expect(400);
    }
    const saved = await api
      .post('/tasks')
      .auth('a', { type: 'bearer' })
      .send({ title: ' Read ' })
      .expect(201);
    const id = z.uuid().parse(saved.body.id);
    expect(saved.body).toEqual({ id, title: 'Read' });
    const path = '/tasks/' + id;
    await api.get(path).auth('a', { type: 'bearer' }).expect(200, saved.body);
    const own = await api
      .get('/tasks')
      .auth('a', { type: 'bearer' })
      .expect(200);
    expect(own.body.data).toEqual([saved.body]);
    const other = await api
      .get('/tasks')
      .auth('b', { type: 'bearer' })
      .expect(200);
    expect(other.body.data).toEqual([]);
    await api.get(path).auth('b', { type: 'bearer' }).expect(404);
    await api
      .patch(path)
      .auth('b', { type: 'bearer' })
      .send({ title: 'Write' })
      .expect(404);
    await api.delete(path).auth('b', { type: 'bearer' }).expect(404);
    await api
      .patch(path)
      .auth('a', { type: 'bearer' })
      .send({ title: 'Write', id })
      .expect(400);
    await api
      .patch(path)
      .auth('a', { type: 'bearer' })
      .send({ title: 'Write' })
      .expect(200, { id, title: 'Write' });
    await api.delete(path).auth('a', { type: 'bearer' }).expect(204);
  });

  it('requires explicit owner policy and keeps shared records authenticated', async () => {
    expect(() =>
      // @ts-expect-error Omitting owner must never implicitly share rows.
      defineResource({
        name: 'Label',
        entity: task,
        output: task,
        operations: { list: true },
      }),
    ).toThrow(/owner/);
    const api = request(app.getHttpServer());
    const saved = await api
      .post('/labels')
      .auth('a', { type: 'bearer' })
      .send({ title: 'Shared' })
      .expect(201);
    const path = '/labels/' + z.uuid().parse(saved.body.id);
    await api.get(path).expect(401);
    await api.get(path).auth('b', { type: 'bearer' }).expect(200, saved.body);
  });

  it('uses the mapped class, custom path and injected handler without adding default routes', async () => {
    expect(articles.entity).toBe(ArticleEntity);
    const api = request(app.getHttpServer());
    const saved = await api
      .post('/posts')
      .auth('a', { type: 'bearer' })
      .send({ title: 'Hello' })
      .expect(201);
    expect(saved.body).toEqual({ id: expect.any(String), title: 'Hello' });
    const id = z.uuid().parse(saved.body.id);
    await api
      .post(`/posts/${id}/format`)
      .auth('a', { type: 'bearer' })
      .send({ title: ' Trim ' })
      .expect(200, { title: `Article ${id} Trim` });
    await api.get('/posts').auth('a', { type: 'bearer' }).expect(404);
  });

  it('scopes item actions on a mapped class by owner before the handler', async () => {
    const api = request(app.getHttpServer());
    const saved = await api
      .post('/posts')
      .auth('a', { type: 'bearer' })
      .send({ title: 'Mine' })
      .expect(201);
    const path = '/posts/' + z.uuid().parse(saved.body.id) + '/format';
    await api
      .post(path)
      .auth('b', { type: 'bearer' })
      .send({ title: 'x' })
      .expect(404);
    await api.post(path).send({ title: 'x' }).expect(401);
  });

  it('scopes item actions on a schema row and passes the policy to ctx.context', async () => {
    handled.length = 0;
    const api = request(app.getHttpServer());
    const saved = await api
      .post('/tasks')
      .auth('a', { type: 'bearer' })
      .send({ title: 'Plan' })
      .expect(201);
    const id = z.uuid().parse(saved.body.id);
    await api
      .post(`/tasks/${id}/copy`)
      .auth('b', { type: 'bearer' })
      .expect(404);
    await api.post(`/tasks/${id}/copy`).expect(401);
    await api
      .post('/tasks/00000000-0000-4000-8000-000000000000/copy')
      .auth('a', { type: 'bearer' })
      .expect(404);
    expect(handled).toEqual([]);

    const copy = await api
      .post(`/tasks/${id}/copy`)
      .auth('a', { type: 'bearer' })
      .expect(201);
    expect(handled).toEqual([id]);
    expect(copy.body).toEqual({ id: expect.any(String), title: 'Plan copy' });
    // Stamped with the signed-in user, not the value the handler supplied.
    const rows = await app
      .get(DataSource)
      .query('SELECT ownerId FROM tasks WHERE id = ?', [copy.body.id]);
    expect(rows).toEqual([{ ownerId: 'a' }]);
  });

  it('applies resource tags and class decorators to generated and custom routes', async () => {
    const doc = app.get(SwaggerUiService).createDocument(app);
    for (const path of ['/posts', '/posts/{id}/format']) {
      expect(doc.paths[path].post?.tags).toContain('Writing');
      await request(app.getHttpServer())
        .post(path.replace('{id}', '42'))
        .auth('a', { type: 'bearer' })
        .set('x-block', '1')
        .send({ title: 'test' })
        .expect(403);
    }
  });

  it('validates public endpoint params and needs no repository for endpoints', async () => {
    expect(
      buildAppRegistrationPlan({ resources: [boards] }).entityRegistrations,
    ).toEqual([]);
    const api = request(app.getHttpServer());
    await api.get('/boards/work/list').expect(200, { board: 'work' });
    await api.get('/boards/other/list').expect(400);
  });

  it('documents named request and response components on both paths', () => {
    const doc = app.get(SwaggerUiService).createDocument(app);
    expect(doc.components?.schemas?.TaskResponseDto).toMatchObject({
      properties: { id: { type: 'string' }, title: { type: 'string' } },
    });
    expect(doc.components?.schemas?.TaskResponseDto).not.toHaveProperty(
      'properties.ownerId',
    );
    expect(doc.components?.schemas?.TaskResponseDtoPaginatedDto).toBeDefined();
    expect(doc.components?.schemas?.TaskCreateInputDto).toMatchObject({
      additionalProperties: false,
    });
    const preview = doc.paths['/tasks/preview'].post;
    expect(preview?.requestBody).toMatchObject({
      content: { 'application/json': { schema: { $ref: expect.any(String) } } },
    });
    expect(preview?.responses[200]).toMatchObject({
      content: { 'application/json': { schema: { $ref: expect.any(String) } } },
    });
  });

  it('retains planner collision checks and requires a compiler only for schema rows', () => {
    const ambiguous = defineResource({
      ...model,
      operations: { read: true },
      actions: (op) => ({
        stats: op.read({ output: draft, handler: () => ({ title: 'test' }) }),
      }),
    });
    expect(() =>
      buildAppRegistrationPlan({ resources: [ambiguous], repository }),
    ).toThrow(/duplicate route GET/i);
    expect(() => buildAppRegistrationPlan({ resources: [tasks] })).toThrow(
      /needs a compiler/,
    );
  });

  it('keeps lazy foreign keys local across plans, including an earlier zodResource parent', async () => {
    const parent = model.entity;
    const child = model.entity.extend({ parentId: f.fk(() => parent) });
    const resources = [
      defineResource({
        ...model,
        name: 'Child',
        entity: child,
        operations: { list: true },
      }),
      defineResource({
        ...model,
        name: 'Parent',
        entity: parent,
        operations: { list: true },
      }),
    ];
    const plans = [1, 2].map(() =>
      buildAppRegistrationPlan({ resources, repository }),
    );
    const legacy = zodResource({
      name: 'LegacyParent',
      schema: parent,
      repository,
      operations: { list: true },
    });
    plans.push(
      buildAppRegistrationPlan({
        resources: [resources[0], legacy],
        repository,
      }),
    );
    for (const plan of plans) {
      const entities = plan.entityRegistrations[0].entities.map(
        (row) => row.entity,
      );
      // TypeORM resolves relation thunks after all plans have been assembled.
      const db = new DataSource({
        type: 'sqlite',
        database: ':memory:',
        entities,
      });
      await db.initialize();
      try {
        const relation = db
          .getMetadata(entities[0])
          .findRelationWithPropertyPath('parent');
        expect(relation?.inverseEntityMetadata.target).toBe(entities[1]);
      } finally {
        await db.destroy();
      }
    }
  });

  it('supports string formats and f.owner() as persisted owner columns', () => {
    for (const ownerId of [f.owner(), z.uuid()]) {
      const resource = defineResource({
        ...model,
        entity: task.extend({ ownerId }),
        operations: { list: true },
      });
      expect(
        buildAppRegistrationPlan({ resources: [resource], repository })
          .entityRegistrations,
      ).toHaveLength(1);
    }
  });

  it('uses each plan’s selected repository without reusing a compiled class', () => {
    const first = buildAppRegistrationPlan({ resources: [tasks], repository });
    const second = buildAppRegistrationPlan({ resources: [tasks], repository });
    expect(first.entityRegistrations[0].entities[0].entity).not.toBe(
      second.entityRegistrations[0].entities[0].entity,
    );

    const withoutCompiler = { ...repository, entityCompiler: undefined };
    const overridden = defineResource({
      ...model,
      repository: withoutCompiler,
      operations: { list: true },
    });
    expect(() =>
      buildAppRegistrationPlan({ resources: [overridden], repository }),
    ).toThrow(/needs a compiler/);
    expect(() =>
      buildAppRegistrationPlan({
        resources: [articles],
        repository: withoutCompiler,
      }),
    ).not.toThrow();
  });

  it('rejects a row that lost its generated UUID and rejects open output', () => {
    expect(() =>
      defineResource({
        ...model,
        entity: model.entity.extend({ id: z.uuid() }),
        operations: { read: true },
      }),
    ).toThrow(/generated UUID/);
    expect(() =>
      buildAppRegistrationPlan({
        resources: [
          defineResource({
            ...model,
            output: task.loose(),
            operations: { list: true },
          }),
        ],
        repository,
      }),
    ).toThrow(/response schema is open/);
  });

  it('serves a strict output from stored rows that carry the owner', async () => {
    const api = request(app.getHttpServer());
    const rows = () => app.get(DataSource).query('SELECT * FROM strictTasks');
    const saved = await api
      .post('/strict-tasks')
      .auth('a', { type: 'bearer' })
      .send({ title: ' Plan ' })
      .expect(201);
    const id = z.uuid().parse(saved.body.id);
    expect(saved.body).toEqual({ id, title: 'Plan' });
    expect(await rows()).toEqual([{ id, title: 'Plan', ownerId: 'a' }]);
    const path = '/strict-tasks/' + id;
    await api.get(path).auth('a', { type: 'bearer' }).expect(200, saved.body);
    const list = await api
      .get('/strict-tasks')
      .auth('a', { type: 'bearer' })
      .expect(200);
    expect(list.body.data).toEqual([saved.body]);
    await api
      .patch(path)
      .auth('a', { type: 'bearer' })
      .send({ title: 'Ship' })
      .expect(200, { id, title: 'Ship' });
    await api
      .get(path)
      .auth('a', { type: 'bearer' })
      .expect(200, { id, title: 'Ship' });

    for (const body of [{ title: 'x', note: 'n' }, { title: ' ' }]) {
      await api
        .post('/strict-tasks')
        .auth('a', { type: 'bearer' })
        .send(body)
        .expect(400);
      await api
        .patch(path)
        .auth('a', { type: 'bearer' })
        .send(body)
        .expect(400);
    }
    expect(await rows()).toEqual([{ id, title: 'Ship', ownerId: 'a' }]);
  });

  it('keeps a preprocess output that derives an unstored field', async () => {
    const api = request(app.getHttpServer());
    const saved = await api
      .post('/stickers')
      .auth('a', { type: 'bearer' })
      .send({ title: 'Star' })
      .expect(201);
    const id = z.uuid().parse(saved.body.id);
    expect(saved.body).toEqual({ id, title: 'Star', label: '#Star' });
    await api
      .get('/stickers/' + id)
      .auth('b', { type: 'bearer' })
      .expect(200, saved.body);
    expect(await app.get(DataSource).query('SELECT * FROM stickers')).toEqual([
      { id, title: 'Star' },
    ]);
    const doc = app.get(SwaggerUiService).createDocument(app);
    expect(doc.components?.schemas?.StrictTaskResponseDto).toMatchObject({
      properties: { id: { type: 'string' }, title: { type: 'string' } },
      additionalProperties: false,
    });
    expect(doc.components?.schemas?.StickerResponseDto).toHaveProperty(
      'properties.label',
    );
  });

  it('resolves forward references in output fields when assembling the app', () => {
    const task = defineResource({
      ...model,
      output: model.output.extend({ extra: z.lazy(() => extra) }),
      operations: { list: true },
    });
    const extra = z.string().optional();
    const plan = buildAppRegistrationPlan({ resources: [task], repository });
    expect(plan.entityRegistrations[0].entities).toHaveLength(1);
  });

  it('rejects outputs and inputs the row cannot store before any write', () => {
    const plan = (resource: RecordResource) =>
      buildAppRegistrationPlan({ resources: [resource], repository });
    const Task = defineEntity(draft.shape);
    const row = {
      name: 'Task',
      entity: Task.extend({ ownerId: z.string() }),
      owner: 'ownerId',
    } as const;
    expect(() =>
      plan(
        defineResource({
          ...row,
          output: Task.extend({ titel: z.string() }),
          operations: { create: { input: draft } },
        }),
      ),
    ).toThrow('Task output requires "titel", which the entity does not store.');
    expect(() =>
      plan(
        defineResource({
          ...row,
          output: Task,
          operations: { create: { input: draft.extend({ note: z.string() }) } },
        }),
      ),
    ).toThrow('Task.create input "note" is not stored by the entity.');
    expect(() =>
      plan(
        defineResource({
          ...row,
          output: Task.strict(),
          operations: { create: { input: draft }, update: { input: draft } },
        }),
      ),
    ).not.toThrow();
  });

  it('requires strict generated writes that exclude identity and ownership', () => {
    for (const input of [
      z.object({ title }),
      draft.extend({ id: z.uuid() }),
      draft.extend({ ownerId: z.string() }),
    ]) {
      expect(() =>
        defineResource({ ...model, operations: { create: { input } } }),
      ).toThrow(/input/);
    }
  });
});
