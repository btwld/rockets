import { describe, it, expect } from 'vitest';
import { Test } from '@nestjs/testing';
import { getDynamicRepositoryToken } from '@concepta/nestjs-repository';
import { AfterCreateReloadHook } from './after-create-reload.hook';
import { AfterUpdateReloadHook } from './after-update-reload.hook';
import type { EntityHookContext } from './entity-hook';

interface FakeWidget {
  id: string;
  name: string;
  /** Joined relation that `save()` does not return — only present after reload. */
  category?: { id: string; label: string };
}

class FakeWidgetRepo {
  lastOptions: Record<string, unknown> | undefined;
  calls = 0;

  /**
   * Only what the reload reads: the primary key, a relation the store
   * joins and one it federates.
   */
  readonly metadata = {
    columns: [{ name: this.primary, isPrimary: true }],
    relations: [
      { name: 'category', federated: false },
      { name: 'owner', federated: true },
    ],
  };

  constructor(
    private readonly rows: FakeWidget[],
    private readonly primary: string = 'id',
  ) {}

  /**
   * Stubs the `Where.eq(primary, ...)` shape: reads the one condition's
   * value and returns the matching row. Keeps the test focused on the
   * hook's branching, not on Where AST internals.
   */
  async findOne(options: unknown): Promise<FakeWidget | null> {
    this.calls++;
    this.lastOptions = options as Record<string, unknown>;
    const where = (options as { where: { field?: string; value?: unknown } })
      .where;
    const key = where?.field === this.primary ? where.value : undefined;
    return (
      this.rows.find(
        (r) => (r as unknown as Record<string, unknown>)[this.primary] === key,
      ) ?? null
    );
  }
}

// Stub entity classes — fields declared so the classes structurally
// satisfy `Type<FakeWidget>` for the `.for<FakeWidget>(WidgetEntity)`
// overload picked by the generic.
class WidgetEntity {
  id!: string;
  name!: string;
}
class GadgetEntity {
  id!: string;
  name!: string;
}
class PetTagEntity {
  id!: string;
  name!: string;
}

describe('AfterCreateReloadHook.for()', () => {
  it('returns the same subclass for identical entity classes', () => {
    const A = AfterCreateReloadHook.for(WidgetEntity);
    const B = AfterCreateReloadHook.for(WidgetEntity);
    expect(A).toBe(B);
  });

  it('returns different subclasses for different entity classes', () => {
    const A = AfterCreateReloadHook.for(WidgetEntity);
    const B = AfterCreateReloadHook.for(GadgetEntity);
    expect(A).not.toBe(B);
  });

  it('returns different subclasses for different joins', () => {
    const A = AfterCreateReloadHook.for(WidgetEntity);
    const B = AfterCreateReloadHook.for(WidgetEntity, [
      { relation: 'category' },
    ]);
    expect(A).not.toBe(B);
    expect(
      AfterCreateReloadHook.for(WidgetEntity, [{ relation: 'category' }]),
    ).toBe(B);
  });

  it('names the subclass after the entity class', () => {
    const Sub = AfterCreateReloadHook.for(PetTagEntity);
    expect(Sub.name).toBe('AfterCreateReloadHook_PetTagEntity');
  });
});

describe('AfterCreateReloadHook.afterCreate', () => {
  async function buildHook(
    rows: FakeWidget[],
    joins: { relation: string }[] = [],
    primary = 'id',
  ): Promise<{
    hook: AfterCreateReloadHook<FakeWidget>;
    repo: FakeWidgetRepo;
  }> {
    const Sub = AfterCreateReloadHook.for<FakeWidget>(WidgetEntity, joins);
    const repo = new FakeWidgetRepo(rows, primary);
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: getDynamicRepositoryToken('widget'), useValue: repo },
        Sub,
      ],
    }).compile();
    return { hook: moduleRef.get(Sub), repo };
  }

  it('returns the unchanged entity when id is missing', async () => {
    const { hook } = await buildHook([]);
    const created = { name: 'no-id' } as unknown as FakeWidget;
    const out = await hook.afterCreate(created);
    expect(out).toBe(created);
  });

  it('returns the unchanged entity when no row reloads', async () => {
    const { hook } = await buildHook([]);
    const created: FakeWidget = { id: 'w1', name: 'orig' };
    const out = await hook.afterCreate(created);
    expect(out).toBe(created);
    expect(out.category).toBeUndefined();
  });

  it('mutates the original instance with reloaded fields (joined relation populated)', async () => {
    const { hook } = await buildHook([
      {
        id: 'w1',
        name: 'reloaded-name',
        category: { id: 'c1', label: 'CategoryOne' },
      },
    ]);
    const created: FakeWidget = { id: 'w1', name: 'orig' };
    const out = await hook.afterCreate(created);
    expect(out).toBe(created); // same reference (preserve strategy)
    expect(out.category).toEqual({ id: 'c1', label: 'CategoryOne' });
    expect(out.name).toBe('reloaded-name');
  });

  it('reloads with the joins it was bound to', async () => {
    const { hook, repo } = await buildHook(
      [{ id: 'w1', name: 'orig' }],
      [{ relation: 'category' }],
    );
    await hook.afterCreate({ id: 'w1', name: 'orig' });
    expect(repo.lastOptions?.join).toEqual([{ relation: 'category' }]);
  });

  it('leaves out joins a single-row read cannot load', async () => {
    const { hook, repo } = await buildHook(
      [{ id: 'w1', name: 'orig' }],
      [{ relation: 'category' }, { relation: 'owner' }, { relation: 'nope' }],
    );
    await hook.afterCreate({ id: 'w1', name: 'orig' });
    expect(repo.lastOptions?.join).toEqual([{ relation: 'category' }]);
  });

  it('reloads by a primary key that is not `id`', async () => {
    const { hook } = await buildHook(
      [
        {
          code: 7,
          name: 'reloaded',
          category: { id: 'c1', label: 'One' },
        } as unknown as FakeWidget,
      ],
      [{ relation: 'category' }],
      'code',
    );
    const created = { code: 7, name: 'orig' } as unknown as FakeWidget;
    const out = await hook.afterCreate(created);
    expect(out.category).toEqual({ id: 'c1', label: 'One' });
  });

  /**
   * The reload must join the create's transaction. `getRepo(ctx)` on the
   * TypeORM adapter returns the transaction's repository only when the
   * context carries `TrxCtx`; without it the read goes through a
   * different `EntityManager` and, on any driver that gives a
   * transaction its own connection, cannot see the uncommitted row — the
   * joined relation then vanishes from the create response with no error.
   *
   * Asserted here rather than over HTTP because in-memory SQLite shares
   * one connection between the transaction and the default repository,
   * so an e2e passes either way.
   */
  it('forwards the hook context to the reload read', async () => {
    const { hook, repo } = await buildHook([{ id: 'w1', name: 'reloaded' }]);
    // Controlled mock of the hook context: only its identity matters
    // here, since the assertion is that the same object reaches the
    // repository rather than being dropped.
    const ctx = {
      entity: 'widget',
      operation: 'create',
      action: 'create',
      params: {},
      query: {},
      options: {},
      with: () => undefined,
      supports: () => false,
    } as unknown as EntityHookContext;

    await hook.afterCreate({ id: 'w1', name: 'orig' }, ctx);

    expect(repo.lastOptions?.ctx).toBe(ctx);
  });

  it('drops a column the read view hid — hidden columns do not reappear on create', async () => {
    // The docstring promise this pins: `created` (raw save() result)
    // carries `secret`; the reloaded read view — where a read hook
    // deleted it — does not. Assign alone cannot remove a key, so the
    // hidden column leaked on exactly the response the reload exists to
    // sanitise.
    const { hook } = await buildHook([{ id: 'w1', name: 'clean' }]);
    const created = {
      id: 'w1',
      name: 'raw',
      secret: 'MUST-NOT-REAPPEAR',
    } as unknown as FakeWidget;

    const out = (await hook.afterCreate(created)) as unknown as Record<
      string,
      unknown
    >;

    expect(out.name).toBe('clean');
    expect('secret' in out).toBe(false);
    expect(out as unknown).toBe(created);
  });
});

describe('AfterUpdateReloadHook', () => {
  async function buildHook(
    rows: FakeWidget[],
    joins: { relation: string }[],
  ): Promise<{
    hook: AfterUpdateReloadHook<FakeWidget>;
    repo: FakeWidgetRepo;
  }> {
    const Sub = AfterUpdateReloadHook.for<FakeWidget>(
      WidgetEntity,
      'widget',
      joins,
    );
    const repo = new FakeWidgetRepo(rows);
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: getDynamicRepositoryToken('widget'), useValue: repo },
        Sub,
      ],
    }).compile();
    return { hook: moduleRef.get(Sub), repo };
  }

  const reloaded: FakeWidget = {
    id: 'w1',
    name: 'saved',
    category: { id: 'c1', label: 'One' },
  };

  it('caches one subclass per entity, repository key and joins', () => {
    const joins = [{ relation: 'category' }];
    const A = AfterUpdateReloadHook.for(WidgetEntity, 'widget', joins);
    expect(AfterUpdateReloadHook.for(WidgetEntity, 'widget', joins)).toBe(A);
    expect(AfterUpdateReloadHook.for(WidgetEntity, 'other', joins)).not.toBe(A);
    expect(AfterUpdateReloadHook.for(WidgetEntity, 'widget', [])).not.toBe(A);
  });

  it('reloads an update and a replace with its joins and the hook context', async () => {
    const { hook, repo } = await buildHook(
      [reloaded],
      [{ relation: 'category' }],
    );
    // Controlled mock of the hook context: only its identity matters.
    const ctx = { entity: 'widget' } as unknown as EntityHookContext;

    const updated = await hook.afterUpdate({ id: 'w1', name: 'saved' }, ctx);
    expect(updated.category).toEqual(reloaded.category);
    expect(repo.lastOptions?.join).toEqual([{ relation: 'category' }]);
    expect(repo.lastOptions?.ctx).toBe(ctx);

    const replaced = await hook.afterReplace({ id: 'w1', name: 'saved' }, ctx);
    expect(replaced.category).toEqual(reloaded.category);
    expect(repo.calls).toBe(2);
  });

  it('skips the read when the store cannot load any of its joins', async () => {
    const { hook, repo } = await buildHook([reloaded], [{ relation: 'owner' }]);
    const row: FakeWidget = { id: 'w1', name: 'saved' };

    expect(await hook.afterUpdate(row)).toBe(row);
    expect(repo.calls).toBe(0);
  });
});
