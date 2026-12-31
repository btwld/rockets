import { describe, expect, it, vi, beforeEach } from 'vitest';

const { fakeDb, createDoc, getFirestore } = vi.hoisted(() => {
  const createDoc = vi.fn(async (): Promise<void> => undefined);
  const getAll = vi.fn(async (...refs: Array<{ readonly id: string }>) =>
    refs.map((ref) => ({
      exists: true,
      id: ref.id,
      data: () => ({ title: `row-${ref.id}` }),
    })),
  );
  const fakeDb = {
    getAll,
    collection: (_name: string) => ({
      doc: (id: string) => ({ id, create: createDoc }),
    }),
  };
  const getFirestore = vi.fn((..._args: unknown[]) => fakeDb);
  return { fakeDb, createDoc, getFirestore };
});

vi.mock('firebase-admin/app', () => {
  const app = { name: '[DEFAULT]', options: { projectId: 'demo' } };
  return { getApp: () => app, getApps: () => [app] };
});
vi.mock('firebase-admin/firestore', () => ({ getFirestore }));

import { AdminFirestoreBackend } from '../backends/admin-firestore.backend';
import { FirestoreDuplicateIdException } from '../exceptions/firestore-duplicate-id.exception';
import { defineFirestoreRepository } from '../integration/define-firestore-repository';

describe('AdminFirestoreBackend', () => {
  beforeEach(() => {
    fakeDb.getAll.mockClear();
    createDoc.mockClear();
    getFirestore.mockClear();
  });

  it('names its database and opens a named one', async () => {
    expect(new AdminFirestoreBackend().identity).toBe('demo/(default)');
    const audit = new AdminFirestoreBackend({ databaseId: 'audit' });
    expect(audit.identity).toBe('demo/audit');

    await audit.create('widgets', 'w1', { title: 'x' });
    expect(getFirestore.mock.calls[0]?.[1]).toBe('audit');
  });

  it('gives defineFirestoreRepository({ databaseId }) that database', () => {
    const bootstrap = defineFirestoreRepository({ databaseId: 'audit' });
    expect(bootstrap.name).toBe('firestore:demo/audit');
    expect(defineFirestoreRepository().name).toBe('firestore:demo/(default)');
  });

  it('chunks getAll so id lists of any size load without a cap', async () => {
    const backend = new AdminFirestoreBackend();
    const documentIds = Array.from(
      { length: 800 },
      (_, index) => `doc-${index}`,
    );

    const rows = await backend.queryBranch('widgets', {
      branch: { documentIds, filters: [], postFilters: [] },
    });

    expect(rows).toHaveLength(800);
    expect(fakeDb.getAll).toHaveBeenCalledTimes(3);
    expect(fakeDb.getAll.mock.calls[0]).toHaveLength(300);
    expect(fakeDb.getAll.mock.calls[2]).toHaveLength(200);
    expect(rows[799]).toMatchObject({ id: 'doc-799', title: 'row-doc-799' });
  });

  it('translates the SDK ALREADY_EXISTS error into the contract exception', async () => {
    const backend = new AdminFirestoreBackend();
    createDoc.mockRejectedValueOnce({ code: 6 });

    await expect(
      backend.create('widgets', 'dup-id', { title: 'x' }),
    ).rejects.toBeInstanceOf(FirestoreDuplicateIdException);
  });

  it('re-throws SDK errors that are not duplicates untouched', async () => {
    const backend = new AdminFirestoreBackend();
    createDoc.mockRejectedValueOnce({ code: 13, message: 'internal' });

    await expect(
      backend.create('widgets', 'any-id', { title: 'x' }),
    ).rejects.toMatchObject({ code: 13 });
  });
});
