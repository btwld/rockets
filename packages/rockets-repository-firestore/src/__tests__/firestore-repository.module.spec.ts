import { describe, it, expect, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import {
  EntityAlreadyExistsException,
  SoftDeletedImmutableException,
  SortOrder,
  UnknownColumnException,
  Where,
  getDynamicRepositoryToken,
} from '@concepta/nestjs-repository';
import type { RepositoryInterface } from '@concepta/nestjs-repository';

import { InMemoryFirestoreBackend } from '../backends/in-memory-firestore.backend';
import { FirestoreRepositoryModule } from '../firestore-repository.module';
import type { FirestoreRepository } from '../repository/firestore-repository';
import { backfillSoftDeleteNull } from '../utils/backfill-soft-delete-null';
import {
  defineFirestoreEntity,
  registerFirestoreEntityColumns,
} from '../repository/firestore-entity-columns';
import { firestoreRepositories } from '../__fixtures__/firestore-repositories.fixture';

class WidgetEntity {
  id!: string;
  title!: string;
  dateCreated!: Date;
  note?: string | null;
}
defineFirestoreEntity(WidgetEntity, {
  columns: ['id', 'title', 'dateCreated', 'note'],
});

class SoftWidgetEntity {
  id!: string;
  title!: string;
  dateRemoved!: Date | null;
}
defineFirestoreEntity(SoftWidgetEntity, {
  columns: ['id', 'title', 'dateRemoved'],
  softDeleteField: 'dateRemoved',
});

class OwnedWidgetEntity {
  id!: string;
  title!: string;
  userId!: string;
}
defineFirestoreEntity(OwnedWidgetEntity, {
  columns: ['id', 'title', 'userId'],
});

class OrderedWidgetEntity {
  id!: string;
  group!: string;
  rank?: number;
  nested?: { rank: number };
}
defineFirestoreEntity(OrderedWidgetEntity, {
  columns: ['id', 'group', 'rank', 'nested'],
});

class TaggedWidgetEntity {
  id!: string;
  tags!: string[];
}
// What `firestoreZodEntityCompiler` records for `tags: z.array(...).default([])`.
registerFirestoreEntityColumns(TaggedWidgetEntity, {
  columns: ['id', 'tags'],
  defaults: { tags: [] },
});

describe(FirestoreRepositoryModule.name, () => {
  const backend = new InMemoryFirestoreBackend();

  it('register fails fast when Firebase Admin is not initialized', () => {
    expect(() =>
      FirestoreRepositoryModule.register([
        { key: 'widget', entity: WidgetEntity },
      ]),
    ).toThrow(/initialize Firebase Admin/);
  });

  it('registers a repository per entity and a transaction factory', () => {
    const dynModule = FirestoreRepositoryModule.register(
      [{ key: 'widget', entity: WidgetEntity }],
      { backend },
    );

    expect(dynModule.module).toBe(FirestoreRepositoryModule);
    expect(dynModule.providers).toHaveLength(1);
    expect(dynModule.transactionFactories).toHaveLength(1);
  });

  it('names the rows it reads by database and collection', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [{ key: 'widget', entity: WidgetEntity, collection: 'widgets-urn' }],
          { backend },
        ),
      ],
    }).compile();
    const repo = moduleRef.get<RepositoryInterface<WidgetEntity>>(
      getDynamicRepositoryToken('widget'),
    );

    expect(repo.metadata.urn).toBe(
      `urn:firestore:${backend.identity}:widgets-urn`,
    );
  });

  it('persists and reads through an explicit in-memory backend', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [{ key: 'widget', entity: WidgetEntity, collection: 'widgets-test' }],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<WidgetEntity>>(
      getDynamicRepositoryToken('widget'),
    );

    await repo.create({
      id: 'widget-2',
      title: 'Beta',
      dateCreated: new Date('2025-01-02T00:00:00.000Z'),
    });
    await repo.create({
      id: 'widget-1',
      title: 'Alpha',
      dateCreated: new Date('2025-01-01T00:00:00.000Z'),
    });

    const ordered = await repo.find({
      order: [{ field: 'title', order: SortOrder.ASC }],
    });
    expect(ordered.map((row) => row.id)).toEqual(['widget-1', 'widget-2']);

    const found = await repo.findOne({
      where: Where.eq('id', 'widget-1'),
    });
    expect(found?.title).toBe('Alpha');
  });

  it('reads declared columns only, fills what a document lacks, honours select', async () => {
    const backend = new InMemoryFirestoreBackend();
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [{ key: 'widget', entity: WidgetEntity, collection: 'widgets-cols' }],
          { backend },
        ),
      ],
    }).compile();
    const repo = moduleRef.get<RepositoryInterface<WidgetEntity>>(
      getDynamicRepositoryToken('widget'),
    );
    await backend.set('widgets-cols', 'w1', {
      id: 'w1',
      title: 'Alpha',
      legacy: 'not a column',
    });

    expect(await repo.findOne({ where: Where.eq('id', 'w1') })).toEqual({
      id: 'w1',
      title: 'Alpha',
      dateCreated: null,
      note: null,
    });
    expect(await repo.find({ select: ['id', 'title'] })).toEqual([
      { id: 'w1', title: 'Alpha' },
    ]);
  });

  it('gives each row its own copy of an object or array default', async () => {
    const backend = new InMemoryFirestoreBackend();
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'tagged',
              entity: TaggedWidgetEntity,
              collection: 'widgets-tagged',
            },
          ],
          { backend },
        ),
      ],
    }).compile();
    const repo = moduleRef.get<RepositoryInterface<TaggedWidgetEntity>>(
      getDynamicRepositoryToken('tagged'),
    );
    await backend.set('widgets-tagged', 't1', { id: 't1' });

    const first = await repo.findOne({ where: Where.eq('id', 't1') });
    first?.tags.push('mutated');

    expect(await repo.findOne({ where: Where.eq('id', 't1') })).toEqual({
      id: 't1',
      tags: [],
    });
  });

  it('never invents the fields a merge write was not given', async () => {
    const backend = new InMemoryFirestoreBackend();
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'widget',
              entity: WidgetEntity,
              collection: 'widgets-merge',
            },
          ],
          { backend },
        ),
      ],
    }).compile();
    const repo = moduleRef.get<RepositoryInterface<WidgetEntity>>(
      getDynamicRepositoryToken('widget'),
    );
    await backend.set('widgets-merge', 'w1', {
      id: 'w1',
      title: 'Alpha',
      note: 'kept',
    });

    // Controlled partial: update merges into a row the caller identifies.
    const partial = { id: 'w1' } as WidgetEntity;
    expect(await repo.update(partial, { title: 'Beta' })).toEqual({
      id: 'w1',
      title: 'Beta',
    });
    expect(await repo.upsert({ id: 'w1', title: 'Gamma' })).toEqual({
      id: 'w1',
      title: 'Gamma',
    });
  });

  it('applies take and skip', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'widget',
              entity: WidgetEntity,
              collection: 'widgets-paging',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<WidgetEntity>>(
      getDynamicRepositoryToken('widget'),
    );

    await repo.create({ id: 'w1', title: 'A', dateCreated: new Date() });
    await repo.create({ id: 'w2', title: 'B', dateCreated: new Date() });
    await repo.create({ id: 'w3', title: 'C', dateCreated: new Date() });

    const page = await repo.find({
      order: [{ field: 'title', order: SortOrder.ASC }],
      skip: 1,
      take: 1,
    });

    expect(page).toHaveLength(1);
    expect(page[0]?.id).toBe('w2');
  });

  it('soft-deletes and restores when dateRemoved is present on the entity', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'soft-widget',
              entity: SoftWidgetEntity,
              collection: 'soft-widgets',
              softDeleteField: 'dateRemoved',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<SoftWidgetEntity>>(
      getDynamicRepositoryToken('soft-widget'),
    );

    await repo.create({ id: 's1', title: 'Keep', dateRemoved: null });

    const created = await repo.findOne({ where: Where.eq('id', 's1') });
    expect(created).not.toBeNull();

    await repo.softDelete(created!);

    const hidden = await repo.find({ where: Where.eq('id', 's1') });
    expect(hidden).toHaveLength(0);

    const withDeleted = await repo.find({
      where: Where.eq('id', 's1'),
      withDeleted: true,
    });
    expect(withDeleted).toHaveLength(1);

    await repo.restore(withDeleted[0]!);

    const visible = await repo.find({ where: Where.eq('id', 's1') });
    expect(visible).toHaveLength(1);
    expect(visible[0]?.dateRemoved).toBeNull();
  });

  it('findAndCount returns total without take', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'widget',
              entity: WidgetEntity,
              collection: 'widgets-count',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<WidgetEntity>>(
      getDynamicRepositoryToken('widget'),
    );

    await repo.create({ id: 'c1', title: 'One', dateCreated: new Date() });
    await repo.create({ id: 'c2', title: 'Two', dateCreated: new Date() });

    const [rows, total] = await repo.findAndCount({ take: 1 });
    expect(rows).toHaveLength(1);
    expect(total).toBe(2);
  });

  it('applies every predicate when a branch also targets a document id', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'owned-widget',
              entity: OwnedWidgetEntity,
              collection: 'owned-widgets-id-filter',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<OwnedWidgetEntity>>(
      getDynamicRepositoryToken('owned-widget'),
    );

    await repo.create({ id: 'private-1', title: 'Private', userId: 'actor-a' });

    const hidden = await repo.findOne({
      where: Where.and(
        Where.eq<OwnedWidgetEntity>('id', 'private-1'),
        Where.eq<OwnedWidgetEntity>('userId', 'actor-b'),
      ),
    });

    expect(hidden).toBeNull();
  });

  it('supports id IN together with additional predicates', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'owned-widget',
              entity: OwnedWidgetEntity,
              collection: 'owned-widgets-id-in',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<OwnedWidgetEntity>>(
      getDynamicRepositoryToken('owned-widget'),
    );

    await repo.create({ id: 'owned-a', title: 'A', userId: 'actor-a' });
    await repo.create({ id: 'owned-b', title: 'B', userId: 'actor-b' });
    await repo.create({ id: 'outside-set', title: 'C', userId: 'actor-a' });

    const rows = await repo.find({
      where: Where.and(
        Where.in<OwnedWidgetEntity>('id', ['owned-a', 'owned-b']),
        Where.eq<OwnedWidgetEntity>('userId', 'actor-a'),
      ),
    });

    expect(rows.map((row) => row.id)).toEqual(['owned-a']);
  });

  it('returns no rows for an empty id IN without falling back to a collection scan', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'owned-widget',
              entity: OwnedWidgetEntity,
              collection: 'owned-widgets-empty-id-in',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<OwnedWidgetEntity>>(
      getDynamicRepositoryToken('owned-widget'),
    );

    await repo.create({ id: 'existing', title: 'A', userId: 'actor-a' });

    await expect(
      repo.find({ where: Where.in<OwnedWidgetEntity>('id', []) }),
    ).resolves.toEqual([]);
  });

  it('rejects an empty id instead of dropping the id predicate', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'owned-widget',
              entity: OwnedWidgetEntity,
              collection: 'owned-widgets-empty-id',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<OwnedWidgetEntity>>(
      getDynamicRepositoryToken('owned-widget'),
    );

    await repo.create({ id: 'existing', title: 'A', userId: 'actor-a' });

    await expect(
      repo.find({
        where: Where.and(
          Where.in<OwnedWidgetEntity>('id', ['']),
          Where.eq<OwnedWidgetEntity>('userId', 'actor-a'),
        ),
      }),
    ).rejects.toThrow(/query the owned-widget repository/);
  });

  it('distinguishes missing fields from null for isNull and nin', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'widget',
              entity: WidgetEntity,
              collection: 'widgets-missing-null',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<WidgetEntity>>(
      getDynamicRepositoryToken('widget'),
    );

    await repo.create({ id: 'missing', title: 'Missing' });
    await repo.create({ id: 'null', title: 'Null', note: null });
    await repo.create({ id: 'kept', title: 'Kept', note: 'kept' });
    await repo.create({ id: 'blocked', title: 'Blocked', note: 'blocked' });

    await expect(repo.find({ where: Where.isNull('note') })).resolves.toEqual([
      expect.objectContaining({ id: 'null' }),
    ]);
    await expect(
      repo.find({ where: Where.notIn('note', ['blocked']) }),
    ).resolves.toEqual([expect.objectContaining({ id: 'kept' })]);
  });

  it('returns the generated id from upsert', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'widget',
              entity: WidgetEntity,
              collection: 'widget-upsert',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<WidgetEntity>>(
      getDynamicRepositoryToken('widget'),
    );

    const result = await repo.upsert({ title: 'Generated id' });

    expect(result.id).toEqual(expect.any(String));
    await expect(
      repo.findOne({ where: Where.eq('id', result.id) }),
    ).resolves.toMatchObject({ id: result.id, title: 'Generated id' });
  });

  it('merges repeated upserts with the same explicit id', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'widget',
              entity: WidgetEntity,
              collection: 'widget-explicit-upsert',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<WidgetEntity>>(
      getDynamicRepositoryToken('widget'),
    );
    const createdAt = new Date('2026-01-01T00:00:00.000Z');

    await repo.upsert({
      id: 'stable-id',
      title: 'First',
      dateCreated: createdAt,
    });
    await repo.upsert({ id: 'stable-id', title: 'Second' });

    await expect(repo.find()).resolves.toEqual([
      expect.objectContaining({
        id: 'stable-id',
        title: 'Second',
        dateCreated: createdAt,
      }),
    ]);
  });

  it('rejects create when the document id already exists', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'widget',
              entity: WidgetEntity,
              collection: 'widget-duplicate-create',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<WidgetEntity>>(
      getDynamicRepositoryToken('widget'),
    );

    await repo.create({ id: 'same-id', title: 'Original' });

    // The base adapter's create preflight finds the existing id before the
    // backend write would raise FirestoreDuplicateIdException.
    await expect(
      repo.create({ id: 'same-id', title: 'Replacement' }),
    ).rejects.toBeInstanceOf(EntityAlreadyExistsException);
    await expect(
      repo.findOne({ where: Where.eq('id', 'same-id') }),
    ).resolves.toMatchObject({ title: 'Original' });
  });

  it('uses every order clause as a deterministic tie-breaker', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'ordered-widget',
              entity: OrderedWidgetEntity,
              collection: 'ordered-widgets',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<OrderedWidgetEntity>>(
      getDynamicRepositoryToken('ordered-widget'),
    );

    await repo.create({ id: 'rank-2', group: 'same', rank: 2 });
    await repo.create({ id: 'rank-1', group: 'same', rank: 1 });

    const rows = await repo.find({
      order: [
        { field: 'group', order: SortOrder.ASC },
        { field: 'rank', order: SortOrder.ASC },
      ],
    });

    expect(rows.map((row) => row.id)).toEqual(['rank-1', 'rank-2']);
  });

  // alpha.16 checks every ordered field against the entity's columns
  // before the adapter sees the query, so a nested path is refused.
  it("uses the target registration's soft-delete field in a relation", async () => {
    class OverriddenTargetEntity {
      id!: string;
      archivedAt!: Date | null;
    }
    class RelatedSourceEntity {
      id!: string;
      targetId!: string;
      target?: OverriddenTargetEntity;
    }
    defineFirestoreEntity(OverriddenTargetEntity, {
      columns: ['id', 'archivedAt'],
    });
    defineFirestoreEntity(RelatedSourceEntity, {
      columns: ['id', 'targetId'],
      relations: {
        target: { target: () => OverriddenTargetEntity, from: 'targetId' },
      },
    });
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'overridden-target',
              entity: OverriddenTargetEntity,
              softDeleteField: 'archivedAt',
            },
            { key: 'related-source', entity: RelatedSourceEntity },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const metadataOf = (key: string) =>
      moduleRef.get<FirestoreRepository<object>>(getDynamicRepositoryToken(key))
        .metadata;
    const { columns } = metadataOf('overridden-target');
    expect(columns.find((column) => column.isRemoveDate)?.name).toBe(
      'archivedAt',
    );
    expect(metadataOf('related-source').relations?.[0]?.targetColumns).toEqual(
      columns,
    );
  });

  it('refuses to order by a nested field path', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'ordered-widget',
              entity: OrderedWidgetEntity,
              collection: 'ordered-widgets-nested',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<OrderedWidgetEntity>>(
      getDynamicRepositoryToken('ordered-widget'),
    );

    await repo.create({ id: 'low', group: 'same', nested: { rank: 1 } });
    await repo.create({ id: 'high', group: 'same', nested: { rank: 2 } });

    await expect(
      repo.find({
        order: [{ field: 'nested.rank', order: SortOrder.DESC }],
      }),
    ).rejects.toBeInstanceOf(UnknownColumnException);
  });

  it('excludes documents missing the ordered field', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'ordered-widget',
              entity: OrderedWidgetEntity,
              collection: 'ordered-widgets-missing',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<OrderedWidgetEntity>>(
      getDynamicRepositoryToken('ordered-widget'),
    );

    await repo.create({ id: 'missing', group: 'same' });
    await repo.create({ id: 'present', group: 'same', rank: 1 });

    const rows = await repo.find({
      order: [{ field: 'rank', order: SortOrder.ASC }],
    });

    expect(rows.map((row) => row.id)).toEqual(['present']);
  });

  it('materializes dateRemoved null on create so soft-delete lists stay server-pushable', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'soft-widget',
              entity: SoftWidgetEntity,
              collection: 'soft-widgets-materialize',
              softDeleteField: 'dateRemoved',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<SoftWidgetEntity>>(
      getDynamicRepositoryToken('soft-widget'),
    );

    await repo.create({ id: 'live', title: 'Live' });

    const found = await repo.findOne({ where: Where.eq('id', 'live') });
    expect(found).toMatchObject({ id: 'live', dateRemoved: null });
  });

  it('does not resurrect a soft-deleted row when update omits dateRemoved', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'soft-widget',
              entity: SoftWidgetEntity,
              collection: 'soft-widgets-no-resurrect',
              softDeleteField: 'dateRemoved',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<SoftWidgetEntity>>(
      getDynamicRepositoryToken('soft-widget'),
    );

    await repo.create({ id: 'gone', title: 'Gone' });
    const created = await repo.findOne({ where: Where.eq('id', 'gone') });
    await repo.softDelete(created!);

    // Upstream refuses a row that does not carry its delete date, before
    // the adapter writes anything.
    await expect(
      repo.update({ id: 'gone', title: 'patched' } as SoftWidgetEntity, {
        title: 'patched',
      }),
    ).rejects.toThrow(/holds no "dateRemoved"/);

    await expect(repo.find({ where: Where.eq('id', 'gone') })).resolves.toEqual(
      [],
    );
    await expect(
      repo.find({ where: Where.eq('id', 'gone'), withDeleted: true }),
    ).resolves.toEqual([
      expect.objectContaining({
        id: 'gone',
        title: 'Gone',
        dateRemoved: expect.any(Date),
      }),
    ]);
  });

  it('does not resurrect a soft-deleted row on upsert that omits dateRemoved', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'soft-widget',
              entity: SoftWidgetEntity,
              collection: 'soft-widgets-upsert-no-resurrect',
              softDeleteField: 'dateRemoved',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<SoftWidgetEntity>>(
      getDynamicRepositoryToken('soft-widget'),
    );

    await repo.create({ id: 'gone', title: 'Gone' });
    const created = await repo.findOne({ where: Where.eq('id', 'gone') });
    await repo.softDelete(created!);

    // Upstream refuses to mutate a soft-deleted row outright; there is no
    // escape hatch any more, so the row stays as it was.
    await expect(
      repo.upsert({ id: 'gone', title: 'upserted' }),
    ).rejects.toBeInstanceOf(SoftDeletedImmutableException);

    await expect(repo.find({ where: Where.eq('id', 'gone') })).resolves.toEqual(
      [],
    );
    await expect(
      repo.find({ where: Where.eq('id', 'gone'), withDeleted: true }),
    ).resolves.toEqual([
      expect.objectContaining({
        id: 'gone',
        title: 'Gone',
        dateRemoved: expect.any(Date),
      }),
    ]);
  });

  it('keeps an upserted new document visible in default lists', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'soft-widget',
              entity: SoftWidgetEntity,
              collection: 'soft-widgets-upsert-visible',
              softDeleteField: 'dateRemoved',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<SoftWidgetEntity>>(
      getDynamicRepositoryToken('soft-widget'),
    );

    const created = await repo.upsert({ id: 'fresh', title: 'Fresh' });
    expect(created).toMatchObject({ id: 'fresh', dateRemoved: null });

    await expect(repo.find()).resolves.toEqual([
      expect.objectContaining({ id: 'fresh' }),
    ]);
    await expect(repo.count()).resolves.toBe(1);
  });

  it('keeps a live document visible when replace omits the soft-delete field', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'soft-widget',
              entity: SoftWidgetEntity,
              collection: 'soft-widgets-replace-visible',
              softDeleteField: 'dateRemoved',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<SoftWidgetEntity>>(
      getDynamicRepositoryToken('soft-widget'),
    );

    await repo.create({ id: 'live', title: 'Live' });
    const live = await repo.findOne({ where: Where.eq('id', 'live') });

    await repo.replace(live!, { id: 'live', title: 'Replaced' });

    await expect(repo.find()).resolves.toEqual([
      expect.objectContaining({ id: 'live', title: 'Replaced' }),
    ]);
    await expect(repo.count()).resolves.toBe(1);
  });

  it('keeps a soft-deleted document deleted when replace omits the field', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'soft-widget',
              entity: SoftWidgetEntity,
              collection: 'soft-widgets-replace-deleted',
              softDeleteField: 'dateRemoved',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<SoftWidgetEntity>>(
      getDynamicRepositoryToken('soft-widget'),
    );

    await repo.create({ id: 'gone', title: 'Gone' });
    const created = await repo.findOne({ where: Where.eq('id', 'gone') });
    const removed = await repo.softDelete(created!);

    await expect(
      repo.replace(removed, { id: 'gone', title: 'Replaced' }),
    ).rejects.toBeInstanceOf(SoftDeletedImmutableException);

    await expect(repo.find()).resolves.toEqual([]);
    await expect(repo.find({ withDeleted: true })).resolves.toEqual([
      expect.objectContaining({ id: 'gone', title: 'Gone' }),
    ]);
  });

  it('does not resurrect when replace passes dateRemoved: undefined', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'soft-widget',
              entity: SoftWidgetEntity,
              collection: 'soft-widgets-replace-undefined',
              softDeleteField: 'dateRemoved',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<SoftWidgetEntity>>(
      getDynamicRepositoryToken('soft-widget'),
    );

    await repo.create({ id: 'gone', title: 'Gone' });
    const created = await repo.findOne({ where: Where.eq('id', 'gone') });
    const removed = await repo.softDelete(created!);

    await expect(
      repo.replace(removed, {
        id: 'gone',
        title: 'Replaced',
        dateRemoved: undefined,
      }),
    ).rejects.toBeInstanceOf(SoftDeletedImmutableException);

    await expect(repo.find()).resolves.toEqual([]);
    await expect(repo.find({ withDeleted: true })).resolves.toEqual([
      expect.objectContaining({
        id: 'gone',
        dateRemoved: expect.any(Date),
      }),
    ]);
  });

  it('does not resurrect when replace uses a hand-built entity without dateRemoved', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'soft-widget',
              entity: SoftWidgetEntity,
              collection: 'soft-widgets-replace-handbuilt',
              softDeleteField: 'dateRemoved',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<SoftWidgetEntity>>(
      getDynamicRepositoryToken('soft-widget'),
    );

    await repo.create({ id: 'gone', title: 'Gone' });
    const created = await repo.findOne({ where: Where.eq('id', 'gone') });
    await repo.softDelete(created!);

    await expect(
      repo.replace({ id: 'gone' } as SoftWidgetEntity, {
        id: 'gone',
        title: 'Replaced',
      }),
    ).rejects.toThrow(/holds no "dateRemoved"/);

    await expect(repo.find()).resolves.toEqual([]);
    await expect(repo.find({ withDeleted: true })).resolves.toEqual([
      expect.objectContaining({
        id: 'gone',
        title: 'Gone',
        dateRemoved: expect.any(Date),
      }),
    ]);
  });

  it('backfillSoftDeleteNull restores legacy docs missing the soft-delete field', async () => {
    const backend = new InMemoryFirestoreBackend();
    await backend.set('soft-widgets-backfill', 'legacy', {
      id: 'legacy',
      title: 'Legacy',
    });
    await backend.set('soft-widgets-backfill', 'already', {
      id: 'already',
      title: 'Already',
      dateRemoved: null,
    });

    const patched = await backfillSoftDeleteNull({
      backend,
      collection: 'soft-widgets-backfill',
      softDeleteField: 'dateRemoved',
    });
    expect(patched).toBe(1);
    expect(await backend.get('soft-widgets-backfill', 'legacy')).toMatchObject({
      dateRemoved: null,
    });
  });

  it('pushes soft-delete exclusion as a server filter so take/count stay on the backend', async () => {
    const backend = new InMemoryFirestoreBackend();
    const queryBranch = vi.spyOn(backend, 'queryBranch');
    const countBranch = vi.spyOn(backend, 'countBranch');

    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'soft-widget',
              entity: SoftWidgetEntity,
              collection: 'soft-widgets-pushdown',
              softDeleteField: 'dateRemoved',
            },
          ],
          { backend },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<SoftWidgetEntity>>(
      getDynamicRepositoryToken('soft-widget'),
    );

    await repo.create({ id: 'a', title: 'A' });
    await repo.create({ id: 'b', title: 'B' });
    await repo.create({ id: 'c', title: 'C' });
    const doomed = await repo.findOne({ where: Where.eq('id', 'c') });
    await repo.softDelete(doomed!);

    queryBranch.mockClear();
    countBranch.mockClear();

    const page = await repo.find({
      order: [{ field: 'title', order: SortOrder.ASC }],
      take: 1,
    });
    expect(page).toHaveLength(1);
    expect(page[0]?.id).toBe('a');

    expect(queryBranch).toHaveBeenCalled();
    const queryCall = queryBranch.mock.calls[0]?.[1];
    expect(queryCall?.take).toBe(1);
    expect(queryCall?.branch.postFilters).toEqual([]);
    expect(queryCall?.branch.filters).toContainEqual({
      field: 'dateRemoved',
      op: '==',
      value: null,
    });

    const total = await repo.count();
    expect(total).toBe(2);
    expect(countBranch).toHaveBeenCalled();
    const countCall = countBranch.mock.calls[0]?.[1];
    expect(countCall?.postFilters).toEqual([]);
    expect(countCall?.filters).toContainEqual({
      field: 'dateRemoved',
      op: '==',
      value: null,
    });
  });

  it('excludes legacy soft-delete docs that omit the field (no materialize)', async () => {
    const backend = new InMemoryFirestoreBackend();
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'soft-widget',
              entity: SoftWidgetEntity,
              collection: 'soft-widgets-missing-field',
              softDeleteField: 'dateRemoved',
            },
          ],
          { backend },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<SoftWidgetEntity>>(
      getDynamicRepositoryToken('soft-widget'),
    );

    await backend.set('soft-widgets-missing-field', 'legacy', {
      id: 'legacy',
      title: 'Legacy',
    });

    await expect(repo.find()).resolves.toEqual([]);
    await expect(repo.find({ withDeleted: true })).resolves.toEqual([
      expect.objectContaining({ id: 'legacy' }),
    ]);
  });

  it('derives the document id from uniqueDocumentIdField', async () => {
    class BucketEntity {
      id!: string;
      bucketKey!: string;
      title!: string;
    }
    defineFirestoreEntity(BucketEntity, {
      columns: ['id', 'bucketKey', 'title'],
    });

    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'bucket',
              entity: BucketEntity,
              collection: 'buckets-unique',
              uniqueDocumentIdField: 'bucketKey',
            },
          ],
          { backend: new InMemoryFirestoreBackend() },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<BucketEntity>>(
      getDynamicRepositoryToken('bucket'),
    );

    const created = await repo.create({
      bucketKey: 'tenant-a-orders',
      title: 'Orders',
    });
    expect(created.id).toBe('tenant-a-orders');
    await expect(
      repo.findOne({ where: Where.eq('id', 'tenant-a-orders') }),
    ).resolves.toMatchObject({ title: 'Orders' });
  });

  it('refuses composite uniqueConstraints at boot', () => {
    expect(() =>
      FirestoreRepositoryModule.register(
        [
          {
            key: 'widget',
            entity: WidgetEntity,
            uniqueConstraints: [['title', 'note']],
          },
        ],
        { backend: new InMemoryFirestoreBackend() },
      ),
    ).toThrow(/composite unique constraint/);
  });

  it('createMany uses writeBatch outside a transaction', async () => {
    const backend = new InMemoryFirestoreBackend();
    const writeBatch = vi.spyOn(backend, 'writeBatch');

    const moduleRef = await Test.createTestingModule({
      imports: [
        ...firestoreRepositories(
          [
            {
              key: 'widget',
              entity: WidgetEntity,
              collection: 'widgets-batch-create',
            },
          ],
          { backend },
        ),
      ],
    }).compile();

    const repo = moduleRef.get<RepositoryInterface<WidgetEntity>>(
      getDynamicRepositoryToken('widget'),
    );

    const created = await repo.createMany([
      { id: 'b1', title: 'One' },
      { id: 'b2', title: 'Two' },
    ]);
    expect(created).toHaveLength(2);
    expect(writeBatch).toHaveBeenCalled();
    await expect(repo.find()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'b1' }),
        expect.objectContaining({ id: 'b2' }),
      ]),
    );
  });
});
