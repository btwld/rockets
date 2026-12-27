import type { PlainLiteralObject } from '@nestjs/common';
import type { DeepPartial } from '@concepta/nestjs-core';
import { RepositoryInterface, Where } from '@concepta/nestjs-repository';

import { USER_METADATA_MANAGED_FIELDS } from '../../rockets-core.constants';
import { stripUndefined } from '../../common/utils/strip-undefined.helper';

/**
 * The one user-metadata writer. Core's `UpsertUserMetadataHandler` and
 * `@concepta/rockets-auth`'s `USER_METADATA_REPOSITORY_TOKEN` binding both
 * delegate here, so lookup, sanitization, update and create live once.
 *
 * `Row` is the store's metadata row: only `id` and `userId` are required,
 * every other column belongs to the application and is passed through.
 *
 * Every repository call forwards the `ctx` it receives (AGENTS.md rule 16):
 * hooks run and the write joins whatever transaction the caller opened.
 */
export class UserMetadataRepository<
  Row extends { id: string; userId: string },
> {
  constructor(private readonly repo: RepositoryInterface<Row>) {}

  async findByUserId(
    ctx: PlainLiteralObject,
    userId: string,
  ): Promise<Row | null> {
    if (typeof userId !== 'string') {
      throw new TypeError('User metadata requires a string userId.');
    }
    return this.repo.findOne({ where: Where.eq<Row>('userId', userId), ctx });
  }

  save(
    ctx: PlainLiteralObject,
    userId: string,
    data: Partial<Row>,
  ): Promise<Row> {
    return this.createOrUpdate(ctx, userId, data);
  }

  async createOrUpdate(
    ctx: PlainLiteralObject,
    userId: string,
    data: Partial<Row>,
  ): Promise<Row> {
    const fields = sanitize<Row>(data, userId);
    const existing = await this.findByUserId(ctx, userId);
    // `update` targets the row it is handed, so the existing primary key
    // is kept even when it differs from `userId` (legacy rows).
    return existing
      ? this.repo.update(existing, fields, { ctx })
      : this.repo.create(fields, { ctx });
  }
}

/**
 * Server-managed columns are dropped — an `id` would send `update` at
 * another row, a `userId` would move this one — and top-level `undefined`
 * is stripped so a partial write never clears a column. `null` is kept:
 * it is an intentional value. The caller's `userId` is applied last.
 */
function sanitize<Row extends { id: string; userId: string }>(
  data: Partial<Row>,
  userId: string,
): DeepPartial<Row> {
  const fields = Object.fromEntries(
    Object.entries(stripUndefined(data)).filter(([key]) => !MANAGED.has(key)),
  );
  // `fields` holds only keys and values taken from `Partial<Row>`, and
  // `userId` is the `string` that `Row` constrains it to. TypeScript
  // cannot carry `Row` through `Object.entries`, so that identity is
  // asserted here.
  return { ...fields, userId } as DeepPartial<Row>;
}

const MANAGED: ReadonlySet<string> = new Set(USER_METADATA_MANAGED_FIELDS);
