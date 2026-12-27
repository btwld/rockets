import { describe, it, expect, vi } from 'vitest';
import { Where, type RepositoryInterface } from '@concepta/nestjs-repository';
import type { UserMetadataEntityInterface } from '../../../domain/interfaces/user-metadata.interface';
import { UpsertUserMetadataCommand } from '../impl/upsert-user-metadata.command';
import { UpsertUserMetadataHandler } from './upsert-user-metadata.handler';

type Row = UserMetadataEntityInterface & {
  nickname?: string | null;
  bio?: string | null;
};

const stored = (overrides: Partial<Row> = {}): Row => ({
  // A legacy row: its primary key is independent of `userId`.
  id: 'meta-legacy',
  userId: 'owner',
  dateCreated: new Date('2026-01-01T00:00:00Z'),
  dateUpdated: new Date('2026-01-01T00:00:00Z'),
  dateDeleted: null,
  version: 3,
  nickname: 'old',
  bio: 'kept',
  ...overrides,
});

function repositoryWith(existing: Row | null) {
  const findOne = vi.fn(async (_options: object) => existing);
  const update = vi.fn(async (row: Row, data: object, _options: object) => ({
    ...row,
    ...data,
    version: row.version + 1,
  }));
  const create = vi.fn(async (data: object, _options: object) => ({
    ...stored(),
    id: 'meta-new',
    nickname: undefined,
    bio: undefined,
    version: 1,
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
  const result = await new UpsertUserMetadataHandler(mocks.repo).execute(
    new UpsertUserMetadataCommand(ctx, 'owner', data),
  );
  return { ...mocks, result };
}

describe('UpsertUserMetadataHandler', () => {
  it('rejects a non-string owner before reading or writing metadata', async () => {
    const { repo, findOne, create, update } = repositoryWith(null);
    const handler = new UpsertUserMetadataHandler(repo);
    // @ts-expect-error JavaScript callers can supply an invalid owner.
    const command = new UpsertUserMetadataCommand({}, ['owner'], {});

    await expect(handler.execute(command)).rejects.toThrow(TypeError);
    expect(findOne).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('creates from the sanitized fields and returns the full row', async () => {
    const { create, update, result } = await run(null, { nickname: 'neo' });

    expect(update).not.toHaveBeenCalled();
    expect(create.mock.calls[0][0]).toEqual({
      nickname: 'neo',
      userId: 'owner',
    });
    expect(result).toMatchObject({
      id: 'meta-new',
      userId: 'owner',
      nickname: 'neo',
      version: 1,
    });
  });

  it('patches only the supplied fields and preserves the rest', async () => {
    const existing = stored();
    const { update, result } = await run(existing, { nickname: 'neo' });

    expect(update.mock.calls[0][0]).toBe(existing);
    expect(update.mock.calls[0][1]).toEqual({
      nickname: 'neo',
      userId: 'owner',
    });
    expect(result).toEqual({
      ...existing,
      nickname: 'neo',
      version: 4,
    });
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
    nickname: 'neo',
  };

  it('drops every managed field and pins userId when updating', async () => {
    const existing = stored();
    const { update, result } = await run(existing, allManaged);

    expect(update.mock.calls[0][1]).toEqual({
      nickname: 'neo',
      userId: 'owner',
    });
    // The legacy primary key survives: the write targets the found row.
    expect(result).toMatchObject({
      id: 'meta-legacy',
      userId: 'owner',
    });
  });

  it('drops every managed field and pins userId when creating', async () => {
    const { create } = await run(null, allManaged);

    expect(create.mock.calls[0][0]).toEqual({
      nickname: 'neo',
      userId: 'owner',
    });
  });

  it('strips top-level undefined on both branches', async () => {
    const updating = await run(stored(), { nickname: undefined, bio: 'new' });
    expect(updating.update.mock.calls[0][1]).toStrictEqual({
      bio: 'new',
      userId: 'owner',
    });
    expect(updating.result).toMatchObject({ nickname: 'old' });

    const creating = await run(null, { nickname: undefined, bio: 'new' });
    expect(creating.create.mock.calls[0][0]).toStrictEqual({
      bio: 'new',
      userId: 'owner',
    });
  });

  it('keeps an intentional null on both branches', async () => {
    const updating = await run(stored(), { nickname: null });
    expect(updating.update.mock.calls[0][1]).toEqual({
      nickname: null,
      userId: 'owner',
    });

    const creating = await run(null, { nickname: null });
    expect(creating.create.mock.calls[0][0]).toEqual({
      nickname: null,
      userId: 'owner',
    });
  });

  // Every repository call forwards `ctx` (AGENTS.md rule 16): a call that
  // omits it runs with hooks disabled and outside the request transaction.
  it('forwards the exact ctx to every repository call', async () => {
    const ctx = { request: 'r1' };
    const where = Where.eq<Row>('userId', 'owner');

    const updating = await run(stored(), { nickname: 'neo' }, ctx);
    expect(updating.findOne.mock.calls[0][0]).toEqual({ where, ctx });
    expect(ctxOf(updating.findOne.mock.calls[0][0])).toBe(ctx);
    expect(ctxOf(updating.update.mock.calls[0][2])).toBe(ctx);

    const creating = await run(null, { nickname: 'neo' }, ctx);
    expect(ctxOf(creating.findOne.mock.calls[0][0])).toBe(ctx);
    expect(ctxOf(creating.create.mock.calls[0][1])).toBe(ctx);
  });
});
