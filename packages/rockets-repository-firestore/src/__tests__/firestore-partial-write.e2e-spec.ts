import { afterEach, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import {
  getDynamicRepositoryToken,
  Where,
  type RepositoryInterface,
} from '@concepta/nestjs-repository';

import { InMemoryFirestoreBackend } from '../backends/in-memory-firestore.backend';
import { FirestoreInvalidPreconditionException } from '../exceptions/firestore-invalid-precondition.exception';
import { FirestorePreconditionFailedException } from '../exceptions/firestore-precondition-failed.exception';
import { FirestoreRepositoryModule } from '../firestore-repository.module';
import {
  FirestoreRepository,
  isFirestoreRepository,
} from '../repository/firestore-repository';

class NoteEntity {
  id!: string;
  title!: string;
  body!: string;
  profile?: { name?: string; bio?: string };
  dateRemoved!: Date | null;
}

const COLLECTION = 'partial-notes';

async function setup() {
  const backend = new InMemoryFirestoreBackend();
  const moduleRef = await Test.createTestingModule({
    imports: [
      FirestoreRepositoryModule.forFeature(
        [
          {
            key: 'note',
            entity: NoteEntity,
            collection: COLLECTION,
            softDeleteField: 'dateRemoved',
          },
        ],
        { backend },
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
  });
  const read = async (): Promise<NoteEntity> => {
    const row = await repo.findOne({
      where: Where.eq('id', 'n1'),
      withDeleted: true,
    });
    if (row === null) throw new Error('n1 missing');
    return row;
  };
  return { backend, repo: repo as FirestoreRepository<NoteEntity>, read };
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

    await repo.update(await read(), { body: 'Edited too' }, { force: true });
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
});
