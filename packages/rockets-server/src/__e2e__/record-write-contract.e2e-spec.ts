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
  InjectDynamicRepository,
  type AuthAttemptResult,
  type AuthRequest,
  type RepositoryInterface,
} from '../index';
import {
  getAppContext,
  TransactionScope,
  type OperationContext,
} from '@concepta/rockets-core';
import { f, type SchemaPersistenceRow } from '@concepta/rockets-core/zod';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';
import {
  BadRequestException,
  GatewayTimeoutException,
  Injectable,
  UseInterceptors,
  type INestApplication,
  type NestInterceptor,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { from, mergeMap, raceWith, throwError } from 'rxjs';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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

const job = defineEntity({
  title: z.string(),
  done: z.boolean(),
  remaining: z.int().min(0),
});
const jobInput = job.omit({ id: true }).strict();

// The output is stricter than the row and the inputs.
const jobs = defineResource({
  name: 'Job',
  entity: job,
  owner: false,
  output: job
    .extend({ title: z.string().max(4) })
    .strict()
    .refine((row) => !row.done || row.remaining === 0, {
      message: 'A done job has no remaining work',
      path: ['done'],
    }),
  operations: {
    read: true,
    create: { input: jobInput },
    update: { input: jobInput.partial() },
  },
});

interface Gate {
  readonly entered: Promise<void>;
  readonly enter: () => void;
  readonly released: Promise<void>;
  readonly release: () => void;
}
// Holds a title's async output check until the test releases it.
const gates = new Map<string, Gate>();
function gate(title: string): Gate {
  let found = gates.get(title);
  if (!found) {
    let enter = () => {};
    let release = () => {};
    const entered = new Promise<void>((resolve) => (enter = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    found = { entered, enter, released, release };
    gates.set(title, found);
  }
  return found;
}

// Answers 504 and unsubscribes from the route, as a timeout interceptor
// does, once the title in `x-expire-<scope>` holds its transaction open.
function expires(scope: string): NestInterceptor {
  return {
    intercept(context, next) {
      const { headers } = context.switchToHttp().getRequest<AuthRequest>();
      const title = headers[`x-expire-${scope}`];
      if (typeof title !== 'string') return next.handle();
      const timeout = from(gate(title).entered).pipe(
        mergeMap(() => throwError(() => new GatewayTimeoutException())),
      );
      return next.handle().pipe(raceWith(timeout));
    },
  };
}

const held = defineEntity({ title: z.string() });
const helds = defineResource({
  name: 'Held',
  entity: held,
  owner: false,
  output: held.refine(
    async ({ title }) => {
      const { enter, released } = gate(title);
      enter();
      await released;
      return !title.startsWith('invalid');
    },
    { message: 'invalid title', path: ['title'] },
  ),
  decorators: [UseInterceptors(expires('resource'))],
  operations: {
    list: true,
    create: { input: held.omit({ id: true }).strict() },
  },
});

// The version is server-managed: outputs carry it, inputs never do.
const doc = defineEntity({ title: z.string(), version: f.version() });
const docInput = doc.pick({ title: true }).strict();
const docs = defineResource({
  name: 'Doc',
  entity: doc,
  owner: false,
  output: doc.strict(),
  operations: {
    create: { input: docInput },
    update: { input: docInput.partial(), requireVersion: true },
    delete: { requireVersion: true },
  },
});

const archive = defineEntity({ title: z.string() });
type Archive = SchemaPersistenceRow<typeof archive>;

@Injectable()
class StoreArchive {
  constructor(
    @InjectDynamicRepository('archive')
    private readonly rows: RepositoryInterface<Archive>,
  ) {}

  handle(ctx: OperationContext) {
    return this.rows.create(
      { title: 'Stored' },
      { ctx: getAppContext(ctx.request.raw) },
    );
  }
}

const holdInput = z.object({ title: z.string().default('hold') });

// Writes inside its own scope, waits, then rolls back if its client left
// or the title is invalid.
@Injectable()
class HoldArchive {
  constructor(
    @InjectDynamicRepository('archive')
    private readonly rows: RepositoryInterface<Archive>,
    private readonly scope: TransactionScope,
  ) {}

  handle(ctx: OperationContext) {
    const { title } = holdInput.parse(ctx.input ?? {});
    const { enter, released } = gate(title);
    ctx.signal.addEventListener('abort', gate('hold-aborted').enter);
    return this.scope
      .run(getAppContext(ctx.request.raw), async (txCtx) => {
        const row = await this.rows.create({ title: 'Held' }, { ctx: txCtx });
        enter();
        await released;
        ctx.signal.throwIfAborted();
        if (title.startsWith('invalid')) throw new BadRequestException();
        return row;
      })
      .finally(gate('hold-settled').enter);
  }
}

// Same connection as Held, but no generated create or update of its own.
const archives = defineResource({
  name: 'Archive',
  entity: archive,
  owner: false,
  output: archive,
  operations: {
    delete: true,
    store: { method: 'POST', output: archive, handler: StoreArchive },
    hold: {
      method: 'POST',
      output: archive,
      handler: HoldArchive,
      decorators: [UseInterceptors(expires('action'))],
    },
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
          resources: [memos, jobs, helds, archives, docs],
        }),
      ],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalInterceptors(expires('global'));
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

  it('rejects a saved row that breaks the output and keeps the table unchanged', async () => {
    const rows = () =>
      app.get(DataSource).query('SELECT id, title, done, remaining FROM jobs');
    await api()
      .post('/jobs')
      .auth('a', as)
      .send({ title: 'Toolong', done: false, remaining: 0 })
      .expect(400);
    expect(await rows()).toEqual([]);
    const created = await api()
      .post('/jobs')
      .auth('a', as)
      .send({ title: 'Ship', done: false, remaining: 1 })
      .expect(201);
    const { id } = created.body;
    const stored = await rows();
    expect(stored).toHaveLength(1);
    const refused = await api()
      .patch(`/jobs/${id}`)
      .auth('a', as)
      .send({ done: true })
      .expect(400);
    expect(refused.body.message).toBe('done: A done job has no remaining work');
    expect(await rows()).toEqual(stored);
    await api()
      .patch(`/jobs/${id}`)
      .auth('a', as)
      .send({ done: true, remaining: 0 })
      .expect(200, { id, title: 'Ship', done: true, remaining: 0 });
  });
  it('requires the current f.version() in If-Match to update or delete', async () => {
    const version = async (id: string): Promise<unknown> => {
      const rows: { version: number }[] = await app
        .get(DataSource)
        .query('SELECT version FROM docs WHERE id = ?', [id]);
      return rows[0]?.version;
    };
    const created = await api()
      .post('/docs')
      .auth('a', as)
      .send({ title: 'Draft' })
      .expect(201);
    const id = z.uuid().parse(created.body.id);
    expect(created.body).toEqual({ id, title: 'Draft', version: 1 });
    const blind = await api()
      .patch(`/docs/${id}`)
      .auth('a', as)
      .send({ title: 'Blind' })
      .expect(428);
    expect(blind.body.errorCode).toBe('CRUD_PRECONDITION_REQUIRED');
    await api()
      .patch(`/docs/${id}`)
      .auth('a', as)
      .set('If-Match', '"1"')
      .send({ title: 'Final' })
      .expect(200, { id, title: 'Final', version: 2 });
    expect(await version(id)).toBe(2);
    const stale = await api()
      .delete(`/docs/${id}`)
      .auth('a', as)
      .set('If-Match', '"1"')
      .expect(409);
    expect(stale.body.errorCode).toBe('OPTIMISTIC_LOCK_CONFLICT');
    expect(await version(id)).toBe(2);
    await api()
      .delete(`/docs/${id}`)
      .auth('a', as)
      .set('If-Match', '"2"')
      .expect(204);
    expect(await version(id)).toBeUndefined();
  });
  describe('overlapping generated writes on one SQLite connection', () => {
    const titles = async (): Promise<string[]> => {
      const rows: { title: string }[] = await app
        .get(DataSource)
        .query('SELECT title FROM helds');
      return rows.map(({ title }) => title);
    };
    const create = (title: string) =>
      api()
        .post('/helds')
        .auth('a', as)
        .send({ title })
        .then((res) => res);

    const store = () => api().post('/archives/store').auth('a', as);
    const stored = () =>
      app.get(DataSource).query<Archive[]>('SELECT id, title FROM archives');

    async function duringRollback(title: string, write: () => request.Test) {
      const pending = create(title);
      await gate(title).entered;
      try {
        return await write();
      } finally {
        gate(title).release();
        expect((await pending).status).toBe(400);
        expect(await titles()).not.toContain(title);
      }
    }

    it('never undoes a successful generated DELETE on rollback', async () => {
      const before = await stored();
      const saved = await store().expect(200);
      const id = z.uuid().parse(saved.body.id);
      const remove = () => api().delete(`/archives/${id}`).auth('a', as);
      const res = await duringRollback('invalid-delete', remove);
      expect({ status: res.status, rows: await stored() }).toEqual({
        status: 409,
        rows: [...before, saved.body],
      });
      await remove().expect(204);
      expect(await stored()).toEqual(before);
    });

    it('rejects an overlapping custom write and persists its retry', async () => {
      const before = await stored();
      const res = await duringRollback('invalid-action', store);
      expect({ status: res.status, rows: await stored() }).toEqual({
        status: 409,
        rows: before,
      });
      const saved = await store().expect(200);
      expect(await stored()).toEqual([...before, saved.body]);
    });

    it('holds the write guard until a disconnected action rolls back', async () => {
      const before = await stored();
      const saved = await store().expect(200);
      const id = z.uuid().parse(saved.body.id);
      const remove = () => api().delete(`/archives/${id}`).auth('a', as);
      const action = api().post('/archives/hold').auth('a', as);
      action.end(() => undefined);
      await gate('hold').entered;
      action.abort();
      await gate('hold-aborted').entered;
      try {
        await remove().expect(409);
      } finally {
        gate('hold').release();
        await gate('hold-settled').entered;
      }
      expect(await stored()).toEqual([...before, saved.body]);
      await remove().expect(204);
      expect(await stored()).toEqual(before);
    });

    // Each interceptor wraps the open transaction at a different depth.
    it.each([
      ['global', '/helds'],
      ['resource', '/helds'],
      ['action', '/archives/hold'],
    ])(
      'holds the write guard past a timeout at %s level until the rollback ends',
      async (scope, path) => {
        const before = await stored();
        const saved = await store().expect(200);
        const id = z.uuid().parse(saved.body.id);
        const remove = () => api().delete(`/archives/${id}`).auth('a', as);
        const title = `invalid-${scope}`;
        try {
          await api()
            .post(path)
            .auth('a', as)
            .set(`x-expire-${scope}`, title)
            .send({ title })
            .expect(504);
          await remove().expect(409);
        } finally {
          gate(title).release();
        }
        await vi.waitFor(() => remove().expect(204));
        expect(await titles()).not.toContain(title);
        expect(await stored()).toEqual(before);
      },
    );

    it.each([
      ['invalid-1', 'valid-1', 400],
      ['valid-2', 'invalid-2', 201],
    ])(
      'never keeps an invalid row and keeps a valid one: %s, then %s',
      async (first, second, firstStatus) => {
        const before = await titles();
        const firstRes = create(first);
        await gate(first).entered;
        const secondRes = create(second);
        // The second write either fails fast or reaches its own check.
        await Promise.race([secondRes, gate(second).entered]);
        gate(first).release();
        expect((await firstRes).status).toBe(firstStatus);
        gate(second).release();
        expect((await secondRes).status).toBe(409);

        const valid = first.startsWith('valid') ? first : second;
        const after = await titles();
        expect(after.filter((title) => title.startsWith('invalid'))).toEqual(
          [],
        );
        if (first === valid) {
          expect(after).toEqual([...before, valid]);
        } else {
          expect(after).toEqual(before);
          await create(valid).then((res) => expect(res.status).toBe(201));
          expect(await titles()).toEqual([...before, valid]);
        }
      },
    );
  });
});
