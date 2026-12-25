import { describe, it, expect } from 'vitest';
import {
  ExecutionContext,
  NotFoundException,
  type PlainLiteralObject,
  Type,
  UnauthorizedException,
} from '@nestjs/common';
import {
  getDynamicRepositoryToken,
  RepoHook,
  RowScopeCtx,
} from '@concepta/nestjs-repository';
import {
  AppContextHost,
  HooksCtx,
  Operation,
  OverlayImmutableException,
} from '@concepta/nestjs-core';
import { Test } from '@nestjs/testing';
import { PathScopeGuard } from './path-scope.guard';
import { EntityHook, PassthroughEntityHookBase } from '../hooks/entity-hook';
import { ActorCtx } from '@concepta/nestjs-core';
import {
  ROCKETS_ROW_SCOPE_TOKEN,
  type RocketsRowScopeResolver,
} from '../interceptors/row-scope.overlay';
import { getCrudContext, getRowScope } from '../../utils/get-actor.helper';

interface FakeParent {
  id: string;
  userId: string;
}

class FakeParentRepo {
  lastOptions: Record<string, unknown> | undefined;

  constructor(private readonly rows: FakeParent[]) {}

  /**
   * The guard builds a `Where.and(Where.eq('id'), Where.eq(ownerColumn))`
   * AST. We don't reimplement Where here — we walk the AST keys we know
   * the guard sets via the public `Where.eq` constructor (`field`,
   * `value`) and run an in-memory match. That keeps the test focused on
   * the guard's branching, not on Where AST internals.
   */
  async findOne(options: unknown): Promise<FakeParent | null> {
    this.lastOptions = options as Record<string, unknown>;
    const where = (options as { where: { conditions?: unknown[] } }).where;
    const flatten = (node: unknown): { field: string; value: unknown }[] => {
      if (
        node &&
        typeof node === 'object' &&
        'conditions' in node &&
        Array.isArray((node as { conditions: unknown[] }).conditions)
      ) {
        return (node as { conditions: unknown[] }).conditions.flatMap(flatten);
      }
      const cond = node as { field?: string; value?: unknown };
      return cond?.field !== undefined
        ? [{ field: cond.field, value: cond.value }]
        : [];
    };
    const eqs = flatten(where);
    const id = eqs.find((c) => c.field === 'id')?.value;
    const userId = eqs.find((c) => c.field === 'userId')?.value;
    return this.rows.find((r) => r.id === id && r.userId === userId) ?? null;
  }
}

class FakeParentEntity implements FakeParent {
  id!: string;
  userId!: string;
}

@EntityHook({ entity: FakeParentEntity })
class FakeParentHook extends PassthroughEntityHookBase<FakeParent> {}

function buildExecutionContext(req: unknown): ExecutionContext {
  return {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req }),
  } as unknown as ExecutionContext;
}

describe('PathScopeGuard.for()', () => {
  it('returns the same subclass for identical (param, key, column) triples', () => {
    const A = PathScopeGuard.for('petId', 'pet', 'userId');
    const B = PathScopeGuard.for('petId', 'pet', 'userId');
    expect(A).toBe(B);
  });

  it('returns different subclasses for different triples', () => {
    const A = PathScopeGuard.for('petId', 'pet', 'userId');
    const B = PathScopeGuard.for('petId', 'pet', 'orgId');
    const C = PathScopeGuard.for('parentId', 'pet', 'userId');
    expect(A).not.toBe(B);
    expect(A).not.toBe(C);
    expect(B).not.toBe(C);
  });

  it('returns different subclasses for different parent hook sets', () => {
    const A = PathScopeGuard.for('petId', 'pet', 'userId', 'id', []);
    const B = PathScopeGuard.for('petId', 'pet', 'userId', 'id', [
      FakeParentHook,
    ]);
    expect(A).not.toBe(B);
    expect(
      PathScopeGuard.for('petId', 'pet', 'userId', 'id', [FakeParentHook]),
    ).toBe(B);
  });

  it('names the subclass using the binding triple', () => {
    const Sub = PathScopeGuard.for('petId', 'pet', 'userId');
    expect(Sub.name).toBe('PathScopeGuard_petId_pet_userId');
  });
});

describe('PathScopeGuard.canActivate', () => {
  const parentRows: FakeParent[] = [
    { id: 'p1', userId: 'u1' },
    { id: 'p2', userId: 'u2' },
  ];

  async function buildGuard(
    parentHooks: readonly Type[] = [],
    parentSelect?: readonly string[],
    rowScope?: RocketsRowScopeResolver,
    { owner }: { readonly owner: boolean } = { owner: true },
  ): Promise<{ guard: PathScopeGuard; repo: FakeParentRepo }> {
    const Sub = PathScopeGuard.for(
      'petId',
      'pet',
      owner ? 'userId' : undefined,
      'id',
      parentHooks,
      parentSelect,
    );
    const repoToken = getDynamicRepositoryToken('pet');
    const repo = new FakeParentRepo(parentRows);
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: repoToken, useValue: repo },
        ...(parentHooks as Type[]),
        ...(rowScope
          ? [{ provide: ROCKETS_ROW_SCOPE_TOKEN, useValue: rowScope }]
          : []),
        Sub,
      ],
    }).compile();
    return { guard: moduleRef.get<PathScopeGuard>(Sub), repo };
  }

  it('throws 401 when no authenticated actor on the request', async () => {
    const { guard } = await buildGuard();
    const ctx = buildExecutionContext({ params: { petId: 'p1' } });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('throws 404 when the parent param is missing', async () => {
    const { guard } = await buildGuard();
    const ctx = buildExecutionContext({ user: { id: 'u1' }, params: {} });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('throws 404 when the parent does not exist (cannot probe existence)', async () => {
    const { guard } = await buildGuard();
    const ctx = buildExecutionContext({
      user: { id: 'u1' },
      params: { petId: 'does-not-exist' },
    });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('throws 404 when the parent exists but belongs to a different actor', async () => {
    const { guard } = await buildGuard();
    const ctx = buildExecutionContext({
      user: { id: 'u1' },
      params: { petId: 'p2' }, // owned by u2
    });
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('returns true when actor owns the parent', async () => {
    const { guard } = await buildGuard();
    const ctx = buildExecutionContext({
      user: { id: 'u1' },
      params: { petId: 'p1' },
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  // #45: a parent lookup made without `ctx` runs with every parent hook
  // disabled, so a parent hidden by a retention/tenant hook stays
  // reachable through its children.
  it('forwards a hook context carrying the parent hooks and the actor', async () => {
    const { guard, repo } = await buildGuard([FakeParentHook]);
    const ctx = buildExecutionContext({
      user: { id: 'u1' },
      params: { petId: 'p1' },
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);

    const forwarded = repo.lastOptions?.ctx as AppContextHost | undefined;
    expect(forwarded).toBeDefined();
    expect(forwarded?.with(HooksCtx).hooks).toEqual([
      { hook: FakeParentHook, type: RepoHook.KEY },
    ]);
    expect(forwarded?.with(ActorCtx)).toEqual({
      kind: 'role' as const,
      roles: [],
      userId: 'u1',
    });
    // Hooks may inspect columns the pk-only projection would omit.
    expect(repo.lastOptions?.select).toBeUndefined();
  });

  // The guard runs before interceptors, so nothing else can put the row
  // scope on the context it builds. Without it a tenant-scoped parent
  // resolves to no tenant and every nested route answers 404.
  it('forwards the row scope mapped from the user, immutable', async () => {
    const { guard, repo } = await buildGuard(
      [FakeParentHook],
      undefined,
      (user) => ({ dealerIds: user.claims?.dealers }),
    );
    const ctx = buildExecutionContext({
      user: { id: 'u1', claims: { dealers: ['d1'] } },
      params: { petId: 'p1' },
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);

    const forwarded = repo.lastOptions?.ctx as AppContextHost;
    expect(getRowScope(forwarded)).toEqual({ dealerIds: ['d1'] });
    expect(() =>
      forwarded.defineOverlay(RowScopeCtx, { dealerIds: ['d2'] }),
    ).toThrow(OverlayImmutableException);
  });

  it('forwards an empty row scope, not a missing one, without a user', async () => {
    const { guard, repo } = await buildGuard(
      [FakeParentHook],
      undefined,
      () => ({ dealerIds: ['d1'] }),
      // With an owner check the guard would answer 401 first.
      { owner: false },
    );
    const ctx = buildExecutionContext({ params: { petId: 'p1' } });
    // The fake repository matches on the owner too, so it finds nothing.
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      NotFoundException,
    );

    const forwarded = repo.lastOptions?.ctx as AppContextHost;
    expect(forwarded.supports(RowScopeCtx)).toBe(true);
    expect(getRowScope(forwarded)).toEqual({});
  });

  it('forwards no row scope when the app does not set `rowScope`', async () => {
    const { guard, repo } = await buildGuard([FakeParentHook]);
    const ctx = buildExecutionContext({
      user: { id: 'u1' },
      params: { petId: 'p1' },
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);

    const forwarded = repo.lastOptions?.ctx as AppContextHost;
    expect(forwarded.supports(RowScopeCtx)).toBe(false);
  });

  // Without these own properties `getCrudContext(ctx)` returns undefined
  // and every hook gated on it — including the framework's own
  // `PathScopeHook` — silently no-ops on the parent lookup.
  it('the forwarded context narrows to a CRUD context for the parent read', async () => {
    const { guard, repo } = await buildGuard([FakeParentHook]);
    const ctx = buildExecutionContext({
      user: { id: 'u1' },
      // A nested route carries the ancestors' params too; `id` is the
      // CHILD's until the guard rebinds it to the row it looks up.
      params: { petId: 'p1', id: 'some-child', ownerId: 'o9' },
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);

    const crudCtx = getCrudContext(
      repo.lastOptions?.ctx as PlainLiteralObject | undefined,
    );
    expect(crudCtx).toBeDefined();
    expect(crudCtx?.entity).toBe('pet');
    expect(crudCtx?.operation).toBe(Operation.Read);
    expect(crudCtx?.params).toEqual({
      petId: 'p1',
      ownerId: 'o9',
      id: 'p1',
    });
  });

  // A parent that declares a non-`id` primary has hooks reading that
  // key; writing `id` would leave a scoping hook looking at a key that
  // is never set, which means unscoped rather than merely broken.
  it("binds the parent's own primary param name, not a hardcoded `id`", async () => {
    const Sub = PathScopeGuard.for(
      'petId',
      'pet',
      'userId',
      'id',
      [FakeParentHook],
      undefined,
      'code',
    );
    const repoToken = getDynamicRepositoryToken('pet');
    const repo = new FakeParentRepo(parentRows);
    const moduleRef = await Test.createTestingModule({
      providers: [{ provide: repoToken, useValue: repo }, FakeParentHook, Sub],
    }).compile();
    const guard = moduleRef.get<PathScopeGuard>(Sub);

    await expect(
      guard.canActivate(
        buildExecutionContext({
          user: { id: 'u1' },
          params: { petId: 'p1', id: 'some-child' },
        }),
      ),
    ).resolves.toBe(true);

    const crudCtx = getCrudContext(
      repo.lastOptions?.ctx as PlainLiteralObject | undefined,
    );
    expect(crudCtx?.params).toEqual({
      petId: 'p1',
      id: 'some-child',
      code: 'p1',
    });
  });

  it('honours an explicit parentSelect over the hook-driven full read', async () => {
    const { guard, repo } = await buildGuard(
      [FakeParentHook],
      ['id', 'userId'],
    );
    const ctx = buildExecutionContext({
      user: { id: 'u1' },
      params: { petId: 'p1' },
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(repo.lastOptions?.select).toEqual(['id', 'userId']);
  });

  it('keeps the pk-only projection and sends no context when the parent has no hooks', async () => {
    const { guard, repo } = await buildGuard();
    const ctx = buildExecutionContext({
      user: { id: 'u1' },
      params: { petId: 'p1' },
    });
    await expect(guard.canActivate(ctx)).resolves.toBe(true);

    expect(repo.lastOptions?.ctx).toBeUndefined();
    expect(repo.lastOptions?.select).toEqual(['id']);
  });
});
