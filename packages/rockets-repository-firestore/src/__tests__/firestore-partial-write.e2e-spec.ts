import { afterEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { Timestamp } from 'firebase-admin/firestore';
import { AppContextHost, RuntimeException } from '@concepta/nestjs-core';
import {
  getDynamicRepositoryToken,
  RowScopeOperation,
  Where,
  type RepositoryInterface,
  type RowScopeInterface,
  type RowScopeQueryParams,
  type RowScopeWriteParams,
  type WhereClause,
} from '@concepta/nestjs-repository';
import { Injectable, Module, type PlainLiteralObject } from '@nestjs/common';

import { InMemoryFirestoreBackend } from '../backends/in-memory-firestore.backend';
import type { FirestoreBackend } from '../interfaces/firestore-backend.interface';
import { firestoreIncrement } from '../interfaces/firestore-write.interface';
import { FirestoreInvalidPreconditionException } from '../exceptions/firestore-invalid-precondition.exception';
import { FirestorePreconditionFailedException } from '../exceptions/firestore-precondition-failed.exception';
import {
  FirestoreRepository,
  isFirestoreRepository,
} from '../repository/firestore-repository';
import { defineFirestoreEntity } from '../repository/firestore-entity-columns';
import { firestoreRepositories } from '../__fixtures__/firestore-repositories.fixture';

class NoteEntity {
  id!: string;
  title!: string;
  body!: string;
  profile?: { name?: string; bio?: string };
  stats?: { n?: number; name?: string };
  count?: number;
  'stats.n'?: number;
  'id.label'?: string;
  at?: Timestamp;
  dateRemoved!: Date | null;
}
defineFirestoreEntity(NoteEntity, {
  columns: [
    'id',
    'title',
    'body',
    'profile',
    'stats',
    'count',
    'stats.n',
    'id.label',
    'at',
    'dateRemoved',
  ],
  softDeleteField: 'dateRemoved',
});

class SluggedEntity {
  id!: string;
  slug!: string;
  title!: string;
  dateRemoved!: Date | null;
}
defineFirestoreEntity(SluggedEntity, {
  columns: ['id', 'slug', 'title', 'dateRemoved'],
  softDeleteField: 'dateRemoved',
});

/** A domain exception, so the repository rethrows it as is. */
class RowScopeDeniedError extends RuntimeException {}

/**
 * Records every write it scopes, stamps `body`, and denies a `Denied` title.
 */
@Injectable()
class StampingRowScope implements RowScopeInterface {
  readonly writes: RowScopeWriteParams[] = [];

  scopeQuery<Options extends { where?: WhereClause }>(
    params: RowScopeQueryParams<Options>,
  ): Options {
    return params.options;
  }

  scopeWrite<Value extends PlainLiteralObject>(
    params: RowScopeWriteParams<Value>,
  ): Value {
    this.writes.push(params);
    if (params.value.title === 'Denied') {
      throw new RowScopeDeniedError({ message: 'row scope denied' });
    }
    return { ...params.value, body: 'Scoped' };
  }
}

/**
 * The repository's increment patch, typed as the entity's update payload:
 * the sentinel stands in for the number it adds.
 */
function incrementBy(delta: number): number {
  return firestoreIncrement(delta) as unknown as number;
}

const COLLECTION = 'partial-notes';

@Module({ providers: [StampingRowScope], exports: [StampingRowScope] })
class StampingRowScopeModule {}

/**
 * `scoped` registers `StampingRowScope` on the note repository, the way
 * an app declares a row scope: on the entity row, resolved by forRoot.
 */
async function setup(options: { readonly scoped?: boolean } = {}) {
  const backend = new InMemoryFirestoreBackend();
  const moduleRef = await Test.createTestingModule({
    imports: [
      ...firestoreRepositories(
        [
          {
            key: 'note',
            entity: NoteEntity,
            collection: COLLECTION,
            softDeleteField: 'dateRemoved',
            ...(options.scoped
              ? {
                  rowScope: {
                    access: 'scoped' as const,
                    resolver: StampingRowScope,
                  },
                }
              : {}),
          },
          {
            key: 'slugged',
            entity: SluggedEntity,
            collection: 'partial-slugged',
            softDeleteField: 'dateRemoved',
            uniqueDocumentIdField: 'slug',
          },
        ],
        { backend },
        options.scoped ? [StampingRowScopeModule] : [],
      ),
    ],
  }).compile();
  const repo = moduleRef.get<RepositoryInterface<NoteEntity>>(
    getDynamicRepositoryToken('note'),
  );
  if (!isFirestoreRepository<NoteEntity>(repo)) {
    throw new Error('expected FirestoreRepository');
  }
  await repo.create({
    id: 'n1',
    title: 'Title',
    body: 'Body',
    profile: { name: 'Ada', bio: 'Engineer' },
    stats: { n: 8, name: 'A' },
    count: 5,
  });
  const read = async (): Promise<NoteEntity> => {
    const row = await repo.findOne({
      where: Where.eq('id', 'n1'),
      withDeleted: true,
    });
    if (row === null) throw new Error('n1 missing');
    return row;
  };
  const slugged = moduleRef.get<RepositoryInterface<SluggedEntity>>(
    getDynamicRepositoryToken('slugged'),
  );
  return {
    backend,
    repo: repo as FirestoreRepository<NoteEntity>,
    slugged,
    read,
    moduleRef,
  };
}

describe('Firestore partial writes (e2e)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps both edits when two stale readers update different fields', async () => {
    const { backend, repo, read } = await setup();
    const first = await read();
    const second = await read();

    await repo.update(first, { title: 'First' });
    const returned = await repo.update(second, { body: 'Second' });

    expect(await backend.get(COLLECTION, 'n1')).toMatchObject({
      title: 'First',
      body: 'Second',
    });
    // The returned entity is the caller's entity plus its own patch — no
    // read-back, so the other writer's title is not reflected.
    expect(returned).toMatchObject({ title: 'Title', body: 'Second' });
  });

  it('deep-merges nested fields edited by two stale readers', async () => {
    const { backend, repo, read } = await setup();
    const first = await read();
    const second = await read();

    await repo.update(first, { profile: { name: 'Grace' } });
    const returned = await repo.update(second, { profile: { bio: 'Admiral' } });

    expect((await backend.get(COLLECTION, 'n1'))?.profile).toEqual({
      name: 'Grace',
      bio: 'Admiral',
    });
    expect(returned.profile).toEqual({ name: 'Ada', bio: 'Admiral' });
  });

  it('fails instead of recreating a concurrently removed document', async () => {
    const { backend, repo, read } = await setup();
    const stale = await read();
    await backend.delete(COLLECTION, 'n1');

    await expect(repo.update(stale, { title: 'Ghost' })).rejects.toBeInstanceOf(
      FirestorePreconditionFailedException,
    );
    await expect(repo.softDelete(stale)).rejects.toBeInstanceOf(
      FirestorePreconditionFailedException,
    );
    await expect(
      repo.restore({ ...stale, dateRemoved: new Date() }),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
    expect(await backend.get(COLLECTION, 'n1')).toBeNull();
  });

  it('soft delete and restore write only the marker', async () => {
    const { backend, repo, read } = await setup();
    const stale = await read();
    await repo.update(await read(), { title: 'Edited' });

    const removed = await repo.softDelete(stale);
    expect(removed.dateRemoved).toBeInstanceOf(Date);
    expect(removed.title).toBe('Title');
    expect(await backend.get(COLLECTION, 'n1')).toMatchObject({
      title: 'Edited',
      dateRemoved: expect.any(Date),
    });
    await expect(repo.find()).resolves.toEqual([]);

    // A soft-deleted row refuses repository writes, so a concurrent
    // writer edits the stored document directly.
    await backend.set(COLLECTION, 'n1', { body: 'Edited too' }, true);
    const restored = await repo.restore(removed);
    expect(restored).toMatchObject({ title: 'Title', dateRemoved: null });
    expect(await backend.get(COLLECTION, 'n1')).toMatchObject({
      title: 'Edited',
      body: 'Edited too',
      dateRemoved: null,
    });
    await expect(repo.find()).resolves.toHaveLength(1);
  });

  it('returns the patched entity inside a transaction without reading after a write', async () => {
    const { backend, repo, read } = await setup();

    const [updated, again, removed] = await repo.transaction(async () => {
      const row = await read();
      const one = await repo.update(row, { title: 'One' });
      // A second write after the first: any read-back would throw
      // FIRESTORE_TRANSACTION_READ_AFTER_WRITE.
      const two = await repo.update(one, { profile: { bio: 'Two' } });
      const three = await repo.softDelete(two);
      return [one, two, three] as const;
    });

    expect(updated).toMatchObject({ title: 'One', body: 'Body' });
    expect(again).toMatchObject({
      title: 'One',
      profile: { name: 'Ada', bio: 'Two' },
    });
    expect(removed.dateRemoved).toBeInstanceOf(Date);
    expect(await backend.get(COLLECTION, 'n1')).toMatchObject({
      title: 'One',
      profile: { name: 'Ada', bio: 'Two' },
      dateRemoved: expect.any(Date),
    });
  });

  it('compares lastUpdateTime to the nanosecond', async () => {
    const now = new Date('2026-01-02T03:04:05.006Z');
    vi.useFakeTimers({ toFake: ['Date'], now });
    const { repo, read } = await setup();
    // Same millisecond as the create: the backend issues the next
    // microsecond, as Firestore gives every write a distinct update time.
    await repo.update(await read(), { title: 'Second write' });
    const seconds = Math.floor(now.getTime() / 1000);
    const current = { seconds, nanoseconds: 6_001_000 };

    // A Date cannot express the sub-millisecond part, so it is stale.
    await expect(
      repo.updateWithPrecondition(
        await read(),
        { title: 'Date' },
        { precondition: { lastUpdateTime: now } },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
    await expect(
      repo.updateWithPrecondition(
        await read(),
        { title: 'Off by one' },
        {
          precondition: {
            lastUpdateTime: { seconds, nanoseconds: 6_000_999 },
          },
        },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);

    await repo.updateWithPrecondition(
      await read(),
      { title: 'Exact' },
      { precondition: { lastUpdateTime: current } },
    );
    expect((await read()).title).toBe('Exact');

    // The successful write moved the update time on: the same value is stale.
    await expect(
      repo.updateWithPrecondition(
        await read(),
        { title: 'Replay' },
        { precondition: { lastUpdateTime: current } },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
  });

  it('still accepts a millisecond Date that matches exactly', async () => {
    const now = new Date('2026-01-02T03:04:05.006Z');
    vi.useFakeTimers({ toFake: ['Date'], now });
    const { repo, read } = await setup();

    await repo.updateWithPrecondition(
      await read(),
      { title: 'Date CAS' },
      { precondition: { lastUpdateTime: now } },
    );
    expect((await read()).title).toBe('Date CAS');
  });

  it('rejects a malformed timestamp', async () => {
    const { repo, read } = await setup();
    await expect(
      repo.updateWithPrecondition(
        await read(),
        { title: 'Bad' },
        {
          precondition: {
            lastUpdateTime: { seconds: 1, nanoseconds: 1_000_000_000 },
          },
        },
      ),
    ).rejects.toBeInstanceOf(FirestoreInvalidPreconditionException);
  });

  // Review findings on #145, one block each.

  it('treats an empty precondition as exists: true, also inside a transaction', async () => {
    const { backend, repo, read } = await setup();
    const stale = await read();
    await backend.create(COLLECTION, 'other', { id: 'other', title: 'Before' });
    await backend.delete(COLLECTION, 'n1');

    await expect(
      repo.updateWithPrecondition(
        stale,
        { title: 'Ghost' },
        { precondition: {} },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
    expect(await backend.get(COLLECTION, 'n1')).toBeNull();

    // The other write in the same transaction is rolled back.
    await expect(
      repo.transaction(async () => {
        await repo.update({ id: 'other', dateRemoved: null } as NoteEntity, {
          title: 'After',
        });
        await repo.updateWithPrecondition(
          stale,
          { title: 'Ghost' },
          { precondition: {} },
        );
      }),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
    expect(await backend.get(COLLECTION, 'n1')).toBeNull();
    expect(await backend.get(COLLECTION, 'other')).toMatchObject({
      title: 'Before',
    });
  });

  it('increments a dotted field path inside its map, like Admin update()', async () => {
    const { backend, repo, read } = await setup();

    await repo.increment(
      await read(),
      'stats.n' as keyof NoteEntity & string,
      2,
    );

    const stored = await backend.get(COLLECTION, 'n1');
    expect(stored?.stats).toEqual({ n: 10, name: 'A' });
    expect(stored).not.toHaveProperty(['stats.n']);
  });

  it('writes only effective fields, never id, and keeps the resolved id on the return value', async () => {
    const { backend, repo, slugged, read } = await setup();

    // A patch the hooks left empty still requires the document.
    const unchanged = await repo.update(await read(), {});
    expect(unchanged).toMatchObject({ id: 'n1', title: 'Title' });
    const stale = await read();
    await backend.delete(COLLECTION, 'n1');
    await expect(repo.update(stale, {})).rejects.toBeInstanceOf(
      FirestorePreconditionFailedException,
    );

    // The id derived from `uniqueDocumentIdField` survives soft delete.
    const created = await slugged.create({ slug: 'abc', title: 'Slug' });
    const removed = await slugged.softDelete({
      slug: 'abc',
      title: 'Slug',
      dateRemoved: null,
    } as SluggedEntity);
    expect(removed.id).toBe(created.id);
    expect(removed.dateRemoved).toBeInstanceOf(Date);
  });

  it('skips omitted nested leaves but replaces a field with an explicit empty map', async () => {
    const { backend, repo, read } = await setup();

    const returned = await repo.update(await read(), {
      stats: { n: undefined, name: 'B' },
    });
    expect((await backend.get(COLLECTION, 'n1'))?.stats).toEqual({
      n: 8,
      name: 'B',
    });
    expect(returned.stats).toEqual({ n: 8, name: 'B' });

    await repo.update(await read(), { profile: {} });
    expect((await backend.get(COLLECTION, 'n1'))?.profile).toEqual({});
  });

  it('advances the version after an in-place edit to a loaded profile', async () => {
    const now = new Date('2026-01-02T03:04:05.006Z');
    vi.useFakeTimers({ toFake: ['Date'], now });
    const { repo, read } = await setup();
    const note = await read();
    if (!note.profile) throw new Error('missing profile');
    note.profile.name = 'Grace';
    const options = { precondition: { lastUpdateTime: now } };

    expect((await read()).profile?.name).toBe('Ada');
    await repo.updateWithPrecondition(note, { profile: note.profile }, options);
    await expect(
      repo.updateWithPrecondition(note, { title: 'Stale' }, options),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
    expect((await read()).profile?.name).toBe('Grace');
  });

  it('owns values supplied to batch creates and conditional writes', async () => {
    const backend = new InMemoryFirestoreBackend();
    const at = new Timestamp(123, 456_000);
    const date = new Date(123);
    const bytes = Buffer.from([1]);
    const view = new Uint8Array([3]);
    const data = { at, date, bytes, view };
    await backend.writeBatch([
      { op: 'create', collection: COLLECTION, id: 'n1', data },
    ]);
    const items = [{ n: 1 }];
    await backend.set(COLLECTION, 'n1', { items }, true, { exists: true });
    date.setTime(456);
    bytes[0] = 2;
    view[0] = 4;
    items[0].n = 2;

    const stored = await backend.get(COLLECTION, 'n1');
    expect(stored?.at).toBeInstanceOf(Timestamp);
    expect(stored).toMatchObject({
      at,
      date: new Date(123),
      bytes: Buffer.from([1]),
      view: new Uint8Array([3]),
      items: [{ n: 1 }],
    });
  });

  it('isolates direct and query results even when a transaction rolls back', async () => {
    const backend = new InMemoryFirestoreBackend();
    const query = { branch: { filters: [], postFilters: [] } };
    const items = [{ n: 1 }];
    function append(value: unknown, n: number) {
      if (!Array.isArray(value)) throw new Error('expected items');
      value.push({ n });
    }
    await backend.create(COLLECTION, 'n1', { items });
    items[0].n = 2;
    const [row] = await backend.queryBranch(COLLECTION, query);
    expect(row.items).toEqual([{ n: 1 }]);
    append(row.items, 3);

    await expect(
      backend.runTransaction(async (tx) => {
        const direct = await tx.get(COLLECTION, 'n1');
        const [found] = await tx.queryBranch(COLLECTION, query);
        expect(direct?.items).toEqual([{ n: 1 }]);
        append(found.items, 4);
        expect(direct?.items).toEqual([{ n: 1 }]);
        append(direct?.items, 5);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect((await backend.get(COLLECTION, 'n1'))?.items).toEqual([{ n: 1 }]);
  });

  it('preserves a version for equal arrays and advances it when a nested map becomes a scalar', async () => {
    const now = new Date('2026-01-02T03:04:05.006Z');
    vi.useFakeTimers({ toFake: ['Date'], now });
    const backend = new InMemoryFirestoreBackend();
    const condition = { lastUpdateTime: now };
    await backend.create(COLLECTION, 'n1', { items: [{ n: 1 }] });
    await backend.set(COLLECTION, 'n1', { items: [{ n: 1 }] }, true, condition);
    await backend.set(COLLECTION, 'n1', { items: [1] }, true, condition);
    await expect(
      backend.set(COLLECTION, 'n1', { items: [] }, true, condition),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
    expect((await backend.get(COLLECTION, 'n1'))?.items).toEqual([1]);
  });

  it('rejects invalid conditional sets without changing the document', async () => {
    const backend = new InMemoryFirestoreBackend();
    await backend.create(COLLECTION, 'n1', { title: 'Original' });
    const change = { title: 'Changed' };
    await expect(
      backend.set(COLLECTION, 'n1', change, true, { exists: false }),
    ).rejects.toBeInstanceOf(FirestoreInvalidPreconditionException);
    await expect(
      backend.set(COLLECTION, 'n1', change, false, { exists: true }),
    ).rejects.toBeInstanceOf(FirestoreInvalidPreconditionException);
    expect((await backend.get(COLLECTION, 'n1'))?.title).toBe('Original');
  });

  it('keeps the update time across a no-op write, ordinary and transactional', async () => {
    const now = new Date('2026-01-02T03:04:05.006Z');
    vi.useFakeTimers({ toFake: ['Date'], now });
    const { repo, read } = await setup();
    const created = {
      seconds: Math.floor(now.getTime() / 1000),
      nanoseconds: 6_000_000,
    };

    await repo.update(await read(), { title: 'Title' });
    await repo.transaction(async () => {
      await repo.update(await read(), { title: 'Title' });
    });

    await repo.updateWithPrecondition(
      await read(),
      { title: 'Changed' },
      { precondition: { lastUpdateTime: created } },
    );
    await expect(
      repo.updateWithPrecondition(
        await read(),
        { title: 'Again' },
        { precondition: { lastUpdateTime: created } },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
  });

  it('returns the incremented number, not the sentinel, inside a transaction', async () => {
    const { backend, repo, read } = await setup();

    const returned = await repo.transaction(async () =>
      repo.update(await read(), { count: incrementBy(3) }),
    );

    expect(returned.count).toBe(8);
    expect((await backend.get(COLLECTION, 'n1'))?.count).toBe(8);
  });

  it('keeps top-level handling for create, replace and batch create', async () => {
    const backend = new InMemoryFirestoreBackend();
    const nested = { stats: { n: firestoreIncrement(3) } };

    await backend.create('raw', 'created', {
      ...nested,
      top: firestoreIncrement(2),
    });
    await backend.set('raw', 'replaced', nested, false);
    await backend.writeBatch([
      { op: 'create', collection: 'raw', id: 'batched', data: nested },
    ]);

    // Only top-level sentinels are applied; a nested one is stored as given,
    // as the Admin backend's top-level serialisation stores it.
    expect(await backend.get('raw', 'created')).toEqual({
      id: 'created',
      stats: { n: { __firestoreIncrement: 3 } },
      top: 2,
    });
    for (const id of ['replaced', 'batched']) {
      expect((await backend.get('raw', id))?.stats).toEqual({
        n: { __firestoreIncrement: 3 },
      });
    }
  });

  it('rejects a malformed timestamp before checking existence', async () => {
    const backend: FirestoreBackend = new InMemoryFirestoreBackend();
    const malformed = [
      { seconds: 253_402_300_800, nanoseconds: 0 },
      { seconds: 1.5, nanoseconds: 0 },
      { seconds: 1, nanoseconds: -1 },
      new Date(Date.UTC(10_000, 0, 1)),
    ];
    for (const lastUpdateTime of malformed) {
      await expect(
        backend.set('raw', 'missing', { a: 1 }, true, { lastUpdateTime }),
      ).rejects.toBeInstanceOf(FirestoreInvalidPreconditionException);
    }
  });

  // Second review of #145.

  it('A: keeps top-level keys literal in a patch, while increment takes a path', async () => {
    const { backend, repo } = await setup();
    const dual = await repo.create({
      id: 'dual',
      title: 'Dual',
      body: 'Body',
      stats: { n: 8 },
      'stats.n': 1,
    });

    await repo.update(dual, { 'stats.n': 2, 'id.label': 'label' });
    expect(await backend.get(COLLECTION, 'dual')).toMatchObject({
      id: 'dual',
      stats: { n: 8 },
      'stats.n': 2,
      'id.label': 'label',
    });

    await repo.increment(dual, 'stats.n', 2);
    expect(await backend.get(COLLECTION, 'dual')).toMatchObject({
      stats: { n: 10 },
      'stats.n': 2,
    });
  });

  it('B: an upsert merges nested maps instead of replacing them', async () => {
    const { backend, repo } = await setup();

    await repo.upsert({ id: 'n1', profile: { name: 'Grace' } });

    expect((await backend.get(COLLECTION, 'n1'))?.profile).toEqual({
      name: 'Grace',
      bio: 'Engineer',
    });
  });

  it('C: an empty patch stays a conditional write, after a write and with an exact time', async () => {
    const now = new Date('2026-01-02T03:04:05.006Z');
    vi.useFakeTimers({ toFake: ['Date'], now });
    const { backend, repo, read } = await setup();
    const created = {
      seconds: Math.floor(now.getTime() / 1000),
      nanoseconds: 6_000_000,
    };
    await backend.create(COLLECTION, 'other', { id: 'other', title: 'Before' });

    await repo.transaction(async () => {
      const row = await read();
      await repo.update({ id: 'other', dateRemoved: null } as NoteEntity, {
        title: 'After',
      });
      await repo.update(row, {});
    });
    expect(await backend.get(COLLECTION, 'other')).toMatchObject({
      title: 'After',
    });

    // The no-op kept the version, so the creation time is still exact.
    const kept = await repo.updateWithPrecondition(
      await read(),
      {},
      { precondition: { lastUpdateTime: created } },
    );
    expect(kept).toMatchObject({ id: 'n1', title: 'Title' });
    await expect(
      repo.updateWithPrecondition(
        await read(),
        {},
        {
          precondition: {
            lastUpdateTime: { ...created, nanoseconds: 5_999_000 },
          },
        },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
  });

  it('D: a sub-millisecond change to a stored Timestamp moves the update time', async () => {
    const now = new Date('2026-01-02T03:04:05.006Z');
    vi.useFakeTimers({ toFake: ['Date'], now });
    const { repo, read } = await setup();
    const seconds = Math.floor(now.getTime() / 1000);
    await repo.update(await read(), { at: new Timestamp(seconds, 1_000) });
    // The update above was the second write in this millisecond.
    const token = { seconds, nanoseconds: 6_001_000 };

    await repo.update(await read(), { at: new Timestamp(seconds, 2_000) });

    await expect(
      repo.updateWithPrecondition(
        await read(),
        { title: 'Stale' },
        { precondition: { lastUpdateTime: token } },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
  });

  it('runs the row scope once on a conditional update and keeps its precondition', async () => {
    const { backend, repo, read, moduleRef } = await setup({ scoped: true });
    const scope = moduleRef.get(StampingRowScope);
    // Forget the setup fixture's create; this test is about updates.
    scope.writes.length = 0;
    const ctx = AppContextHost.from();

    await repo.updateWithPrecondition(
      await read(),
      { title: 'Allowed' },
      { precondition: { exists: true }, ctx },
    );
    expect(scope.writes.map((write) => write.operation)).toEqual([
      RowScopeOperation.UPDATE,
    ]);
    expect(await read()).toMatchObject({ title: 'Allowed', body: 'Scoped' });

    // Denied: nothing is written.
    const before = await backend.get(COLLECTION, 'n1');
    await expect(
      repo.updateWithPrecondition(
        await read(),
        { title: 'Denied' },
        { precondition: { exists: true }, ctx },
      ),
    ).rejects.toBeInstanceOf(RowScopeDeniedError);
    expect(await backend.get(COLLECTION, 'n1')).toEqual(before);

    // Allowed by the scope, refused by the precondition it forwarded.
    await expect(
      repo.updateWithPrecondition(
        await read(),
        { title: 'Stale' },
        {
          precondition: { lastUpdateTime: { seconds: 1, nanoseconds: 0 } },
          ctx,
        },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
    expect(await backend.get(COLLECTION, 'n1')).toEqual(before);
    expect(scope.writes).toHaveLength(3);
    // Each write reached the scope with the caller's context.
    for (const write of scope.writes) expect(write.ctx).toBe(ctx);
  });
});
