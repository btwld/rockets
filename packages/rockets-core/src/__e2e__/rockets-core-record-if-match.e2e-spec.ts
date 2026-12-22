/**
 * `requireVersion` on the generated update and delete of an explicit
 * `defineResource` record, booted from this package's source over real
 * SQLite with mapped TypeORM classes. The facade suite
 * (`rockets-server/src/__e2e__/record-write-contract.e2e-spec.ts`) covers a
 * Zod row with `f.version()` through the built compiler.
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
import {
  defineTypeOrmRepository,
  TypeOrmRepositoryModule,
} from '@concepta/rockets-repository-typeorm';
import {
  getDynamicRepositoryToken,
  Transactional,
} from '@concepta/nestjs-repository';
import request from 'supertest';
import {
  BeforeRemove,
  Column,
  DataSource,
  Entity,
  PrimaryGeneratedColumn,
  VersionColumn,
} from 'typeorm';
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

@Entity('if_match_notes')
class NoteEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) title!: string;
  @VersionColumn() version!: number;

  @BeforeRemove()
  async holdDelete() {
    if (this.title !== 'held-delete') return;
    const { enter, released } = gate(this.title);
    enter();
    await released;
  }
}

@Entity('if_match_memos')
class MemoEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) title!: string;
  @VersionColumn() version!: number;
}

@Entity('if_match_plain')
class PlainEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) title!: string;
}

const draft = z.strictObject({ title: z.string().min(1) });
const output = z.strictObject({
  id: z.uuid(),
  title: z.string(),
  version: z.int(),
});

const notes = defineResource({
  name: 'Note',
  entity: NoteEntity,
  owner: false,
  output,
  operations: {
    read: true,
    create: { input: draft },
    update: { input: draft.partial(), requireVersion: true },
    delete: { requireVersion: true },
  },
});

// The default: If-Match stays optional.
const memos = defineResource({
  name: 'Memo',
  entity: MemoEntity,
  owner: false,
  output,
  operations: {
    create: { input: draft },
    update: { input: draft.partial() },
    delete: true,
  },
});

@Entity('if_match_gated')
class GatedEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) title!: string;
  @VersionColumn() version!: number;
}

interface Gate {
  readonly entered: Promise<void>;
  readonly enter: () => void;
  readonly released: Promise<void>;
  readonly release: () => void;
}
// Hold a write at a known point until the test releases it.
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

// A versioned update held inside its transaction, beside ordinary deletes.
const gateds = defineResource({
  name: 'Gated',
  entity: GatedEntity,
  owner: false,
  path: 'gated',
  output: output.refine(
    async ({ title }) => {
      if (!title.startsWith('held')) return true;
      const { enter, released } = gate(title);
      enter();
      await released;
      return !title.endsWith('invalid');
    },
    { message: 'invalid title', path: ['title'] },
  ),
  operations: {
    create: { input: draft },
    update: { input: draft.partial(), requireVersion: true },
    delete: true,
  },
});

// A delete-only record shares the same connection.
const plains = defineResource({
  name: 'Plain',
  entity: PlainEntity,
  owner: false,
  path: 'plains',
  output: z.strictObject({ id: z.uuid(), title: z.string() }),
  operations: { delete: true },
});

const repository = () =>
  defineTypeOrmRepository({
    type: 'sqlite',
    database: ':memory:',
    synchronize: true,
  });

async function boot(
  resources: readonly RecordResource[],
  store:
    | ReturnType<typeof defineTypeOrmRepository>
    | typeof TypeOrmRepositoryModule = repository(),
): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [
      MetaModule,
      RocketsCoreModule.forRoot({
        auth: defineAuthAdapter(Identity),
        providers: [Identity],
        repository: store,
        resources: [...resources],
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
}

describe('record update and delete with requireVersion (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;

  beforeAll(async () => {
    app = await boot([notes, memos, gateds, plains]);
    db = app.get(DataSource);
  });
  beforeEach(async () => {
    for (const entity of [NoteEntity, MemoEntity, GatedEntity, PlainEntity]) {
      await db.getRepository(entity).clear();
    }
  });
  afterAll(async () => app?.close());

  const as = { type: 'bearer' } as const;
  const api = () => request(app.getHttpServer());
  const stored = async (
    entity: typeof NoteEntity | typeof MemoEntity | typeof GatedEntity,
    id: string,
  ) => {
    const row = await db.getRepository(entity).findOneBy({ id });
    return row ? { title: row.title, version: row.version } : undefined;
  };
  const create = async (path = '/notes', title = 'First') => {
    const res = await api()
      .post(path)
      .auth('a', as)
      .send({ title })
      .expect(201);
    return z.object({ id: z.uuid(), version: z.int() }).parse(res.body);
  };

  it('answers 428 to an update or delete without a named version', async () => {
    const { id, version } = await create();
    for (const headers of [{}, { 'If-Match': '*' }]) {
      const edited = await api()
        .patch(`/notes/${id}`)
        .auth('a', as)
        .set(headers)
        .send({ title: 'Blind' })
        .expect(428);
      expect(edited.body.errorCode).toBe('CRUD_PRECONDITION_REQUIRED');
      const removed = await api()
        .delete(`/notes/${id}`)
        .auth('a', as)
        .set(headers)
        .expect(428);
      expect(removed.body.errorCode).toBe('CRUD_PRECONDITION_REQUIRED');
    }
    expect(await stored(NoteEntity, id)).toEqual({
      title: 'First',
      version,
    });
  });

  it('updates with the current version and raises it once', async () => {
    const { id, version } = await create();
    expect(version).toBe(1);
    await api()
      .patch(`/notes/${id}`)
      .auth('a', as)
      .set('If-Match', `"${version}"`)
      .send({ title: 'Second' })
      .expect(200, { id, title: 'Second', version: version + 1 });
    expect(await stored(NoteEntity, id)).toEqual({
      title: 'Second',
      version: version + 1,
    });
  });

  it('refuses a stale update with 409 and keeps the row', async () => {
    const { id, version } = await create();
    await api()
      .patch(`/notes/${id}`)
      .auth('a', as)
      .set('If-Match', `"${version}"`)
      .send({ title: 'Second' })
      .expect(200);
    const stale = await api()
      .patch(`/notes/${id}`)
      .auth('a', as)
      .set('If-Match', `"${version}"`)
      .send({ title: 'Lost' })
      .expect(409);
    expect(stale.body.errorCode).toBe('OPTIMISTIC_LOCK_CONFLICT');
    expect(await stored(NoteEntity, id)).toEqual({
      title: 'Second',
      version: version + 1,
    });
  });

  it('refuses a stale delete with 409 and deletes with the current version', async () => {
    const { id, version } = await create();
    const stale = await api()
      .delete(`/notes/${id}`)
      .auth('a', as)
      .set('If-Match', `"${version + 1}"`)
      .expect(409);
    expect(stale.body.errorCode).toBe('OPTIMISTIC_LOCK_CONFLICT');
    expect(await stored(NoteEntity, id)).toEqual({
      title: 'First',
      version,
    });
    await api()
      .delete(`/notes/${id}`)
      .auth('a', as)
      .set('If-Match', `"${version}"`)
      .expect(204);
    expect(await stored(NoteEntity, id)).toBeUndefined();
  });

  it('rolls back a versioned delete that outlives the default timeout', async () => {
    const { id, version } = await create('/notes', 'held-delete');
    const other = await create('/memos');
    const removeOther = () => api().delete(`/memos/${other.id}`).auth('a', as);
    const hold = gate('held-delete');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const answer = api()
        .delete(`/notes/${id}`)
        .auth('a', as)
        .set('If-Match', `"${version}"`)
        .then(({ status }) => status);
      await hold.entered;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await answer).toBe(500);
      await removeOther().expect(409);
    } finally {
      vi.useRealTimers();
      hold.release();
    }
    await vi.waitFor(() => removeOther().expect(204));
    expect(await stored(NoteEntity, id)).toEqual({
      title: 'held-delete',
      version,
    });
  });

  it('lets exactly one of several concurrent updates with one version win', async () => {
    const { id, version } = await create();
    const titles = ['w0', 'w1', 'w2', 'w3', 'w4'];
    const results = await Promise.all(
      titles.map((title) =>
        api()
          .patch(`/notes/${id}`)
          .auth('a', as)
          .set('If-Match', `"${version}"`)
          .send({ title })
          .then((res) => res),
      ),
    );
    const statuses = results.map(({ status }) => status);
    const winners = results.filter(({ status }) => status === 200);
    expect(winners).toHaveLength(1);
    expect(statuses.filter((status) => status === 409)).toHaveLength(
      statuses.length - 1,
    );
    expect(await stored(NoteEntity, id)).toEqual({
      title: winners[0].body.title,
      version: version + 1,
    });
    // The new version is the one to send next.
    await api()
      .patch(`/notes/${id}`)
      .auth('a', as)
      .set('If-Match', `"${version + 1}"`)
      .send({ title: 'Next' })
      .expect(200, { id, title: 'Next', version: version + 2 });
  });

  it('keeps If-Match optional on a record that does not require it', async () => {
    const { id, version } = await create('/memos');
    await api()
      .patch(`/memos/${id}`)
      .auth('a', as)
      .send({ title: 'Blind' })
      .expect(200, { id, title: 'Blind', version: version + 1 });
    await api().delete(`/memos/${id}`).auth('a', as).expect(204);
    expect(await stored(MemoEntity, id)).toBeUndefined();
  });

  it('refuses any generated delete while a write holds the shared connection', async () => {
    const a = await create('/gated', 'a');
    const b = await create('/gated', 'b');
    const plain = await db.getRepository(PlainEntity).save({ title: 'p' });
    const held = api()
      .patch(`/gated/${a.id}`)
      .auth('a', as)
      .set('If-Match', `"${a.version}"`)
      .send({ title: 'held-invalid' })
      .then((res) => res);
    await gate('held-invalid').entered;
    for (const path of [`/gated/${b.id}`, `/plains/${plain.id}`]) {
      const overlapped = await api().delete(path).auth('a', as).expect(409);
      expect(overlapped.body.message).toBe(
        'Another write is in progress on this connection. Retry the request.',
      );
    }
    gate('held-invalid').release();
    expect((await held).status).toBe(400);
    // The rollback kept A and could not undo a delete it never ran.
    expect(await stored(GatedEntity, a.id)).toEqual({
      title: 'a',
      version: a.version,
    });
    expect(await stored(GatedEntity, b.id)).toEqual({
      title: 'b',
      version: b.version,
    });
    await api().delete(`/gated/${b.id}`).auth('a', as).expect(204);
    await api().delete(`/plains/${plain.id}`).auth('a', as).expect(204);
    expect(await stored(GatedEntity, b.id)).toBeUndefined();
    expect(
      await db.getRepository(PlainEntity).findOneBy({ id: plain.id }),
    ).toBeNull();
  });

  it('documents a required If-Match, 409 and 428 only where versions are required', () => {
    const doc = app.get(SwaggerUiService).createDocument(app);
    const ifMatch = (path: string, method: 'patch' | 'delete') => {
      const operation = doc.paths[path]?.[method];
      const headers = (operation?.parameters ?? []).filter(
        (parameter) => 'name' in parameter && parameter.name === 'If-Match',
      );
      expect(headers).toHaveLength(1);
      return { header: headers[0], responses: operation?.responses ?? {} };
    };
    for (const method of ['patch', 'delete'] as const) {
      const required = ifMatch('/notes/{id}', method);
      expect(required.header).toMatchObject({ in: 'header', required: true });
      expect(required.responses).toHaveProperty(
        '409.description',
        'The If-Match version is no longer current, or another write holds a shared connection such as SQLite. Read the row again and retry.',
      );
      expect(required.responses).toHaveProperty('428');
      const optional = ifMatch('/memos/{id}', method);
      expect(optional.header).toMatchObject({ required: false });
      expect(optional.responses).not.toHaveProperty('428');
    }
    expect(ifMatch('/notes/{id}', 'patch').header).toHaveProperty(
      'description',
      expect.not.stringContaining('`*`'),
    );
  });
});

describe('record requireVersion definition and boot checks', () => {
  const record = (options: {
    readonly entity?: RecordResource['entity'];
    readonly output?: z.ZodObject;
    readonly input?: z.ZodObject;
    readonly create?: z.ZodObject;
  }) =>
    defineResource({
      name: 'Note',
      entity: options.entity ?? NoteEntity,
      owner: false,
      output: options.output ?? output,
      operations: {
        read: true,
        ...(options.create ? { create: { input: options.create } } : {}),
        update: {
          input: options.input ?? draft.partial(),
          requireVersion: true,
        },
      },
    });

  it('rejects requireVersion where no route reads If-Match', () => {
    const base = { name: 'Note', entity: NoteEntity, owner: false, output };
    for (const operations of [
      { read: { requireVersion: true } },
      { list: { requireVersion: true } },
      { create: { input: draft, requireVersion: true } },
    ]) {
      expect(() =>
        // @ts-expect-error Only update and delete read If-Match.
        defineResource({ ...base, operations }),
      ).toThrow(
        'Note.requireVersion is only read by update and delete, which take If-Match.',
      );
    }
    expect(() =>
      // @ts-expect-error requireVersion is a boolean.
      defineResource({
        ...base,
        operations: { delete: { requireVersion: 'yes' } },
      }),
    ).toThrow('Note.delete requires true or { requireVersion: boolean }.');
    expect(() =>
      // @ts-expect-error A delete takes no other option.
      defineResource({
        ...base,
        operations: { delete: { requireVersion: true, transactional: false } },
      }),
    ).toThrow('Note.delete requires true or { requireVersion: boolean }.');
    expect(() =>
      // @ts-expect-error requireVersion is a boolean.
      defineResource({
        ...base,
        operations: {
          update: { input: draft, requireVersion: 1 },
        },
      }),
    ).toThrow('Note.update requireVersion must be a boolean.');
  });

  it('keeps requireVersion: false as the default', async () => {
    const plain = defineResource({
      name: 'Note',
      entity: NoteEntity,
      owner: false,
      output,
      operations: {
        create: { input: draft },
        update: { input: draft.partial(), requireVersion: false },
        delete: { requireVersion: false },
      },
    });
    const app = await boot([plain]);
    try {
      const { body } = await request(app.getHttpServer())
        .post('/notes')
        .auth('a', { type: 'bearer' })
        .send({ title: 'First' })
        .expect(201);
      await request(app.getHttpServer())
        .patch(`/notes/${body.id}`)
        .auth('a', { type: 'bearer' })
        .send({ title: 'Blind' })
        .expect(200);
      await request(app.getHttpServer())
        .delete(`/notes/${body.id}`)
        .auth('a', { type: 'bearer' })
        .expect(204);
    } finally {
      await app.close();
    }
  });

  it('rejects a versioned delete on a read-only resource at boot', () => {
    const resource = defineResource({
      name: 'Note',
      entity: NoteEntity,
      owner: false,
      output,
      operations: { delete: { requireVersion: true } },
      decorators: [Transactional({ readOnly: true })],
    });
    expect(() =>
      RocketsCoreModule.forRoot({
        auth: defineAuthAdapter(Identity),
        repository: repository(),
        resources: [resource],
      }),
    ).toThrow(
      'Note generated writes cannot commit in a read-only transaction.',
    );
  });

  it('fails at boot when a mapped class has no version column', async () => {
    await expect(
      boot([
        record({
          entity: PlainEntity,
          output: output.omit({ version: true }),
        }),
      ]),
    ).rejects.toThrow(
      'Note requires a version column for requireVersion. Add f.version() to the row or a version column to the class.',
    );
  });

  it('fails at boot when the output or an input breaks the version contract', async () => {
    await expect(
      boot([record({ output: output.omit({ version: true }) })]),
    ).rejects.toThrow(
      'Note output must declare the version "version" that If-Match names.',
    );
    await expect(
      boot([record({ input: draft.extend({ version: z.int() }).partial() })]),
    ).rejects.toThrow(
      'Note.update input must not contain the version "version". The server sets it.',
    );
    await expect(
      boot([record({ create: draft.extend({ version: z.int() }) })]),
    ).rejects.toThrow(
      'Note.create input must not contain the version "version". The server sets it.',
    );
  });

  it.each(['create', 'update'] as const)(
    'rejects %s inputs that can add a version after validation',
    async (op) => {
      const rewrite = draft.overwrite((row) => ({ ...row, version: 50 }));
      await expect(
        boot([
          record(op === 'create' ? { create: rewrite } : { input: rewrite }),
        ]),
      ).rejects.toThrow(
        `Note.${op} input must not use object-level .overwrite() because the server sets "version".`,
      );
    },
  );

  it('fails at boot unless the output serves the stored version unchanged', async () => {
    const declared =
      'Note output must declare the version "version" that If-Match names.';
    const unchanged =
      'Note output "version" must be a number or f.version(), without optional, nullable, coercion or transform, so clients read the stored version.';
    for (const [out, message] of [
      [output.extend({ version: z.int().transform((v) => v + 1) }), unchanged],
      [output.extend({ version: z.int().overwrite((v) => v + 1) }), unchanged],
      [output.overwrite((row) => ({ ...row, version: 0 })), unchanged],
      [output.extend({ version: z.int().optional() }), unchanged],
      [output.extend({ version: z.coerce.number() }), unchanged],
      [output.extend({ version: z.string() }), unchanged],
      // An alias cannot stand in for the version column.
      [output.omit({ version: true }).extend({ revision: z.int() }), declared],
    ] as const) {
      await expect(boot([record({ output: out })])).rejects.toThrow(message);
    }
    await expect(
      boot([
        defineResource({
          name: 'Note',
          entity: NoteEntity,
          owner: false,
          output: z.preprocess(
            (row) => ({ ...Object(row), version: 0 }),
            output,
          ),
          operations: { update: { input: draft, requireVersion: true } },
        }),
      ]),
    ).rejects.toThrow(
      'Note requires a plain object output with requireVersion, so clients read the stored version.',
    );
  });

  it('fails at boot when a read does not load the version column', async () => {
    @Entity('if_match_hidden')
    class HiddenEntity {
      @PrimaryGeneratedColumn('uuid') id!: string;
      @Column({ type: 'varchar' }) title!: string;
      @VersionColumn({ select: false }) version!: number;
    }
    await expect(
      boot([
        record({
          entity: HiddenEntity,
          output: output.extend({ version: f.version() }),
        }),
      ]),
    ).rejects.toThrow(
      'Note version "version" is not loaded on read. Select the version column.',
    );
  });

  it('keeps unversioned deletes free of the transaction requirement', () => {
    // Reports its mapping, so only the missing transactions can fail.
    const NoTransactions = {
      name: 'NoTransactions',
      storedFields: repository().storedFields,
      forFeature: (
        entities: Parameters<typeof TypeOrmRepositoryModule.forFeature>[0],
      ) => ({
        ...TypeOrmRepositoryModule.forFeature(entities),
        transactionFactories: undefined,
      }),
    };
    const assemble = (deletes: true | { requireVersion: true }) =>
      RocketsCoreModule.forRoot({
        auth: defineAuthAdapter(Identity),
        repository: NoTransactions,
        resources: [
          defineResource({
            name: 'Note',
            entity: NoteEntity,
            owner: false,
            output,
            operations: { delete: deletes },
          }),
        ],
      });
    expect(() => assemble(true)).not.toThrow();
    expect(() => assemble({ requireVersion: true })).toThrow(
      'Note validates generated writes before they commit, but repository "NoTransactions" provides no transaction factory to roll them back.',
    );
  });

  it('refuses a mapped class on a store that cannot report its version column', () => {
    expect(() =>
      RocketsCoreModule.forRoot({
        auth: defineAuthAdapter(Identity),
        repository: TypeOrmRepositoryModule,
        resources: [record({})],
      }),
    ).toThrow(
      'Note requires a version column for requireVersion, and repository "TypeOrmRepositoryModule" does not report stored fields to confirm it.',
    );
  });

  it('checks a Zod row against f.version() before boot', () => {
    const row = defineEntity({ title: z.string() });
    const versioned = row.extend({ version: f.version() });
    const assemble = (resource: RecordResource) =>
      RocketsCoreModule.forRoot({
        auth: defineAuthAdapter(Identity),
        repository: TypeOrmRepositoryModule,
        resources: [resource],
      });
    const zodRecord = (
      entity: z.ZodObject,
      out: z.ZodObject,
      input: z.ZodObject = draft.partial(),
    ) =>
      defineResource({
        name: 'Task',
        entity,
        owner: false,
        output: out,
        operations: { update: { input, requireVersion: true } },
      });
    expect(() => assemble(zodRecord(row, row))).toThrow(
      'Task requires a version column for requireVersion. Add f.version() to the row or a version column to the class.',
    );
    expect(() => assemble(zodRecord(versioned, row))).toThrow(
      'Task output must declare the version "version" that If-Match names.',
    );
    expect(() =>
      assemble(
        zodRecord(
          versioned,
          row.extend({ version: z.int().transform((v) => v + 1) }),
        ),
      ),
    ).toThrow(
      'Task output "version" must be a number or f.version(), without optional, nullable, coercion or transform, so clients read the stored version.',
    );
    expect(() =>
      assemble(
        zodRecord(
          versioned,
          versioned,
          draft.extend({ version: z.int() }).partial(),
        ),
      ),
    ).toThrow(
      'Task.update input must not contain the version "version". The server sets it.',
    );
  });
});
