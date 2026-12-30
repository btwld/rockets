import { describe, it, expect, vi } from 'vitest';
import { Where, type RepositoryInterface } from '@concepta/rockets-core';
import type { RocketsAuthUserMetadataEntityInterface } from '../../interfaces/rockets-auth-user-metadata-entity.interface';
import { UserMetadataRepository } from './user-metadata.repository';

// Auth's contract requires only `id` and `userId`; every other column is
// the application's and must pass through untouched.
type Row = RocketsAuthUserMetadataEntityInterface & {
  bio?: string | null;
  firstName?: string | null;
};

// A legacy row: its primary key is independent of `userId`.
const stored = (): Row => ({
  id: 'meta-legacy',
  userId: 'owner',
  bio: 'old',
  firstName: 'kept',
});

function repositoryWith(existing: Row | null) {
  const findOne = vi.fn(async (_options: object) => existing);
  const update = vi.fn(async (row: Row, data: object, _options: object) => ({
    ...row,
    ...data,
  }));
  const create = vi.fn(async (data: object, _options: object) => ({
    id: 'meta-new',
    userId: 'unset',
    ...data,
  }));
  // Controlled mock shape: only the three methods under test exist.
  const repo = {
    findOne,
    update,
    create,
  } as unknown as RepositoryInterface<Row>;
  return { repo, findOne, update, create };
}

const ctxOf = (options: object): unknown => (options as { ctx?: unknown }).ctx;

async function run(existing: Row | null, data: object, ctx: object = {}) {
  const mocks = repositoryWith(existing);
  const result = await new UserMetadataRepository(mocks.repo).save(
    ctx,
    'owner',
    data,
  );
  return { ...mocks, result };
}

describe('UserMetadataRepository (auth binding of the core writer)', () => {
  it('rejects a non-string owner before the lookup', async () => {
    const { repo, findOne } = repositoryWith(null);
    const metadata = new UserMetadataRepository(repo);

    // @ts-expect-error JavaScript callers can supply an invalid owner.
    await expect(metadata.findByUserId({}, 42)).rejects.toThrow(TypeError);
    expect(findOne).not.toHaveBeenCalled();
  });

  it('finds by userId with the exact ctx', async () => {
    const ctx = {};
    const { repo, findOne } = repositoryWith(stored());

    const row = await new UserMetadataRepository(repo).findByUserId(
      ctx,
      'owner',
    );

    expect(row).toEqual(stored());
    expect(findOne.mock.calls[0][0]).toEqual({
      where: Where.eq<Row>('userId', 'owner'),
      ctx,
    });
    expect(ctxOf(findOne.mock.calls[0][0])).toBe(ctx);
  });

  it('creates from the sanitized fields and returns the full row', async () => {
    const { create, update, result } = await run(null, { bio: 'hi' });

    expect(update).not.toHaveBeenCalled();
    expect(create.mock.calls[0][0]).toEqual({ bio: 'hi', userId: 'owner' });
    expect(result).toEqual({ id: 'meta-new', userId: 'owner', bio: 'hi' });
  });

  it('patches only the supplied fields and preserves the rest', async () => {
    const existing = stored();
    const { update, result } = await run(existing, { bio: 'new' });

    expect(update.mock.calls[0][0]).toBe(existing);
    expect(update.mock.calls[0][1]).toEqual({ bio: 'new', userId: 'owner' });
    expect(result).toEqual({ ...existing, bio: 'new' });
  });

  // An `id` would send the update at another row, a `userId` would move
  // this one; the audit columns are the store's.
  const allManaged = {
    id: 'foreign-row',
    userId: 'someone-else',
    dateCreated: new Date(0),
    dateUpdated: new Date(0),
    dateDeleted: new Date(0),
    version: 99,
    bio: 'hi',
  };

  it('drops every managed field and pins userId when updating', async () => {
    const { update, result } = await run(stored(), allManaged);

    expect(update.mock.calls[0][1]).toEqual({ bio: 'hi', userId: 'owner' });
    expect(result).toMatchObject({ id: 'meta-legacy', userId: 'owner' });
  });

  it('drops every managed field and pins userId when creating', async () => {
    const { create } = await run(null, allManaged);

    expect(create.mock.calls[0][0]).toEqual({ bio: 'hi', userId: 'owner' });
  });

  it('strips top-level undefined on both branches', async () => {
    const updating = await run(stored(), { bio: undefined, firstName: 'x' });
    expect(updating.update.mock.calls[0][1]).toStrictEqual({
      firstName: 'x',
      userId: 'owner',
    });
    expect(updating.result).toMatchObject({ bio: 'old' });

    const creating = await run(null, { bio: undefined, firstName: 'x' });
    expect(creating.create.mock.calls[0][0]).toStrictEqual({
      firstName: 'x',
      userId: 'owner',
    });
  });

  it('keeps an intentional null on both branches', async () => {
    const updating = await run(stored(), { bio: null });
    expect(updating.update.mock.calls[0][1]).toEqual({
      bio: null,
      userId: 'owner',
    });

    const creating = await run(null, { bio: null });
    expect(creating.create.mock.calls[0][0]).toEqual({
      bio: null,
      userId: 'owner',
    });
  });

  it('forwards the exact ctx to every repository call', async () => {
    const ctx = { request: 'r1' };

    const updating = await run(stored(), { bio: 'new' }, ctx);
    expect(ctxOf(updating.findOne.mock.calls[0][0])).toBe(ctx);
    expect(ctxOf(updating.update.mock.calls[0][2])).toBe(ctx);

    const creating = await run(null, { bio: 'new' }, ctx);
    expect(ctxOf(creating.findOne.mock.calls[0][0])).toBe(ctx);
    expect(ctxOf(creating.create.mock.calls[0][1])).toBe(ctx);
  });

  it('createOrUpdate is the same writer as save', async () => {
    const { repo, create } = repositoryWith(null);
    // An app column auth's minimal row type does not declare.
    const data = { userId: 'someone-else', bio: undefined };

    await new UserMetadataRepository(repo).createOrUpdate({}, 'owner', data);

    expect(create.mock.calls[0][0]).toStrictEqual({ userId: 'owner' });
  });
});
