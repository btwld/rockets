/**
 * Stored-row contract of the explicit `defineResource` record form, booted
 * from this package's source over real SQLite with mapped TypeORM classes.
 * The facade suite
 * (`rockets-server/src/__e2e__/record-write-contract.e2e-spec.ts`) covers the
 * same contract for Zod rows through the built compiler.
 */
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  Global,
  Injectable,
  Module,
  type INestApplication,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  defineTypeOrmRepository,
  TypeOrmRepositoryModule,
} from '@concepta/rockets-repository-typeorm';
import { getAppContext } from '@concepta/nestjs-core';
import {
  getDynamicRepositoryToken,
  InjectDynamicRepository,
  Transactional,
  type RepositoryInterface,
  type TransactionalOptions,
} from '@concepta/nestjs-repository';
import request from 'supertest';
import {
  BeforeInsert,
  BeforeUpdate,
  Column,
  DataSource,
  Entity,
  JoinColumn,
  JoinTable,
  ManyToMany,
  ManyToOne,
  OneToMany,
  OneToOne,
  PrimaryGeneratedColumn,
  VersionColumn,
  type Relation,
} from 'typeorm';
import { z } from 'zod';
import type {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
} from '../domain/interfaces/auth-adapter.interface';
import type { OperationContext } from '../domain/interfaces/operation-resource.interface';
import { extractBearerToken } from '../infrastructure/auth/extract-bearer-token';
import { defineAuthAdapter } from '../infrastructure/auth/define-auth-adapter';
import { AuthServerGuard } from '../infrastructure/guards/auth-server.guard';
import {
  defineResource,
  type RecordResource,
} from '../infrastructure/resource/define-resource';
import {
  holdsWriteGuard,
  SharedConnectionWrites,
} from '../infrastructure/resource/define-resource/record-write-contract';
import { RocketsCoreModule } from '../rockets-core.module';
import { USER_METADATA_MODULE_ENTITY_KEY } from '../rockets-core.constants';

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

@Entity('record_memos')
class MemoEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) ownerId!: string;
  @Column({ type: 'varchar' }) title!: string;
  @Column({ type: 'varchar', nullable: true }) note!: string | null;
  @Column({ type: 'varchar', nullable: true }) tag!: string | null;
}

const memoInput = z.strictObject({
  title: z.string().trim().min(1),
  note: z.string().optional(),
  tag: z.string().nullish(),
});
const memoOutput = z.object({
  id: z.uuid(),
  title: z.string(),
  note: z.string().optional(),
  tag: z.string().nullish(),
});

// The same optional field behind each output shape a record accepts.
const memos = defineResource({
  name: 'Memo',
  entity: MemoEntity,
  owner: 'ownerId',
  output: memoOutput.strict(),
  operations: {
    list: true,
    read: true,
    create: { input: memoInput },
    update: { input: memoInput.partial() },
  },
});

@Entity('record_drafts')
class DraftEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) title!: string;
  @Column({ type: 'varchar', nullable: true }) note!: string | null;
  @Column({ type: 'varchar', nullable: true }) mood!: string | null;
  @Column({ type: 'varchar', nullable: true }) slug!: string | null;
  @Column({ type: 'varchar', nullable: true }) kind!: string | null;
  @Column({ type: 'simple-json', nullable: true }) range!:
    | [string, string]
    | null;
}

// Counts the output transform that runs after the string check.
let slugTrims = 0;

const drafts = defineResource({
  name: 'Draft',
  entity: DraftEntity,
  owner: false,
  // A field that maps NULL itself still receives the stored NULL.
  output: memoOutput.omit({ tag: true }).extend({
    mood: z.preprocess((value) => value ?? 'calm', z.string()).optional(),
    // Both reject null before any transform runs.
    slug: z
      .string()
      .transform((value) => {
        slugTrims++;
        return value.trim();
      })
      .optional(),
    kind: z.literal('x').optional(),
    range: z.tuple([z.string(), z.string()]).optional(),
  }),
  operations: {
    list: true,
    read: true,
    create: {
      input: memoInput.omit({ tag: true }).extend({
        slug: z.string().optional(),
        kind: z.literal('x').optional(),
        range: z.tuple([z.string(), z.string()]).optional(),
      }),
    },
  },
});

@Entity('record_cards')
class CardEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) title!: string;
  @Column({ type: 'varchar', nullable: true }) note!: string | null;
}

// An author projection that spreads the stored row, NULL included.
const cards = defineResource({
  name: 'Card',
  entity: CardEntity,
  owner: false,
  output: z.preprocess(
    (row) =>
      typeof row === 'object' && row !== null
        ? { ...row, label: `#${String(Reflect.get(row, 'title'))}` }
        : row,
    memoOutput.omit({ tag: true }).extend({ label: z.string() }).strict(),
  ),
  operations: {
    list: true,
    read: true,
    create: { input: memoInput.omit({ tag: true }) },
  },
});

@Entity('record_jobs')
class JobEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) ownerId!: string;
  @Column({ type: 'varchar' }) title!: string;
  @Column({ type: 'boolean', default: false }) done!: boolean;
  @Column({ type: 'integer', default: 0 }) remaining!: number;
}

// Counts every call into the output's own transform and async refinement.
const calls = { transform: 0, refine: 0 };
const jobOutput = z
  .strictObject({
    id: z.uuid(),
    title: z
      .string()
      .max(4)
      .transform((value) => {
        calls.transform++;
        return value;
      }),
    done: z.boolean(),
    remaining: z.number(),
  })
  .refine(
    async (job) => {
      calls.refine++;
      return !job.done || job.remaining === 0;
    },
    { message: 'A done job has no remaining work', path: ['done'] },
  );

// Inputs are looser than the output: only the saved row shows the conflict.
const jobs = defineResource({
  name: 'Job',
  entity: JobEntity,
  owner: 'ownerId',
  output: jobOutput,
  operations: {
    list: true,
    read: true,
    create: {
      input: z.strictObject({
        title: z.string().trim(),
        remaining: z.int().min(0).optional(),
      }),
    },
    update: {
      input: z.strictObject({
        title: z.string().optional(),
        done: z.boolean().optional(),
        remaining: z.int().min(0).optional(),
      }),
    },
  },
});

@Entity('record_ranges')
class RangeEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'integer' }) low!: number;
  @Column({ type: 'integer' }) high!: number;
  @Column({ type: 'varchar', nullable: true }) note!: string | null;
}

// A refinement chained on the author projection itself, not on its object.
const ranges = defineResource({
  name: 'Range',
  entity: RangeEntity,
  owner: false,
  output: z
    .preprocess(
      (row) =>
        typeof row === 'object' && row !== null
          ? {
              ...row,
              span:
                Number(Reflect.get(row, 'high')) -
                Number(Reflect.get(row, 'low')),
            }
          : row,
      z.strictObject({
        id: z.uuid(),
        low: z.number(),
        high: z.number(),
        span: z.number(),
        note: z.string().optional(),
      }),
    )
    .refine((range) => range.low < range.high, {
      message: 'low must be below high',
      path: ['low'],
    }),
  operations: {
    read: true,
    create: {
      input: z.strictObject({
        low: z.int(),
        high: z.int(),
        note: z.string().optional(),
      }),
    },
    update: {
      input: z.strictObject({
        low: z.int().optional(),
        high: z.int().optional(),
      }),
    },
  },
});

@Entity('record_visits')
class VisitEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) title!: string;
}

const preview = { started: () => {}, left: () => {}, transforms: 0 };

// The class `TypeOrmRepositoryModule` shares no connection, so nothing
// guards this action. It can wait until its client leaves.
const visits = defineResource({
  name: 'Visit',
  entity: VisitEntity,
  owner: false,
  output: z.object({ id: z.uuid(), title: z.string() }),
  operations: {
    read: true,
    preview: {
      method: 'POST',
      output: z.object({
        title: z.string().transform((title) => {
          preview.transforms++;
          return title;
        }),
      }),
      handler: async ({ query, signal }: OperationContext) => {
        if (query.wait) {
          const left = new Promise((resolve) =>
            signal.addEventListener('abort', resolve),
          );
          preview.started();
          await left;
          preview.left();
        }
        return { title: 'Plan' };
      },
    },
  },
});

@Entity('record_slots')
class SlotEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) title!: string;
}

const outlast = async () => {
  await new Promise((resolve) => setTimeout(resolve, 600));
  return true;
};

// Validates the saved row, and an input titled `slow`, for longer than the
// short timeout below.
const slot = (options: TransactionalOptions) =>
  defineResource({
    name: 'Slot',
    entity: SlotEntity,
    owner: false,
    output: z.object({ id: z.uuid(), title: z.string() }).refine(outlast),
    decorators: [Transactional(options)],
    operations: {
      create: {
        input: z
          .strictObject({ title: z.string() })
          .refine(({ title }) => title !== 'slow' || outlast()),
      },
    },
  });
const slots = slot({ timeout: 200 });

describe('explicit defineResource stored-row contract (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: 'sqlite',
          database: ':memory:',
          entities: [
            MemoEntity,
            DraftEntity,
            CardEntity,
            JobEntity,
            RangeEntity,
            VisitEntity,
            SlotEntity,
          ],
          synchronize: true,
          dropSchema: true,
        }),
        MetaModule,
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(Identity),
          providers: [Identity],
          repository: TypeOrmRepositoryModule,
          resources: [memos, drafts, cards, jobs, ranges, visits, slots],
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
    for (const entity of [
      MemoEntity,
      DraftEntity,
      CardEntity,
      JobEntity,
      RangeEntity,
    ]) {
      await db.getRepository(entity).clear();
    }
  });
  afterAll(async () => app?.close());

  const api = () => request(app.getHttpServer());
  const post = (path: string, body: object) =>
    api().post(path).auth('user-a', { type: 'bearer' }).send(body);
  const patch = (path: string, body: object) =>
    api().patch(path).auth('user-a', { type: 'bearer' }).send(body);
  const get = (path: string) =>
    api().get(path).auth('user-a', { type: 'bearer' });

  describe('an omitted optional field', () => {
    it('stays omitted on create, read, list and partial edit', async () => {
      const created = await post('/memos', { title: 'Plan' }).expect(201);
      const id = z.uuid().parse(created.body.id);
      expect(created.body).not.toHaveProperty('note');
      expect(
        await db.query('SELECT note FROM record_memos WHERE id = ?', [id]),
      ).toEqual([{ note: null }]);

      const read = await get(`/memos/${id}`).expect(200);
      expect(read.body).toEqual({ id, title: 'Plan', tag: null });
      const list = await get('/memos').expect(200);
      expect(list.body.data).toEqual([read.body]);
      await patch(`/memos/${id}`, { title: 'Ship' }).expect(200, {
        id,
        title: 'Ship',
        tag: null,
      });
    });

    it('keeps a value that was written and null where the output allows it', async () => {
      const created = await post('/memos', {
        title: 'Plan',
        note: 'n',
        tag: null,
      }).expect(201);
      const { id } = created.body;
      await get(`/memos/${id}`).expect(200, {
        id,
        title: 'Plan',
        note: 'n',
        tag: null,
      });
      await patch(`/memos/${id}`, { tag: 't' }).expect(200, {
        id,
        title: 'Plan',
        note: 'n',
        tag: 't',
      });
      // A stored NULL is absence only for a field the output cannot hold null in.
      await patch(`/memos/${id}`, { note: null }).expect(400);
    });

    it('stays omitted behind a strip-mode output and an author projection', async () => {
      for (const path of ['/drafts', '/cards']) {
        const created = await post(path, { title: 'Plan' }).expect(201);
        const { id } = created.body;
        const read = await get(`${path}/${id}`).expect(200);
        expect(read.body).not.toHaveProperty('note');
        expect(read.body).toMatchObject({ id, title: 'Plan' });
        const list = await get(path).expect(200);
        expect(list.body.data).toEqual([read.body]);
      }
      const [card] = (await get('/cards').expect(200)).body.data;
      expect(card.label).toBe('#Plan');
      const [draft] = (await get('/drafts').expect(200)).body.data;
      expect(draft.mood).toBe('calm');
      expect(draft).not.toHaveProperty('slug');
      expect(draft).not.toHaveProperty('kind');
      expect(draft).not.toHaveProperty('range');
    });

    it('keeps transformed strings, literals and tuples once they hold a value', async () => {
      const created = await post('/drafts', {
        title: 'Plan',
        slug: ' a ',
        kind: 'x',
        range: ['a', 'b'],
      }).expect(201);
      const { id } = created.body;
      expect(created.body).toMatchObject({
        slug: 'a',
        kind: 'x',
        range: ['a', 'b'],
      });
      const before = slugTrims;
      await get(`/drafts/${id}`).expect(200, {
        id,
        title: 'Plan',
        mood: 'calm',
        slug: 'a',
        kind: 'x',
        range: ['a', 'b'],
      });
      expect(slugTrims).toBe(before + 1);
    });
  });
  describe('a generated write', () => {
    const storedJobs = () =>
      db.query('SELECT id, title, done, remaining FROM record_jobs');

    it('returns 400 and stores nothing when the created row breaks the output', async () => {
      const res = await post('/jobs', { title: ' Toolong ' }).expect(400);
      expect(res.body.message).toMatch(/title/);
      expect(await storedJobs()).toEqual([]);
    });

    it('serves storage defaults, generated ids and input transforms once', async () => {
      const before = { ...calls };
      const created = await post('/jobs', {
        title: ' Ship ',
        remaining: 1,
      }).expect(201);
      const id = z.uuid().parse(created.body.id);
      expect(created.body).toEqual({
        id,
        title: 'Ship',
        done: false,
        remaining: 1,
      });
      expect(calls).toEqual({
        transform: before.transform + 1,
        refine: before.refine + 1,
      });
      await patch(`/jobs/${id}`, { remaining: 0 }).expect(200, {
        id,
        title: 'Ship',
        done: false,
        remaining: 0,
      });
      expect(calls).toEqual({
        transform: before.transform + 2,
        refine: before.refine + 2,
      });
    });

    it('returns 400 and keeps the row when an edit completes an invalid row', async () => {
      const { body } = await post('/jobs', {
        title: 'Ship',
        remaining: 1,
      }).expect(201);
      const stored = await storedJobs();
      const done = await patch(`/jobs/${body.id}`, { done: true }).expect(400);
      expect(done.body.message).toBe('done: A done job has no remaining work');
      await patch(`/jobs/${body.id}`, { title: 'Longer' }).expect(400);
      expect(await storedJobs()).toEqual(stored);
      await patch(`/jobs/${body.id}`, { done: true, remaining: 0 }).expect(
        200,
        { id: body.id, title: 'Ship', done: true, remaining: 0 },
      );
    });
  });
  describe('a refinement chained on an author projection', () => {
    const storedRanges = () =>
      db.query('SELECT id, low, high, note FROM record_ranges');

    it('rejects a created row that breaks it and stores nothing', async () => {
      const res = await post('/ranges', { low: 4, high: 1 }).expect(400);
      expect(res.body.message).toBe('low: low must be below high');
      expect(await storedRanges()).toEqual([]);
    });

    it('rejects an edit that breaks it and keeps the stored row', async () => {
      const created = await post('/ranges', { low: 1, high: 4 }).expect(201);
      const { id } = created.body;
      expect(created.body).toEqual({ id, low: 1, high: 4, span: 3 });
      await get(`/ranges/${id}`).expect(200, created.body);
      const stored = await storedRanges();
      expect(stored).toEqual([{ id, low: 1, high: 4, note: null }]);
      await patch(`/ranges/${id}`, { low: 9 }).expect(400);
      expect(await storedRanges()).toEqual(stored);
      await patch(`/ranges/${id}`, { high: 9 }).expect(200, {
        id,
        low: 1,
        high: 9,
        span: 8,
      });
    });
  });

  describe('a resource-level Transactional()', () => {
    it('keeps its timeout on a generated write and stores nothing', async () => {
      await post('/slots', { title: 'Plan' }).expect(500);
      expect(await db.query('SELECT title FROM record_slots')).toEqual([]);
    });

    it('stores nothing when input validation outlasts the timeout', async () => {
      await post('/slots', { title: 'slow' }).expect(500);
      // The handler resumes only after the response.
      await outlast();
      expect(await db.query('SELECT title FROM record_slots')).toEqual([]);
    });

    it('fails at boot when it makes a generated write read-only', () => {
      expect(() =>
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(Identity),
          repository: TypeOrmRepositoryModule,
          resources: [slot({ readOnly: true })],
        }),
      ).toThrow(
        'Slot generated writes cannot commit in a read-only transaction.',
      );
    });

    it('fails at boot when it makes a generated delete read-only', () => {
      const removable = defineResource({
        name: 'Slot',
        entity: SlotEntity,
        owner: false,
        output: z.object({ id: z.uuid(), title: z.string() }),
        decorators: [Transactional({ readOnly: true })],
        operations: { read: true, delete: true },
      });
      expect(() =>
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(Identity),
          repository: TypeOrmRepositoryModule,
          resources: [removable],
        }),
      ).toThrow(
        'Slot generated writes cannot commit in a read-only transaction.',
      );
    });
  });

  it('stops an unguarded action once its client disconnects', async () => {
    const started = new Promise<void>((resolve) => {
      preview.started = resolve;
    });
    const left = new Promise<void>((resolve) => {
      preview.left = resolve;
    });
    // Without a body, the request closes only when its client leaves.
    const abandoned = api()
      .post('/visits/preview?wait=1')
      .auth('user-a', { type: 'bearer' });
    abandoned.end(() => undefined);
    await started;
    abandoned.abort();
    await left;
    // Only the second request may reach its output transform.
    await post('/visits/preview', {}).expect(200, { title: 'Plan' });
    expect(preview.transforms).toBe(1);
  });

  describe('a repository without transactions', () => {
    // A store whose writes could never be rolled back.
    const NoTransactions = {
      name: 'NoTransactions',
      forFeature: (
        entities: Parameters<typeof TypeOrmRepositoryModule.forFeature>[0],
      ) => ({
        ...TypeOrmRepositoryModule.forFeature(entities),
        transactionFactories: undefined,
      }),
    };
    const assemble = (resource: typeof jobs) =>
      RocketsCoreModule.forRoot({
        auth: defineAuthAdapter(Identity),
        repository: NoTransactions,
        resources: [resource],
      });

    it('refuses generated writes and keeps read-only records', () => {
      expect(() => assemble(jobs)).toThrow(
        'Job validates generated writes before they commit, but repository "NoTransactions" provides no transaction factory to roll them back.',
      );
      const readOnly = defineResource({
        name: 'Job',
        entity: JobEntity,
        owner: 'ownerId',
        output: jobOutput,
        operations: { list: true, read: true },
      });
      expect(() => assemble(readOnly)).not.toThrow();
    });
  });
  describe('a mapped class on a store with complete metadata', () => {
    // Holds one stage of a write until the test releases it.
    const hold = { stage: '', enter: () => {}, release: () => {} };
    const pause = async (stage: string): Promise<boolean> => {
      if (stage === hold.stage) {
        const released = new Promise<void>((resolve) => {
          hold.release = resolve;
        });
        hold.enter();
        await released;
      }
      return true;
    };

    @Entity('record_mapped_notes')
    class MappedNote {
      @PrimaryGeneratedColumn('uuid') id!: string;
      @Column({ type: 'varchar' }) title!: string;
      // Makes the repository nest a transaction scope around each update.
      @VersionColumn() version!: number;
      // TypeScript-only: TypeORM neither saves nor loads it.
      note?: string;
      get label(): string {
        return `#${this.title}`;
      }
      // Runs inside `save()`, before its INSERT or UPDATE.
      @BeforeInsert()
      @BeforeUpdate()
      async beforeSave() {
        await pause('save');
      }
    }

    const draft = z.strictObject({ title: z.string() });
    const output = z.strictObject({ id: z.uuid(), title: z.string() });
    const record = (options: {
      readonly output?: z.ZodObject;
      readonly input?: z.ZodObject;
    }) =>
      defineResource({
        name: 'MappedNote',
        entity: MappedNote,
        owner: false,
        output: options.output ?? output,
        operations: {
          read: true,
          create: { input: options.input ?? draft },
          update: { input: (options.input ?? draft).partial() },
        },
      });
    const boot = async (
      resource: RecordResource,
      repository:
        | ReturnType<typeof defineTypeOrmRepository>
        | typeof TypeOrmRepositoryModule,
      others: readonly RecordResource[] = [],
    ) => {
      const imports =
        repository === TypeOrmRepositoryModule
          ? [
              TypeOrmModule.forRoot({
                type: 'sqlite',
                database: ':memory:',
                entities: [MappedNote],
                synchronize: true,
              }),
            ]
          : [];
      const moduleRef = await Test.createTestingModule({
        imports: [
          ...imports,
          MetaModule,
          RocketsCoreModule.forRoot({
            auth: defineAuthAdapter(Identity),
            providers: [Identity],
            repository,
            resources: [resource, ...others],
          }),
        ],
        providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
      }).compile();
      const mapped = moduleRef.createNestApplication();
      try {
        await mapped.init();
      } catch (error) {
        await mapped.close();
        throw error;
      }
      return mapped;
    };
    const typeorm = () =>
      defineTypeOrmRepository({
        type: 'sqlite',
        database: ':memory:',
        synchronize: true,
      });

    it('fails at boot for an input the class does not map', async () => {
      await expect(
        boot(record({ input: draft.extend({ note: z.string() }) }), typeorm()),
      ).rejects.toThrow(
        'MappedNote.create input "note" is not stored by the entity.',
      );
    });

    it('fails at boot for a required output the class cannot supply', async () => {
      await expect(
        boot(
          record({ output: output.extend({ titel: z.string() }) }),
          typeorm(),
        ),
      ).rejects.toThrow(
        'MappedNote output requires "titel", which the entity does not store.',
      );
    });

    it('serves mapped fields, getters and optional extras', async () => {
      const mapped = await boot(
        record({
          output: output.extend({
            label: z.string(),
            note: z.string().optional(),
          }),
        }),
        typeorm(),
      );
      try {
        const server = mapped.getHttpServer();
        const created = await request(server)
          .post('/mapped-notes')
          .auth('user-a', { type: 'bearer' })
          .send({ title: 'Plan' })
          .expect(201);
        const { id } = created.body;
        expect(created.body).toEqual({ id, title: 'Plan', label: '#Plan' });
        await request(server)
          .get(`/mapped-notes/${id}`)
          .auth('user-a', { type: 'bearer' })
          .expect(200, created.body);
      } finally {
        await mapped.close();
      }
    });

    describe('on a shared connection', () => {
      const seen: { request?: object; guarded?: boolean } = {};

      @Injectable()
      class StoreNote {
        constructor(
          @InjectDynamicRepository('mappedNote')
          private readonly rows: RepositoryInterface<MappedNote>,
        ) {}

        async handle({ request: { raw } }: OperationContext) {
          seen.request = Object(raw);
          seen.guarded = holdsWriteGuard(Object(raw));
          await pause('action');
          return this.rows.create(
            { title: 'bad' },
            { ctx: getAppContext(raw) },
          );
        }
      }

      const held = draft.refine(() => pause('input'));
      const notes = defineResource({
        name: 'MappedNote',
        entity: MappedNote,
        owner: false,
        output: output.refine(({ title }) => title !== 'bad'),
        operations: {
          create: { input: held },
          update: { input: held },
          delete: true,
          store: {
            method: 'POST',
            output: output.strip(),
            handler: StoreNote,
          },
        },
        decorators: [Transactional({ timeout: 200 })],
      });
      let mapped: INestApplication;
      beforeAll(async () => {
        mapped = await boot(notes, typeorm());
      });
      afterAll(async () => mapped?.close());
      const send = (method: 'post' | 'patch' | 'delete', path: string) =>
        request(mapped.getHttpServer())
          [method](`/mapped-notes${path}`)
          .auth('user-a', { type: 'bearer' });

      it.each([
        ['post', '', 'input'],
        ['patch', '/kept', 'input'],
        ['post', '', 'save'],
        ['patch', '/kept', 'save'],
        ['post', '/store', 'action'],
      ] as const)(
        'never keeps a row from a timed-out %s %s held in its %s',
        async (method, path, stage) => {
          const rows = mapped.get(DataSource).getRepository(MappedNote);
          const kept = await rows.save({ title: 'kept' });
          const other = await rows.save({ title: 'other' });
          const before = await rows.findBy({ id: kept.id });
          const remove = () => send('delete', `/${other.id}`);
          const entered = new Promise<void>((resolve) => {
            hold.enter = resolve;
          });
          hold.stage = stage;
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          try {
            const answer = send(method, path.replace('kept', kept.id))
              .send({ title: 'bad' })
              .then(({ status }) => status);
            await entered;
            await vi.advanceTimersByTimeAsync(200);
            expect(await answer).toBe(500);
            // The handler still runs, so the guard still holds, even once
            // every default timeout has passed.
            await vi.advanceTimersByTimeAsync(60_000);
            await remove().expect(409);
          } finally {
            vi.useRealTimers();
            hold.stage = '';
            hold.release();
          }
          await vi.waitFor(() => remove().expect(204));
          expect(await rows.find()).toEqual(before);
          await rows.clear();
        },
      );

      describe.each([
        ['Transactional()', {}],
        ['Transactional({ readOnly: true })', { readOnly: true }],
      ] as const)('a GET action with %s', (_label, options) => {
        @Injectable()
        class PeekNotes {
          constructor(
            @InjectDynamicRepository('mappedNote')
            private readonly rows: RepositoryInterface<MappedNote>,
          ) {}

          async handle({ request: { raw } }: OperationContext) {
            await pause('peek');
            const found = await this.rows.find({ ctx: getAppContext(raw) });
            return { count: found.length };
          }
        }

        const peeked = defineResource({
          name: 'PeekNote',
          entity: MappedNote,
          path: 'peek-notes',
          owner: false,
          output: output.refine(({ title }) => title !== 'bad'),
          operations: {
            create: { input: draft },
            delete: true,
            peek: {
              method: 'GET',
              output: z.object({ count: z.number() }),
              handler: PeekNotes,
              decorators: [Transactional(options)],
            },
          },
        });
        let app: INestApplication;
        beforeAll(async () => {
          app = await boot(peeked, typeorm());
        });
        afterAll(async () => app?.close());
        const send = (method: 'get' | 'post' | 'delete', path: string) =>
          request(app.getHttpServer())
            [method](`/peek-notes${path}`)
            .auth('user-a', { type: 'bearer' });

        it('holds the write guard while its transaction is open', async () => {
          const rows = app.get(DataSource).getRepository(MappedNote);
          const kept = await rows.save({ title: 'kept' });
          const entered = new Promise<void>((resolve) => {
            hold.enter = resolve;
          });
          hold.stage = 'peek';
          const peek = send('get', '/peek').then(({ status }) => status);
          try {
            await entered;
            await send('delete', `/${kept.id}`).expect(409);
            await send('post', '').send({ title: 'new' }).expect(409);
            await send('post', '').send({ title: 'bad' }).expect(409);
          } finally {
            hold.stage = '';
            hold.release();
          }
          expect(await peek).toBe(200);
          await send('delete', `/${kept.id}`).expect(204);
          await send('post', '').send({ title: 'bad' }).expect(400);
          const created = await send('post', '')
            .send({ title: 'new' })
            .expect(201);
          expect(await rows.find()).toEqual([
            expect.objectContaining({ id: created.body.id, title: 'new' }),
          ]);
          await rows.clear();
        });
      });

      it('forgets a request once its write settles', async () => {
        await send('post', '/store').expect(200);
        expect(seen.guarded).toBe(true);
        expect(holdsWriteGuard(Object(seen.request))).toBe(false);
        const writes = mapped.get(SharedConnectionWrites, { strict: false });
        expect(writes.pending).toBe(0);
        expect(writes.request).toBeUndefined();
      });
    });

    describe('reads which fields TypeORM saves and loads', () => {
      class Address {
        @Column({ type: 'varchar' }) city!: string;
      }

      @Entity('record_mapped_places')
      class MappedPlace {
        @PrimaryGeneratedColumn('uuid') id!: string;
        @Column({ type: 'varchar' }) name!: string;
        @Column(() => Address) address!: Address;
        @Column({ type: 'varchar', update: false }) code!: string;
        @Column({ type: 'varchar', insert: false, nullable: true })
        audit!: string | null;
        @Column({ type: 'varchar', select: false, default: 's' })
        secret!: string;
        @VersionColumn() version!: number;
      }

      const created = z.strictObject({
        name: z.string(),
        address: z.strictObject({ city: z.string() }),
        code: z.string(),
      });
      const shown = z.strictObject({
        id: z.uuid(),
        name: z.string(),
        address: z.object({ city: z.string() }),
        code: z.string(),
        version: z.number(),
      });
      const place = (options: {
        readonly create?: z.ZodObject;
        readonly update?: z.ZodObject;
        readonly output?: z.ZodObject;
      }) =>
        defineResource({
          name: 'MappedPlace',
          entity: MappedPlace,
          owner: false,
          output: options.output ?? shown,
          operations: {
            read: true,
            create: { input: options.create ?? created },
            update: {
              input: options.update ?? created.omit({ code: true }).partial(),
            },
          },
        });

      it('serves an embedded object and the columns each write saves', async () => {
        const mapped = await boot(place({}), typeorm());
        try {
          const server = mapped.getHttpServer();
          const res = await request(server)
            .post('/mapped-places')
            .auth('user-a', { type: 'bearer' })
            .send({ name: 'Home', address: { city: 'Oslo' }, code: 'H' })
            .expect(201);
          const { id } = res.body;
          await request(server)
            .patch(`/mapped-places/${id}`)
            .auth('user-a', { type: 'bearer' })
            .send({ address: { city: 'Rome' } })
            .expect(200);
          await request(server)
            .get(`/mapped-places/${id}`)
            .auth('user-a', { type: 'bearer' })
            .expect(200, {
              id,
              name: 'Home',
              address: { city: 'Rome' },
              code: 'H',
              version: 2,
            });
        } finally {
          await mapped.close();
        }
      });

      it.each([
        [
          'an embedded leaf as a top-level input',
          place({ create: created.extend({ city: z.string() }) }),
          'MappedPlace.create input "city" is not stored by the entity.',
        ],
        [
          'a column that updates never save',
          place({ update: created.partial() }),
          'MappedPlace.update input "code" is not stored by the entity.',
        ],
        [
          'a column that creates never save',
          place({ create: created.extend({ audit: z.string() }) }),
          'MappedPlace.create input "audit" is not stored by the entity.',
        ],
        [
          'a column reads never load',
          place({ output: shown.extend({ secret: z.string() }) }),
          'MappedPlace output requires "secret", which the entity does not store.',
        ],
        [
          'an embedded leaf as a top-level output',
          place({ output: shown.extend({ city: z.string() }) }),
          'MappedPlace output requires "city", which the entity does not store.',
        ],
      ])('fails at boot for %s', async (_case, resource, message) => {
        await expect(boot(resource, typeorm())).rejects.toThrow(message);
      });

      it('links existing rows through an inverse relation without a cascade', async () => {
        @Entity('record_mapped_parents')
        class MappedParent {
          @PrimaryGeneratedColumn('uuid') id!: string;
          @OneToMany(() => MappedChild, (child) => child.parent)
          children!: MappedChild[];
          @OneToOne(() => MappedChild, (child) => child.guardian)
          ward!: Relation<MappedChild>;
          @ManyToMany(() => MappedChild, (child) => child.friends)
          friends!: MappedChild[];
        }
        @Entity('record_mapped_children')
        class MappedChild {
          @PrimaryGeneratedColumn('uuid') id!: string;
          @ManyToOne(() => MappedParent, (parent) => parent.children)
          parent!: MappedParent;
          @OneToOne(() => MappedParent, (parent) => parent.ward)
          @JoinColumn()
          guardian!: MappedParent;
          @ManyToMany(() => MappedParent, (parent) => parent.friends)
          @JoinTable()
          friends!: MappedParent[];
        }
        const ref = z.strictObject({ id: z.uuid() });
        const links = z
          .strictObject({
            children: z.array(ref),
            ward: ref,
            friends: z.array(ref),
          })
          .partial();
        const parents = defineResource({
          name: 'MappedParent',
          entity: MappedParent,
          owner: false,
          output: ref,
          operations: {
            read: true,
            create: { input: links },
            update: { input: links },
          },
        });
        const children = defineResource({
          name: 'MappedChild',
          entity: MappedChild,
          owner: false,
          output: ref,
          operations: { create: { input: z.strictObject({}) } },
        });
        const mapped = await boot(parents, typeorm(), [children]);
        try {
          const send = async (
            method: 'post' | 'patch',
            path: string,
            body: object,
          ) => {
            const res = await request(mapped.getHttpServer())
              [method](path)
              .auth('user-a', { type: 'bearer' })
              .send(body);
            expect(res.status).toBe(method === 'post' ? 201 : 200);
            return ref.parse(res.body);
          };
          const linked = (id: string) =>
            mapped
              .get(DataSource)
              .getRepository(MappedParent)
              .findOne({
                where: { id },
                relations: { children: true, ward: true, friends: true },
              });
          const link = async () => {
            const child = await send('post', '/mapped-children', {});
            return { children: [child], ward: child, friends: [child] };
          };
          const created = await link();
          const parent = await send('post', '/mapped-parents', created);
          expect(await linked(parent.id)).toEqual({ ...parent, ...created });

          const { id } = await send('post', '/mapped-parents', {});
          const updated = await link();
          await send('patch', `/mapped-parents/${id}`, updated);
          expect(await linked(id)).toEqual({ id, ...updated });
        } finally {
          await mapped.close();
        }
      });

      it('checks the row as saved, not as the write returned it', async () => {
        const trim = {
          to: (value: string) => value.trim(),
          from: (value: string) => value,
        };
        @Entity('record_trimmed_notes')
        class TrimmedNote {
          @PrimaryGeneratedColumn('uuid') id!: string;
          @Column({ type: 'varchar', transformer: trim }) title!: string;
        }
        const notes = defineResource({
          name: 'TrimmedNote',
          entity: TrimmedNote,
          owner: false,
          output: z.strictObject({ id: z.uuid(), title: z.string().min(1) }),
          operations: {
            read: true,
            create: { input: z.strictObject({ title: z.string() }) },
            update: { input: z.strictObject({ title: z.string() }) },
          },
        });
        const mapped = await boot(notes, typeorm());
        try {
          const server = mapped.getHttpServer();
          const rows = () =>
            mapped.get(DataSource).getRepository(TrimmedNote).find();
          const send = (method: 'post' | 'patch', path: string, body: object) =>
            request(server)
              [method](path)
              .auth('user-a', { type: 'bearer' })
              .send(body);

          await send('post', '/trimmed-notes', { title: '   ' }).expect(400);
          expect(await rows()).toEqual([]);

          const created = await send('post', '/trimmed-notes', {
            title: '  Kept  ',
          }).expect(201);
          expect(created.body).toEqual({ id: created.body.id, title: 'Kept' });
          const id = created.body.id;
          await send('patch', `/trimmed-notes/${id}`, { title: '   ' }).expect(
            400,
          );
          expect(await rows()).toEqual([{ id, title: 'Kept' }]);
          await request(server)
            .get(`/trimmed-notes/${id}`)
            .auth('user-a', { type: 'bearer' })
            .expect(200, { id, title: 'Kept' });
        } finally {
          await mapped.close();
        }
      });

      it('stores a key on the row but no link with persistence off', async () => {
        @Entity('record_unlinked_keepers')
        class UnlinkedKeeper {
          @PrimaryGeneratedColumn('uuid') id!: string;
        }
        @Entity('record_unlinked_boxes')
        class UnlinkedBox {
          @PrimaryGeneratedColumn('uuid') id!: string;
          @ManyToOne(() => UnlinkedKeeper, { persistence: false })
          keeper!: UnlinkedKeeper;
          @ManyToMany(() => UnlinkedKeeper, { persistence: false })
          @JoinTable()
          watchers!: UnlinkedKeeper[];
        }
        const ref = z.strictObject({ id: z.uuid() });
        const keepers = defineResource({
          name: 'UnlinkedKeeper',
          entity: UnlinkedKeeper,
          owner: false,
          output: ref,
          operations: { create: { input: z.strictObject({}) } },
        });
        const boxes = (input: z.ZodObject) =>
          defineResource({
            name: 'UnlinkedBox',
            entity: UnlinkedBox,
            owner: false,
            output: ref,
            operations: { create: { input }, update: { input } },
          });

        await expect(
          boot(
            boxes(z.strictObject({ watchers: z.array(ref) }).partial()),
            typeorm(),
            [keepers],
          ),
        ).rejects.toThrow(
          'UnlinkedBox.create input "watchers" is not stored by the entity.',
        );

        const mapped = await boot(
          boxes(z.strictObject({ keeper: ref }).partial()),
          typeorm(),
          [keepers],
        );
        try {
          const server = mapped.getHttpServer();
          const keeper = await request(server)
            .post('/unlinked-keepers')
            .auth('user-a', { type: 'bearer' })
            .send({})
            .expect(201);
          const box = await request(server)
            .post('/unlinked-boxes')
            .auth('user-a', { type: 'bearer' })
            .send({ keeper: { id: keeper.body.id } })
            .expect(201);
          const stored = await mapped
            .get(DataSource)
            .getRepository(UnlinkedBox)
            .findOne({
              where: { id: box.body.id },
              relations: { keeper: true },
            });
          expect(stored?.keeper).toEqual({ id: keeper.body.id });
        } finally {
          await mapped.close();
        }
      });

      it('loads a relation without an FK column only when it is eager', async () => {
        @Entity('record_mapped_owners')
        class MappedOwner {
          @PrimaryGeneratedColumn('uuid') id!: string;
        }
        @Entity('record_mapped_pets')
        class MappedPet {
          @PrimaryGeneratedColumn('uuid') id!: string;
          @ManyToOne(() => MappedOwner) owner!: MappedOwner;
        }
        @Entity('record_mapped_eager_pets')
        class MappedEagerPet {
          @PrimaryGeneratedColumn('uuid') id!: string;
          @ManyToOne(() => MappedOwner, { eager: true }) owner!: MappedOwner;
        }
        const owners = defineResource({
          name: 'MappedOwner',
          entity: MappedOwner,
          owner: false,
          output: z.strictObject({ id: z.uuid() }),
          operations: { read: true },
        });
        const pets = (name: string, entity: typeof MappedPet) =>
          defineResource({
            name,
            entity,
            owner: false,
            output: z.strictObject({
              id: z.uuid(),
              owner: z.object({ id: z.uuid() }),
            }),
            operations: { read: true },
          });
        await expect(
          boot(pets('MappedPet', MappedPet), typeorm(), [owners]),
        ).rejects.toThrow(
          'MappedPet output requires "owner", which the entity does not store.',
        );
        const mapped = await boot(
          pets('MappedEagerPet', MappedEagerPet),
          typeorm(),
          [owners],
        );
        await mapped.close();
      });
    });

    it('keeps booting a store that does not declare complete metadata', async () => {
      const mapped = await boot(
        record({ input: draft.extend({ note: z.string() }) }),
        TypeOrmRepositoryModule,
      );
      await mapped.close();
    });
  });
});
