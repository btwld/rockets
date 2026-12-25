/**
 * An explicit empty predicate matches no rows, on every adapter.
 *
 * `Where.or()` (no operands), a raw empty OR or AND compound, and
 * `Where.never()` are all "false". The danger is an adapter that erases the
 * sentinel while normalizing and runs the query unrestricted — that widens a
 * read to the whole table. Each case runs through the public repository
 * (`find`, `findOne`, `count`, `findAndCount`) on real SQLite via the
 * TypeORM adapter and on the in-memory Firestore backend, resolved by
 * dynamic token, with `ctx` forwarded on every call. The Admin Firestore
 * backend runs the same table in `firestore-backend.emulator-spec.ts`.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Column, Entity, PrimaryColumn } from 'typeorm';
import { TypeOrmRepositoryModule } from '@concepta/rockets-repository-typeorm';
import {
  defineFirestoreEntity,
  defineFirestoreRepository,
  InMemoryFirestoreBackend,
} from '@concepta/rockets-repository-firestore';
import {
  getDynamicRepositoryToken,
  Where,
  WhereCompoundOperator,
  type RepositoryInterface,
  type RepositoryModuleInterface,
  type WhereClause,
} from '@concepta/nestjs-repository';

import { AppContextHost, defineModuleResource } from '../index';
import { RocketsCoreModule } from '../rockets-core.module';

@Entity('empty_predicate_rows')
class RowEntity {
  @PrimaryColumn({ type: 'varchar' }) id!: string;
  @Column({ type: 'varchar' }) status!: string;
}
defineFirestoreEntity(RowEntity, { columns: ['id', 'status'] });

const ENTITY_KEY = 'emptyPredicateRow';

const match = Where.eq('status', 'match');
const otherMatch = Where.eq('status', 'other');
const emptyOr: WhereClause = {
  operator: WhereCompoundOperator.OR,
  conditions: [],
};
// `Where.and()` with no operands throws, so the raw compound is built here.
const emptyAnd: WhereClause = {
  operator: WhereCompoundOperator.AND,
  conditions: [],
};

const matchesNothing: ReadonlyArray<[string, WhereClause]> = [
  ['Where.or()', Where.or()],
  ['raw empty OR', emptyOr],
  ['raw empty AND', emptyAnd],
  ['Where.never()', Where.never()],
  ['AND(match, empty OR)', Where.and(match, emptyOr)],
  ['AND(empty OR, match)', Where.and(emptyOr, match)],
  ['AND(match, never)', Where.and(match, Where.never())],
  ['AND(never, match)', Where.and(Where.never(), match)],
  [
    'all-false OR',
    Where.or(Where.never(), emptyOr, Where.and(match, Where.never())),
  ],
];

const keepsOneRow: ReadonlyArray<[string, WhereClause, string]> = [
  ['OR(never, match)', Where.or(Where.never(), match), 'a'],
  [
    'OR(AND(match, empty OR), otherMatch)',
    Where.or(Where.and(match, emptyOr), otherMatch),
    'b',
  ],
];

interface AdapterCase {
  readonly name: string;
  readonly repository: () => RepositoryModuleInterface;
  readonly imports: () => NonNullable<
    Parameters<typeof Test.createTestingModule>[0]['imports']
  >;
  /** TypeORM 0.3.31 refuses an unfiltered `findOne`; Firestore returns a row. */
  readonly unfilteredFindOne: 'row' | 'rejects';
}

const adapters: AdapterCase[] = [
  {
    name: 'TypeORM (SQLite)',
    repository: () => TypeOrmRepositoryModule,
    imports: () => [
      TypeOrmModule.forRoot({
        type: 'better-sqlite3',
        database: ':memory:',
        entities: [RowEntity],
        synchronize: true,
        dropSchema: true,
      }),
    ],
    unfilteredFindOne: 'rejects',
  },
  {
    name: 'Firestore (in-memory)',
    repository: () =>
      defineFirestoreRepository({ backend: new InMemoryFirestoreBackend() }),
    imports: () => [],
    unfilteredFindOne: 'row',
  },
];

describe.each(adapters)('empty predicates match nothing — $name', (adapter) => {
  let app: INestApplication;
  let repo: RepositoryInterface<RowEntity>;
  const ctx = AppContextHost.from();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ...adapter.imports(),
        RocketsCoreModule.forRoot({
          repository: adapter.repository(),
          resources: [
            defineModuleResource({
              entities: [{ key: ENTITY_KEY, entity: RowEntity }],
            }),
          ],
          // Repository-level suite: no HTTP surface, so no guard to call.
          routePolicy: { requireAuthGuard: false },
          global: true,
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    repo = app.get(getDynamicRepositoryToken(ENTITY_KEY));
    await repo.create({ id: 'a', status: 'match' }, { ctx });
    await repo.create({ id: 'b', status: 'other' }, { ctx });
  }, 30000);

  afterAll(async () => {
    if (app) await app.close();
  });

  it('an absent where keeps reading every row', async () => {
    const rows = await repo.find({ ctx });
    expect(rows.map((row) => row.id).sort()).toEqual(['a', 'b']);
    expect(await repo.count({ ctx })).toBe(2);
    const [page, total] = await repo.findAndCount({ ctx });
    expect(page).toHaveLength(2);
    expect(total).toBe(2);
    if (adapter.unfilteredFindOne === 'row') {
      const one = await repo.findOne({ ctx });
      expect(['a', 'b']).toContain(one?.id);
    } else {
      await expect(repo.findOne({ ctx })).rejects.toMatchObject({
        cause: {
          message: expect.stringMatching(/must provide selection conditions/),
        },
      });
    }
  });

  it.each(matchesNothing)('%s matches no row', async (_label, where) => {
    expect(await repo.find({ where, ctx })).toEqual([]);
    expect(await repo.findOne({ where, ctx })).toBeNull();
    expect(await repo.count({ where, ctx })).toBe(0);
    expect(await repo.findAndCount({ where, ctx })).toEqual([[], 0]);
  });

  it.each(keepsOneRow)(
    '%s keeps only the surviving branch',
    async (_label, where, id) => {
      const rows = await repo.find({ where, ctx });
      expect(rows.map((row) => row.id)).toEqual([id]);
      expect((await repo.findOne({ where, ctx }))?.id).toBe(id);
      expect(await repo.count({ where, ctx })).toBe(1);
      const [page, total] = await repo.findAndCount({ where, ctx });
      expect(page.map((row) => row.id)).toEqual([id]);
      expect(total).toBe(1);
    },
  );
});
