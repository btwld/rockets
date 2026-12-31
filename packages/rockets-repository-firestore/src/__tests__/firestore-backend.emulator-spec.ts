import { randomUUID, timingSafeEqual } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  Injectable,
  UnauthorizedException,
  type INestApplication,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import {
  AppContextHost,
  AuthServerGuard,
  defineAuthAdapter,
  defineResource,
  extractBearerToken,
  OwnerScopeHook,
  OwnerStampHook,
  RocketsCoreModule,
  type AuthAdapterInterface,
  type AuthAttemptResult,
  type AuthRequest,
  withOpenApi,
} from '@concepta/rockets-core';
import request from 'supertest';
import { z } from 'zod';
import { Test } from '@nestjs/testing';
import {
  getDynamicRepositoryToken,
  SoftDeletedImmutableException,
  Where,
  WhereCompoundOperator,
  type RepositoryInterface,
  type RepositoryProviderOptions,
  type WhereClause,
} from '@concepta/nestjs-repository';

import { AdminFirestoreBackend } from '../backends/admin-firestore.backend';
import { InMemoryFirestoreBackend } from '../backends/in-memory-firestore.backend';
import { FirestoreDuplicateIdException } from '../exceptions/firestore-duplicate-id.exception';
import { FirestoreInvalidPreconditionException } from '../exceptions/firestore-invalid-precondition.exception';
import { FirestorePreconditionFailedException } from '../exceptions/firestore-precondition-failed.exception';
import { firestoreIncrement } from '../interfaces/firestore-write.interface';
import { defineFirestoreRepository } from '../integration/define-firestore-repository';
import type { FirestoreBackend } from '../interfaces/firestore-backend.interface';
import type { FirestoreBranchQueryOptions } from '../interfaces/firestore-backend.interface';
import { FirestoreRepositoryModule } from '../firestore-repository.module';
import { isFirestoreRepository } from '../repository/firestore-repository';
import { defineFirestoreEntity } from '../repository/firestore-entity-columns';
import {
  firestoreRepositories,
  repositoriesFor,
} from '../__fixtures__/firestore-repositories.fixture';

describe('Firestore backend emulator parity', () => {
  const collection = `parity-${randomUUID()}`;
  const admin = new AdminFirestoreBackend();
  const memory = new InMemoryFirestoreBackend();
  const backends: FirestoreBackend[] = [admin, memory];

  beforeAll(async () => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error(
        'Run this suite with `corepack yarn test:firestore-emulator`.',
      );
    }
    if (getApps().length === 0) initializeApp({ projectId: 'demo-rockets' });
    const rows: Array<[string, Record<string, unknown>]> = [
      ['missing', { profile: {}, kind: 'missing' }],
      ['null', { profile: { score: null }, kind: 'null' }],
      ['number', { profile: { score: 2 }, kind: 'number', at: new Date(10) }],
      ['string', { profile: { score: '2' }, kind: 'string' }],
      [
        'map-code-point-first',
        { unicodeMap: { '\uE000': 1, '😀': 2 }, kind: 'map' },
      ],
      [
        'map-code-point-second',
        { unicodeMap: { '\uE000': 2, '😀': 1 }, kind: 'map' },
      ],
    ];
    for (const backend of backends) {
      for (const [id, row] of rows) await backend.set(collection, id, row);
    }
  });

  afterAll(async () => {
    for (const app of getApps()) await deleteApp(app);
  });

  async function compare(options: FirestoreBranchQueryOptions) {
    const [adminRows, memoryRows] = await Promise.all(
      backends.map((backend) => backend.queryBranch(collection, options)),
    );
    expect(adminRows.map((row) => row.id)).toEqual(
      memoryRows.map((row) => row.id),
    );
    return adminRows;
  }

  it('matches explicit null without matching missing nested fields', async () => {
    const rows = await compare({
      branch: {
        filters: [{ field: 'profile.score', op: '==', value: null }],
        postFilters: [],
      },
    });
    expect(rows.map((row) => row.id)).toEqual(['null']);
  });

  it('replaceFields replaces the listed fields and keeps the others', async () => {
    const id = 'replace-fields';
    const replacement = { id, title: 'new', profile: { bio: 'b' }, 'a.b': 2 };
    const fields = ['id', 'title', 'profile', 'gone', 'a.b'];
    for (const backend of backends) {
      await backend.set(collection, id, {
        id,
        title: 'old',
        profile: { name: 'n' },
        gone: 1,
        'a.b': 1,
        a: { b: 'nested' },
        legacy: { owner: 'billing' },
      });
      await backend.replaceFields(collection, id, replacement, fields);
      const expected = {
        ...replacement,
        a: { b: 'nested' },
        legacy: { owner: 'billing' },
      };
      expect(await backend.get(collection, id)).toEqual(expected);

      // After another write in the same transaction, and on a new document.
      await backend.runTransaction(async (tx) => {
        await tx.set(collection, `${id}-other`, { id: `${id}-other` });
        await tx.replaceFields(
          collection,
          id,
          { ...replacement, title: 'tx' },
          fields,
        );
        await tx.replaceFields(
          collection,
          `${id}-new`,
          { ...replacement, id: `${id}-new` },
          fields,
        );
      });
      expect(await backend.get(collection, id)).toEqual({
        ...expected,
        title: 'tx',
      });
      expect(await backend.get(collection, `${id}-new`)).toEqual({
        ...replacement,
        id: `${id}-new`,
      });
      for (const written of [id, `${id}-other`, `${id}-new`]) {
        await backend.delete(collection, written);
      }
    }
  });

  it('excludes cross-type values from range comparisons', async () => {
    const rows = await compare({
      branch: {
        filters: [{ field: 'profile.score', op: '>', value: 1 }],
        postFilters: [],
      },
    });
    expect(rows.map((row) => row.id)).toEqual(['number']);
  });

  it('matches nested ordering and recursively normalizes timestamps', async () => {
    const rows = await compare({
      branch: { filters: [], postFilters: [] },
      orderBy: [{ field: 'profile.score', direction: 'asc' }],
    });
    expect(rows.map((row) => row.id)).toEqual(['null', 'number', 'string']);
    expect((await admin.get(collection, 'number'))?.at).toBeInstanceOf(Date);
  });

  it('matches server map ordering for Unicode keys', async () => {
    const rows = await compare({
      branch: { filters: [], postFilters: [] },
      orderBy: [{ field: 'unicodeMap', direction: 'asc' }],
    });
    expect(rows.map((row) => row.id)).toEqual([
      'map-code-point-first',
      'map-code-point-second',
    ]);
  });
});

describe('Firestore backend emulator transactions', () => {
  const admin = new AdminFirestoreBackend();
  const memory = new InMemoryFirestoreBackend();

  beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error(
        'Run this suite with `corepack yarn test:firestore-emulator`.',
      );
    }
    if (getApps().length === 0) initializeApp({ projectId: 'demo-rockets' });
  });

  afterAll(async () => {
    for (const app of getApps()) await deleteApp(app);
  });

  for (const [label, backend] of [
    ['admin', admin],
    ['memory', memory],
  ] as const) {
    it(`${label}: runTransaction commits multi-doc writes atomically`, async () => {
      const collection = `tx-commit-${label}-${randomUUID()}`;
      await backend.create(collection, 'a', { id: 'a', balance: 100 });
      await backend.create(collection, 'b', { id: 'b', balance: 0 });

      await backend.runTransaction(async (tx) => {
        const a = await tx.get(collection, 'a');
        const b = await tx.get(collection, 'b');
        await tx.set(collection, 'a', { id: 'a', balance: 75 }, false);
        await tx.set(collection, 'b', { id: 'b', balance: 25 }, false);
        expect(a?.balance).toBe(100);
        expect(b?.balance).toBe(0);
      });

      expect(await backend.get(collection, 'a')).toMatchObject({ balance: 75 });
      expect(await backend.get(collection, 'b')).toMatchObject({ balance: 25 });
    });

    it(`${label}: runTransaction rolls back on throw`, async () => {
      const collection = `tx-rb-${label}-${randomUUID()}`;
      await backend.create(collection, 'a', { id: 'a', balance: 100 });

      await expect(
        backend.runTransaction(async (tx) => {
          await tx.set(collection, 'a', { id: 'a', balance: 0 }, false);
          throw new Error('abort');
        }),
      ).rejects.toThrow('abort');

      expect(await backend.get(collection, 'a')).toMatchObject({
        balance: 100,
      });
    });

    it(`${label}: transactional create maps duplicate id to FirestoreDuplicateIdException`, async () => {
      const collection = `tx-dup-${label}-${randomUUID()}`;
      await backend.create(collection, 'same', { id: 'same', v: 1 });

      await expect(
        backend.runTransaction(async (tx) => {
          await tx.create(collection, 'same', { id: 'same', v: 2 });
        }),
      ).rejects.toBeInstanceOf(FirestoreDuplicateIdException);
    });

    it(`${label}: transactional create after a write is rejected`, async () => {
      const collection = `tx-read-order-${label}-${randomUUID()}`;

      await expect(
        backend.runTransaction(async (tx) => {
          await tx.set(collection, 'a', { id: 'a', v: 1 }, false);
          await tx.create(collection, 'b', { id: 'b', v: 2 });
        }),
      ).rejects.toThrow();

      expect(await backend.get(collection, 'a')).toBeNull();
      expect(await backend.get(collection, 'b')).toBeNull();
    });

    it(`${label}: transactional queryBranch respects take/limit`, async () => {
      const collection = `tx-limit-${label}-${randomUUID()}`;
      for (let i = 0; i < 5; i += 1) {
        await backend.create(collection, `row-${i}`, {
          id: `row-${i}`,
          rank: i,
        });
      }

      const rows = await backend.runTransaction(async (tx) =>
        tx.queryBranch(collection, {
          branch: { filters: [], postFilters: [] },
          orderBy: [{ field: 'rank', direction: 'asc' }],
          take: 2,
        }),
      );

      expect(rows.map((row) => row.id)).toEqual(['row-0', 'row-1']);
    });
  }

  it('admin: concurrent create of the same id yields exactly one winner', async () => {
    const collection = `tx-race-${randomUUID()}`;
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        admin.runTransaction(async (tx) => {
          await tx.create(collection, 'lease', {
            id: 'lease',
            owner: randomUUID(),
          });
          return 'won';
        }),
      ),
    );

    const wins = results.filter((r) => r.status === 'fulfilled');
    const losses = results.filter((r) => r.status === 'rejected');
    expect(wins).toHaveLength(1);
    expect(losses.length).toBeGreaterThan(0);
    for (const loss of losses) {
      expect(loss.status).toBe('rejected');
      if (loss.status === 'rejected') {
        expect(loss.reason).toBeInstanceOf(FirestoreDuplicateIdException);
      }
    }
    expect(await admin.get(collection, 'lease')).not.toBeNull();
  });

  it('admin: 10 contended writers incrementing one counter land on 10', async () => {
    const collection = `tx-counter-${randomUUID()}`;
    await admin.create(collection, 'counter', { id: 'counter', value: 0 });

    let bodyRuns = 0;
    await Promise.all(
      Array.from({ length: 10 }, () =>
        admin.runTransaction(async (tx) => {
          bodyRuns += 1;
          const row = await tx.get(collection, 'counter');
          const value = typeof row?.value === 'number' ? row.value : 0;
          await tx.set(
            collection,
            'counter',
            { id: 'counter', value: value + 1 },
            false,
          );
        }),
      ),
    );

    expect(await admin.get(collection, 'counter')).toMatchObject({ value: 10 });
    expect(bodyRuns).toBeGreaterThanOrEqual(10);
  });

  it('admin: contended multi-doc read-modify-write keeps both docs consistent', async () => {
    const collection = `tx-multi-${randomUUID()}`;
    await admin.create(collection, 'left', { id: 'left', value: 0 });
    await admin.create(collection, 'right', { id: 'right', value: 0 });

    const writers = 8;
    await Promise.all(
      Array.from({ length: writers }, () =>
        admin.runTransaction(async (tx) => {
          const left = await tx.get(collection, 'left');
          const right = await tx.get(collection, 'right');
          const leftValue = typeof left?.value === 'number' ? left.value : 0;
          const rightValue = typeof right?.value === 'number' ? right.value : 0;
          await tx.set(
            collection,
            'left',
            { id: 'left', value: leftValue + 1 },
            false,
          );
          await tx.set(
            collection,
            'right',
            { id: 'right', value: rightValue + 1 },
            false,
          );
        }),
      ),
    );

    const left = await admin.get(collection, 'left');
    const right = await admin.get(collection, 'right');
    expect(left).toMatchObject({ value: writers });
    expect(right).toMatchObject({ value: writers });
  });

  it('admin: lease takeover yields one winner and domain errors for losers', async () => {
    class LeaseTakenError extends Error {
      constructor() {
        super('lease already taken');
        this.name = 'LeaseTakenError';
      }
    }

    const collection = `tx-lease-${randomUUID()}`;
    const expiredAt = new Date(Date.now() - 60_000);
    await admin.create(collection, 'lease', {
      id: 'lease',
      owner: 'stale',
      expiresAt: expiredAt,
    });

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, (_, index) =>
        admin.runTransaction(async (tx) => {
          const lease = await tx.get(collection, 'lease');
          const expiresAtRaw = lease?.expiresAt;
          const expiresAtValue =
            expiresAtRaw instanceof Date
              ? expiresAtRaw.getTime()
              : typeof expiresAtRaw === 'number'
              ? expiresAtRaw
              : 0;
          const owner =
            typeof lease?.owner === 'string' ? lease.owner : undefined;
          const worker = `worker-${index}`;
          if (
            owner !== undefined &&
            owner !== worker &&
            expiresAtValue > Date.now()
          ) {
            throw new LeaseTakenError();
          }
          await tx.set(
            collection,
            'lease',
            {
              id: 'lease',
              owner: worker,
              expiresAt: new Date(Date.now() + 60_000),
            },
            false,
          );
          return worker;
        }),
      ),
    );

    const wins = results.filter((result) => result.status === 'fulfilled');
    const losses = results.filter((result) => result.status === 'rejected');
    expect(wins).toHaveLength(1);
    expect(losses).toHaveLength(5);
    for (const loss of losses) {
      expect(loss.status).toBe('rejected');
      if (loss.status === 'rejected') {
        expect(loss.reason).toBeInstanceOf(LeaseTakenError);
      }
    }

    const lease = await admin.get(collection, 'lease');
    expect(typeof lease?.owner).toBe('string');
    expect(String(lease?.owner).startsWith('worker-')).toBe(true);
  });
});

describe('Firestore repository ambient transaction (emulator)', () => {
  const admin = new AdminFirestoreBackend();

  beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error(
        'Run this suite with `corepack yarn test:firestore-emulator`.',
      );
    }
    if (getApps().length === 0) initializeApp({ projectId: 'demo-rockets' });
  });

  afterAll(async () => {
    for (const app of getApps()) await deleteApp(app);
  });

  it('repo.transaction: 10 contended writers incrementing one counter land on 10', async () => {
    class CounterEntity {
      id!: string;
      value!: number;
    }
    defineFirestoreEntity(CounterEntity, { columns: ['id', 'value'] });

    const collection = `tx-repo-counter-${randomUUID()}`;
    const wired = await Test.createTestingModule({
      imports: [
        ...repositoriesFor(
          {
            name: FirestoreRepositoryModule.name,
            register: (entities: RepositoryProviderOptions[]) =>
              FirestoreRepositoryModule.register(
                entities.map((entity) => ({
                  key: entity.key,
                  entity: entity.entity,
                  collection,
                })),
                { backend: admin },
              ),
          },
          [{ key: 'counter', entity: CounterEntity }],
        ),
      ],
    }).compile();

    const repo = wired.get<RepositoryInterface<CounterEntity>>(
      getDynamicRepositoryToken('counter'),
    );
    expect(isFirestoreRepository(repo)).toBe(true);
    if (!isFirestoreRepository(repo)) {
      throw new Error('expected FirestoreRepository');
    }

    await repo.create({ id: 'counter', value: 0 });

    let bodyRuns = 0;
    await Promise.all(
      Array.from({ length: 10 }, () =>
        repo.transaction(async () => {
          bodyRuns += 1;
          const row = await repo.findOne({
            where: Where.eq('id', 'counter'),
          });
          const value = row?.value ?? 0;
          await repo.update(row!, { value: value + 1 });
        }),
      ),
    );

    expect(
      await repo.findOne({ where: Where.eq('id', 'counter') }),
    ).toMatchObject({ value: 10 });
    expect(bodyRuns).toBeGreaterThanOrEqual(10);
  });

  it('repo.increment: sibling fields survive and missing docs fail closed', async () => {
    class CounterEntity {
      id!: string;
      name!: string;
      value!: number;
    }
    defineFirestoreEntity(CounterEntity, { columns: ['id', 'name', 'value'] });

    const collection = `tx-repo-increment-${randomUUID()}`;
    const wired = await Test.createTestingModule({
      imports: [
        ...repositoriesFor(
          {
            name: FirestoreRepositoryModule.name,
            register: (entities: RepositoryProviderOptions[]) =>
              FirestoreRepositoryModule.register(
                entities.map((entity) => ({
                  key: entity.key,
                  entity: entity.entity,
                  collection,
                })),
                { backend: admin },
              ),
          },
          [{ key: 'counter', entity: CounterEntity }],
        ),
      ],
    }).compile();

    const repo = wired.get<RepositoryInterface<CounterEntity>>(
      getDynamicRepositoryToken('counter'),
    );
    expect(isFirestoreRepository(repo)).toBe(true);
    if (!isFirestoreRepository(repo)) {
      throw new Error('expected FirestoreRepository');
    }

    await expect(
      repo.increment({ id: 'missing', name: 'A', value: 0 }, 'value', 1),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);

    const created = await repo.create({ id: 'c1', name: 'A', value: 5 });
    await admin.set(collection, 'c1', { name: 'B' }, true);
    await repo.increment(created, 'value', 3);

    expect(await admin.get(collection, 'c1')).toEqual({
      id: 'c1',
      name: 'B',
      value: 8,
    });
  });

  it('Admin soft-delete: create and upsert are visible, a removed row stays hidden', async () => {
    class SoftWidgetEntity {
      id!: string;
      title!: string;
      dateRemoved!: Date | null;
    }
    defineFirestoreEntity(SoftWidgetEntity, {
      columns: ['id', 'title', 'dateRemoved'],
      softDeleteField: 'dateRemoved',
    });

    const collection = `soft-parity-${randomUUID()}`;
    const wired = await Test.createTestingModule({
      imports: [
        ...repositoriesFor(
          {
            name: FirestoreRepositoryModule.name,
            register: (entities: RepositoryProviderOptions[]) =>
              FirestoreRepositoryModule.register(
                entities.map((entity) => ({
                  key: entity.key,
                  entity: entity.entity,
                  collection,
                  softDeleteField: 'dateRemoved',
                })),
                { backend: admin },
              ),
          },
          [{ key: 'soft-widget', entity: SoftWidgetEntity }],
        ),
      ],
    }).compile();

    const repo = wired.get<RepositoryInterface<SoftWidgetEntity>>(
      getDynamicRepositoryToken('soft-widget'),
    );

    await repo.create({ id: 'live', title: 'Live' });
    await expect(repo.find()).resolves.toEqual([
      expect.objectContaining({ id: 'live', dateRemoved: null }),
    ]);

    await repo.upsert({ id: 'fresh', title: 'Fresh' });
    await expect(
      repo.findOne({ where: Where.eq('id', 'fresh') }),
    ).resolves.toMatchObject({ dateRemoved: null });

    const doomed = await repo.findOne({ where: Where.eq('id', 'live') });
    await repo.softDelete(doomed!);
    await expect(repo.find()).resolves.toEqual([
      expect.objectContaining({ id: 'fresh' }),
    ]);

    // A soft-deleted row cannot be replaced until it is restored, and the
    // refused write leaves it hidden.
    const removed = await repo.findOne({
      where: Where.eq('id', 'live'),
      withDeleted: true,
    });
    await expect(
      repo.replace(removed!, { id: 'live', title: 'Still gone' }),
    ).rejects.toBeInstanceOf(SoftDeletedImmutableException);
    await expect(repo.find()).resolves.toEqual([
      expect.objectContaining({ id: 'fresh' }),
    ]);
    await expect(repo.find({ withDeleted: true })).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'live',
          title: 'Live',
          dateRemoved: expect.any(Date),
        }),
      ]),
    );
  });
});

describe('Firestore partial writes (emulator)', () => {
  const admin = new AdminFirestoreBackend();

  class NoteEntity {
    id!: string;
    title!: string;
    body!: string;
    profile?: { name?: string; bio?: string };
    stats?: { n?: number; name?: string };
    count?: number;
    'stats.n'?: number;
    'id.label'?: string;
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
      'dateRemoved',
    ],
    softDeleteField: 'dateRemoved',
  });

  beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error(
        'Run this suite with `corepack yarn test:firestore-emulator`.',
      );
    }
    if (getApps().length === 0) initializeApp({ projectId: 'demo-rockets' });
  });

  afterAll(async () => {
    for (const app of getApps()) await deleteApp(app);
  });

  async function setup() {
    const collection = `partial-${randomUUID()}`;
    const wired = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'note',
              entity: NoteEntity,
              collection,
              softDeleteField: 'dateRemoved',
            },
          ],
          { backend: admin },
        ),
      ],
    }).compile();
    const repo = wired.get<RepositoryInterface<NoteEntity>>(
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
    const updateTime = async () => {
      const snap = await getFirestore().collection(collection).doc('n1').get();
      if (snap.updateTime === undefined) throw new Error('n1 missing');
      return snap.updateTime;
    };
    return { collection, repo, read, updateTime };
  }

  it('keeps edits from two stale readers, including nested fields', async () => {
    const { collection, repo, read } = await setup();
    const first = await read();
    const second = await read();

    await repo.update(first, { title: 'First', profile: { name: 'Grace' } });
    const returned = await repo.update(second, {
      body: 'Second',
      profile: { bio: 'Admiral' },
    });

    expect(await admin.get(collection, 'n1')).toMatchObject({
      title: 'First',
      body: 'Second',
      profile: { name: 'Grace', bio: 'Admiral' },
    });
    expect(returned).toMatchObject({
      title: 'Title',
      body: 'Second',
      profile: { name: 'Ada', bio: 'Admiral' },
    });
  });

  it('fails instead of recreating a concurrently removed document', async () => {
    const { collection, repo, read } = await setup();
    const stale = await read();
    await admin.delete(collection, 'n1');

    await expect(repo.update(stale, { title: 'Ghost' })).rejects.toBeInstanceOf(
      FirestorePreconditionFailedException,
    );
    await expect(repo.softDelete(stale)).rejects.toBeInstanceOf(
      FirestorePreconditionFailedException,
    );
    await expect(
      repo.restore({ ...stale, dateRemoved: new Date() }),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
    expect(await admin.get(collection, 'n1')).toBeNull();
  });

  it('soft delete and restore write only the marker', async () => {
    const { collection, repo, read } = await setup();
    const stale = await read();
    await repo.update(await read(), { title: 'Edited' });

    const removed = await repo.softDelete(stale);
    expect(removed).toMatchObject({ title: 'Title' });
    expect(await admin.get(collection, 'n1')).toMatchObject({
      title: 'Edited',
      dateRemoved: expect.any(Date),
    });

    const restored = await repo.restore(removed);
    expect(restored.dateRemoved).toBeNull();
    expect(await admin.get(collection, 'n1')).toMatchObject({
      title: 'Edited',
      dateRemoved: null,
    });
  });

  it('returns the patched entity inside a transaction without a read-back', async () => {
    const { collection, repo, read } = await setup();

    const result = await repo.transaction(async () => {
      const row = await read();
      const one = await repo.update(row, { title: 'One' });
      const two = await repo.update(one, { profile: { bio: 'Two' } });
      return repo.softDelete(two);
    });

    expect(result).toMatchObject({
      title: 'One',
      profile: { name: 'Ada', bio: 'Two' },
      dateRemoved: expect.any(Date),
    });
    expect(await admin.get(collection, 'n1')).toMatchObject({
      title: 'One',
      profile: { name: 'Ada', bio: 'Two' },
      dateRemoved: expect.any(Date),
    });
  });

  it('honours a sub-millisecond lastUpdateTime and rejects a stale one', async () => {
    const { repo, read, updateTime } = await setup();
    // Microsecond update times are rarely whole milliseconds; make bounded
    // value-changing writes until this one is not, so both checks run.
    let current = await updateTime();
    for (
      let attempt = 0;
      attempt < 10 && current.nanoseconds % 1_000_000 === 0;
      attempt += 1
    ) {
      await repo.update(await read(), { body: `Body ${attempt}` });
      current = await updateTime();
    }
    expect(current.nanoseconds % 1_000_000).not.toBe(0);

    // One microsecond earlier — what a reader holding an older version has.
    const offByOne =
      current.nanoseconds >= 1_000
        ? { seconds: current.seconds, nanoseconds: current.nanoseconds - 1_000 }
        : { seconds: current.seconds - 1, nanoseconds: 999_999_000 };
    await expect(
      repo.updateWithPrecondition(
        await read(),
        { title: 'Off by one' },
        { precondition: { lastUpdateTime: offByOne } },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
    // Truncated to milliseconds, the same instant no longer matches.
    // (Not `toDate()`: it rounds, and the emulator rejects a future time.)
    const truncated = new Date(
      current.seconds * 1000 + Math.floor(current.nanoseconds / 1_000_000),
    );
    await expect(
      repo.updateWithPrecondition(
        await read(),
        { title: 'Date' },
        { precondition: { lastUpdateTime: truncated } },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);

    await repo.updateWithPrecondition(
      await read(),
      { title: 'Exact' },
      { precondition: { lastUpdateTime: current } },
    );
    expect((await read()).title).toBe('Exact');

    await expect(
      repo.updateWithPrecondition(
        await read(),
        { title: 'Replay' },
        { precondition: { lastUpdateTime: current } },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
  });

  it('rejects a stale transactional delete and accepts the current version', async () => {
    const { collection, updateTime } = await setup();
    const before = await updateTime();
    await admin.set(collection, 'n1', { title: 'Changed' }, true);
    await expect(
      admin.runTransaction((tx) =>
        tx.delete(collection, 'n1', { lastUpdateTime: before }),
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
    expect((await admin.get(collection, 'n1'))?.title).toBe('Changed');

    const current = await updateTime();
    await admin.runTransaction((tx) =>
      tx.delete(collection, 'n1', { lastUpdateTime: current }),
    );
    expect(await admin.get(collection, 'n1')).toBeNull();
  });

  it('treats an empty precondition as exists: true and translates a commit-time failure', async () => {
    const { collection, repo, read } = await setup();
    const stale = await read();
    await repo.create({ id: 'other', title: 'Before', body: 'B' });
    await admin.delete(collection, 'n1');

    await expect(
      repo.updateWithPrecondition(
        stale,
        { title: 'Ghost' },
        { precondition: {} },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
    expect(await admin.get(collection, 'n1')).toBeNull();

    // Inside a transaction the server checks the precondition at commit,
    // after the body returned; the outer promise carries the same exception
    // and the transaction's other write is rolled back.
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
    await expect(
      repo.transaction(async () => {
        await repo.update(stale, { title: 'Ghost' });
      }),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
    expect(await admin.get(collection, 'n1')).toBeNull();
    expect(await admin.get(collection, 'other')).toMatchObject({
      title: 'Before',
    });
  });

  it.each([true, false])(
    'reports only the known location of a failed commit (same collection: %s)',
    async (sameCollection) => {
      const { collection } = await setup();
      const other = sameCollection ? collection : `${collection}-other`;
      const expected = sameCollection ? collection : 'unknown';
      await expect(
        admin.runTransaction(async (tx) => {
          await tx.set(collection, 'n1', { title: 'After' }, true, {
            exists: true,
          });
          await tx.set(other, 'missing', { title: 'Ghost' }, true, {
            exists: true,
          });
        }),
      ).rejects.toMatchObject({
        errorCode: 'FIRESTORE_PRECONDITION_FAILED',
        message: `Firestore precondition failed for "${expected}/unknown".`,
      });
      expect(await admin.get(collection, 'n1')).toMatchObject({
        title: 'Title',
      });
      expect(await admin.get(other, 'missing')).toBeNull();
    },
  );

  it('increments a dotted field path inside its map', async () => {
    const { collection, repo, read } = await setup();

    await repo.increment(
      await read(),
      'stats.n' as keyof NoteEntity & string,
      2,
    );

    const stored = await admin.get(collection, 'n1');
    expect(stored?.stats).toEqual({ n: 10, name: 'A' });
    expect(stored).not.toHaveProperty(['stats.n']);
  });

  it('skips omitted nested leaves but replaces a field with an explicit empty map', async () => {
    const { collection, repo, read } = await setup();

    const returned = await repo.update(await read(), {
      stats: { n: undefined, name: 'B' },
    });
    expect((await admin.get(collection, 'n1'))?.stats).toEqual({
      n: 8,
      name: 'B',
    });
    expect(returned.stats).toEqual({ n: 8, name: 'B' });

    await repo.update(await read(), { profile: {} });
    expect((await admin.get(collection, 'n1'))?.profile).toEqual({});
  });

  it('keeps a lastUpdateTime valid across a no-op write, ordinary and transactional', async () => {
    const { repo, read, updateTime } = await setup();
    const before = await updateTime();

    await repo.update(await read(), { title: 'Title' });
    await repo.transaction(async () => {
      await repo.update(await read(), { title: 'Title' });
    });
    expect((await updateTime()).isEqual(before)).toBe(true);

    await repo.updateWithPrecondition(
      await read(),
      { title: 'Changed' },
      { precondition: { lastUpdateTime: before } },
    );
    await expect(
      repo.updateWithPrecondition(
        await read(),
        { title: 'Again' },
        { precondition: { lastUpdateTime: before } },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);
  });

  it('returns the incremented number, not the sentinel, inside a transaction', async () => {
    const { collection, repo, read } = await setup();

    const returned = await repo.transaction(async () =>
      repo.update(await read(), {
        count: firestoreIncrement(3) as unknown as number,
      }),
    );

    expect(returned.count).toBe(8);
    expect((await admin.get(collection, 'n1'))?.count).toBe(8);
  });

  it('rejects a malformed timestamp before checking existence, on both backends', async () => {
    const malformed = [
      { seconds: 253_402_300_800, nanoseconds: 0 },
      { seconds: 1.5, nanoseconds: 0 },
      { seconds: 1, nanoseconds: -1 },
      new Date(Date.UTC(10_000, 0, 1)),
    ];
    for (const backend of [admin, new InMemoryFirestoreBackend()]) {
      for (const lastUpdateTime of malformed) {
        await expect(
          backend.set(`malformed-${randomUUID()}`, 'missing', { a: 1 }, true, {
            lastUpdateTime,
          }),
        ).rejects.toBeInstanceOf(FirestoreInvalidPreconditionException);
      }
    }
  });

  it('A: keeps top-level keys literal in a patch, while increment takes a path', async () => {
    const { collection, repo } = await setup();
    const dual = await repo.create({
      id: 'dual',
      title: 'Dual',
      body: 'Body',
      stats: { n: 8 },
      'stats.n': 1,
    });
    const raw = getFirestore().collection(collection).doc('dual');

    await repo.update(dual, { 'stats.n': 2, 'id.label': 'label' });
    expect((await raw.get()).data()).toMatchObject({
      id: 'dual',
      stats: { n: 8 },
      'stats.n': 2,
      'id.label': 'label',
    });

    await repo.increment(dual, 'stats.n', 2);
    expect((await raw.get()).data()).toMatchObject({
      id: 'dual',
      stats: { n: 10 },
      'stats.n': 2,
    });
  });

  it('B: an upsert merges nested maps instead of replacing them', async () => {
    const { collection, repo } = await setup();

    await repo.upsert({ id: 'n1', profile: { name: 'Grace' } });

    expect((await admin.get(collection, 'n1'))?.profile).toEqual({
      name: 'Grace',
      bio: 'Engineer',
    });
  });

  it('C: an empty patch stays a conditional write, after a write and with an exact time', async () => {
    const { collection, repo, read, updateTime } = await setup();
    await repo.create({ id: 'other', title: 'Before', body: 'B' });
    const before = await updateTime();

    await repo.transaction(async () => {
      const row = await read();
      await repo.update({ id: 'other', dateRemoved: null } as NoteEntity, {
        title: 'After',
      });
      await repo.update(row, {});
    });
    expect(await admin.get(collection, 'other')).toMatchObject({
      title: 'After',
    });

    const kept = await repo.updateWithPrecondition(
      await read(),
      {},
      { precondition: { lastUpdateTime: before } },
    );
    expect(kept).toMatchObject({ id: 'n1', title: 'Title' });
    expect((await updateTime()).isEqual(before)).toBe(true);
    expect(await admin.get(collection, 'n1')).toMatchObject({
      title: 'Title',
      body: 'Body',
    });

    const older =
      before.nanoseconds >= 1_000
        ? { seconds: before.seconds, nanoseconds: before.nanoseconds - 1_000 }
        : { seconds: before.seconds - 1, nanoseconds: 999_999_000 };
    await expect(
      repo.updateWithPrecondition(
        await read(),
        {},
        { precondition: { lastUpdateTime: older } },
      ),
    ).rejects.toBeInstanceOf(FirestorePreconditionFailedException);

    const stale = await read();
    await admin.delete(collection, 'n1');
    await expect(repo.update(stale, {})).rejects.toBeInstanceOf(
      FirestorePreconditionFailedException,
    );
    expect(await admin.get(collection, 'n1')).toBeNull();
  });
});

describe('Firestore partial writes through hooks and ctx (emulator)', () => {
  class OwnedNoteEntity {
    id!: string;
    body!: string;
    userId!: string;
  }
  defineFirestoreEntity(OwnedNoteEntity, { columns: ['id', 'body', 'userId'] });

  const noteResponseSchema = withOpenApi(
    z.object({ id: z.string(), body: z.string(), userId: z.string() }),
    'FirestoreEmulatorHookNoteResponseDto',
  );
  const noteUpdateSchema = withOpenApi(
    z.object({ body: z.string().optional() }),
    'FirestoreEmulatorHookNoteUpdateDto',
  );

  // A generated test credential, distinct from the user id it resolves to.
  const userId = randomUUID();
  const bearerToken = randomUUID();
  const expectedToken = Buffer.from(bearerToken, 'utf8');

  /** Constant-time comparison; a different byte length never matches. */
  function isExpectedToken(token: string): boolean {
    const received = Buffer.from(token, 'utf8');
    return (
      received.length === expectedToken.length &&
      timingSafeEqual(received, expectedToken)
    );
  }

  @Injectable()
  class BearerUserAdapter implements AuthAdapterInterface {
    async authenticate(authRequest: AuthRequest): Promise<AuthAttemptResult> {
      const token = extractBearerToken(authRequest);
      if (token === null) return { matched: false };
      return isExpectedToken(token)
        ? { matched: true, user: { id: userId, sub: userId } }
        : { matched: true, error: new UnauthorizedException() };
    }
  }

  // The default key (`ownedNote`) is also the collection; the hooks bind
  // to it, so the document id is what keeps runs apart.
  const collection = 'ownedNote';
  const documentId = `ext-${randomUUID()}`;
  let app: INestApplication;

  beforeAll(async () => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error(
        'Run this suite with `corepack yarn test:firestore-emulator`.',
      );
    }
    if (getApps().length === 0) initializeApp({ projectId: 'demo-rockets' });
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(BearerUserAdapter),
          providers: [BearerUserAdapter],
          repository: defineFirestoreRepository({
            backend: new AdminFirestoreBackend(),
          }),
          resources: [
            defineResource<OwnedNoteEntity>({
              entity: OwnedNoteEntity,
              path: 'emulator-hook-notes',
              hooks: [
                OwnerStampHook.for(OwnedNoteEntity),
                OwnerScopeHook.for(OwnedNoteEntity),
              ],
              operations: {
                read: { output: noteResponseSchema },
                update: { input: noteUpdateSchema, output: noteResponseSchema },
              },
            }),
          ],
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
    for (const firebaseApp of getApps()) await deleteApp(firebaseApp);
  });

  it('stores exactly the hook-adjusted fields on an externally created document', async () => {
    // Created outside Rockets: no `id` field, and an owner the hook re-stamps.
    const ref = getFirestore().collection(collection).doc(documentId);
    await ref.set({ body: 'Before', userId, extra: 'kept' });

    const response = await request(app.getHttpServer())
      .patch(`/emulator-hook-notes/${documentId}`)
      .set('Authorization', `Bearer ${bearerToken}`)
      .send({ body: 'After' })
      .expect(200);

    expect(noteResponseSchema.parse(response.body)).toEqual({
      id: documentId,
      body: 'After',
      userId,
    });
    expect((await ref.get()).data()).toEqual({
      body: 'After',
      userId,
      extra: 'kept',
    });
  });

  it('rejects a missing or wrong credential without writing', async () => {
    const ref = getFirestore()
      .collection(collection)
      .doc(`ext-${randomUUID()}`);
    const stored = { body: 'Before', userId, extra: 'kept' };
    await ref.set(stored);
    const wrongCredentials = [
      userId, // same byte length as the token, but not the credential
      bearerToken.slice(0, -1), // shorter
      `${bearerToken}0`, // longer
      'é'.repeat(bearerToken.length), // same character count, more bytes
    ];

    await request(app.getHttpServer())
      .patch(`/emulator-hook-notes/${ref.id}`)
      .send({ body: 'After' })
      .expect(401);
    for (const credential of wrongCredentials) {
      // The guard answers 401 for a thrown comparison too, so check directly
      // that a malformed credential is rejected, not thrown on.
      expect(isExpectedToken(credential)).toBe(false);
      await request(app.getHttpServer())
        .patch(`/emulator-hook-notes/${ref.id}`)
        .set('Authorization', `Bearer ${credential}`)
        .send({ body: 'After' })
        .expect(401);
    }

    expect((await ref.get()).data()).toEqual(stored);
  });
});

/**
 * The Admin twin of `repository-empty-predicates.e2e-spec.ts` in
 * rockets-core: an explicit empty predicate reads no rows from a real
 * Firestore, alone or beside another predicate.
 */
describe('Firestore empty predicates (emulator)', () => {
  class RowEntity {
    id!: string;
    status!: string;
  }
  defineFirestoreEntity(RowEntity, { columns: ['id', 'status'] });

  const match = Where.eq('status', 'match');
  const emptyOr: WhereClause = {
    operator: WhereCompoundOperator.OR,
    conditions: [],
  };
  const emptyAnd: WhereClause = {
    operator: WhereCompoundOperator.AND,
    conditions: [],
  };
  const ctx = AppContextHost.from();
  let repo: RepositoryInterface<RowEntity>;

  beforeAll(async () => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error(
        'Run this suite with `corepack yarn test:firestore-emulator`.',
      );
    }
    if (getApps().length === 0) initializeApp({ projectId: 'demo-rockets' });
    const wired = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'row',
              entity: RowEntity,
              collection: `empty-${randomUUID()}`,
            },
          ],
          { backend: new AdminFirestoreBackend() },
        ),
      ],
    }).compile();
    repo = wired.get(getDynamicRepositoryToken('row'));
    await repo.create({ id: 'a', status: 'match' }, { ctx });
    await repo.create({ id: 'b', status: 'other' }, { ctx });
  });

  afterAll(async () => {
    for (const app of getApps()) await deleteApp(app);
  });

  it('an absent where keeps reading every row', async () => {
    const rows = await repo.find({ ctx });
    expect(rows.map((row) => row.id).sort()).toEqual(['a', 'b']);
    expect(await repo.count({ ctx })).toBe(2);
    expect((await repo.findAndCount({ ctx }))[1]).toBe(2);
    expect(['a', 'b']).toContain((await repo.findOne({ ctx }))?.id);
  });

  it.each<[string, WhereClause]>([
    ['Where.or()', Where.or()],
    ['raw empty OR', emptyOr],
    ['raw empty AND', emptyAnd],
    ['Where.never()', Where.never()],
    ['AND(match, empty OR)', Where.and(match, emptyOr)],
    ['AND(never, match)', Where.and(Where.never(), match)],
    ['all-false OR', Where.or(Where.never(), emptyOr)],
  ])('%s matches no row', async (_label, where) => {
    expect(await repo.find({ where, ctx })).toEqual([]);
    expect(await repo.findOne({ where, ctx })).toBeNull();
    expect(await repo.count({ where, ctx })).toBe(0);
    expect(await repo.findAndCount({ where, ctx })).toEqual([[], 0]);
  });

  it.each<[string, WhereClause, string]>([
    ['OR(never, match)', Where.or(Where.never(), match), 'a'],
    [
      'OR(AND(match, empty OR), otherMatch)',
      Where.or(Where.and(match, emptyOr), Where.eq('status', 'other')),
      'b',
    ],
  ])('%s keeps only the surviving branch', async (_label, where, id) => {
    expect((await repo.find({ where, ctx })).map((row) => row.id)).toEqual([
      id,
    ]);
    expect((await repo.findOne({ where, ctx }))?.id).toBe(id);
    expect(await repo.count({ where, ctx })).toBe(1);
    const [page, total] = await repo.findAndCount({ where, ctx });
    expect(page.map((row) => row.id)).toEqual([id]);
    expect(total).toBe(1);
  });
});

describe('a named Firestore database (emulator)', () => {
  beforeAll(() => {
    if (!process.env.FIRESTORE_EMULATOR_HOST) {
      throw new Error(
        'Run this suite with `corepack yarn test:firestore-emulator`.',
      );
    }
    if (getApps().length === 0) initializeApp({ projectId: 'demo-rockets' });
  });

  it('keeps its documents apart from the default database', async () => {
    const collection = `named-${randomUUID()}`;
    const named = new AdminFirestoreBackend({ databaseId: 'rockets-named' });
    const fallback = new AdminFirestoreBackend();
    expect(named.identity).not.toBe(fallback.identity);

    await named.set(collection, 'doc', { title: 'named' });

    expect(await named.get(collection, 'doc')).toMatchObject({
      title: 'named',
    });
    expect(await fallback.get(collection, 'doc')).toBeNull();
  });
});
