/**
 * An empty predicate in a federated read matches no rows.
 *
 * A federated relation is read from its own repository, so the root read
 * splits its `where` into the root part and one part per relation. An
 * empty AND or OR must stay "false" through that split: erased, it would
 * widen the read to every row. Each case runs through the public
 * repository on real SQLite, with `ctx` forwarded on every call.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import {
  getDynamicRepositoryToken,
  Where,
  WhereCompoundOperator,
  type RepositoryInterface,
  type WhereClause,
} from '@concepta/nestjs-repository';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';

import { AppContextHost, defineModuleResource, relation } from '../index';
import { RocketsCoreModule } from '../rockets-core.module';
import { defineResource } from '../infrastructure/resource/define-resource';

@Entity('federated_empty_owners')
class OwnerEntity {
  @PrimaryColumn({ type: 'varchar' }) id!: string;
  @Column({ type: 'varchar' }) name!: string;
}

@Entity('federated_empty_pets')
class PetEntity {
  @PrimaryColumn({ type: 'varchar' }) id!: string;
  @Column({ type: 'varchar' }) status!: string;
  @Column({ type: 'varchar' }) ownerId!: string;
  @ManyToOne(() => OwnerEntity)
  @JoinColumn({ name: 'ownerId' })
  owner?: OwnerEntity;
}

const emptyOr: WhereClause = {
  operator: WhereCompoundOperator.OR,
  conditions: [],
};
// `Where.and()` with no operands throws, so the raw compound is built here.
const emptyAnd: WhereClause = {
  operator: WhereCompoundOperator.AND,
  conditions: [],
};
const ownedByAda = Where.rel('owner', Where.eq('name', 'Ada'));
// A relation is filtered only when the read joins it.
const join = [{ relation: 'owner' }];

const matchesNothing: ReadonlyArray<[string, WhereClause]> = [
  ['empty AND', emptyAnd],
  ['empty OR', emptyOr],
  ['AND(status, empty AND)', Where.and(Where.eq('status', 'a'), emptyAnd)],
  ['AND(status, empty OR)', Where.and(Where.eq('status', 'a'), emptyOr)],
  ['AND(relation filter, empty AND)', Where.and(ownedByAda, emptyAnd)],
  ['AND(relation filter, empty OR)', Where.and(ownedByAda, emptyOr)],
  ['AND(empty OR, relation filter)', Where.and(emptyOr, ownedByAda)],
];

describe('empty predicates in a federated read match nothing', () => {
  let app: INestApplication;
  let pets: RepositoryInterface<PetEntity>;
  const ctx = AppContextHost.from();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          repository: defineTypeOrmRepository({
            type: 'better-sqlite3',
            database: ':memory:',
            synchronize: true,
            dropSchema: true,
          }),
          resources: [
            defineModuleResource({
              entities: [{ key: 'owner', entity: OwnerEntity }],
            }),
            defineResource<PetEntity>({
              key: 'pet',
              entity: PetEntity,
              path: 'federated-pets',
              tags: ['Pets'],
              relations: [
                relation(PetEntity, OwnerEntity, 'owner', { federated: true }),
              ],
              operations: { read: {} },
            }),
          ],
          // Repository-level suite: no request reaches a handler.
          routePolicy: { requireAuthGuard: false },
          global: true,
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();

    const owners: RepositoryInterface<OwnerEntity> = app.get(
      getDynamicRepositoryToken('owner'),
    );
    await owners.create({ id: 'o1', name: 'Ada' }, { ctx });
    await owners.create({ id: 'o2', name: 'Bob' }, { ctx });
    pets = app.get(getDynamicRepositoryToken('pet'));
    await pets.create({ id: 'p1', status: 'a', ownerId: 'o1' }, { ctx });
    await pets.create({ id: 'p2', status: 'a', ownerId: 'o2' }, { ctx });
  }, 30000);

  afterAll(async () => {
    if (app) await app.close();
  });

  it.each(matchesNothing)('%s matches no row', async (_label, where) => {
    expect(await pets.find({ where, join, ctx })).toEqual([]);
    expect(await pets.findAndCount({ where, join, ctx })).toEqual([[], 0]);
    expect(await pets.count({ where, join, ctx })).toBe(0);
  });

  it('a relation filter alone returns only the matching rows', async () => {
    const rows = await pets.find({ where: ownedByAda, join, ctx });
    expect(rows.map((row) => row.id)).toEqual(['p1']);
    expect(await pets.count({ where: ownedByAda, join, ctx })).toBe(1);
  });

  it('no where returns every row', async () => {
    const [rows, total] = await pets.findAndCount({ ctx });
    expect(rows.map((row) => row.id).sort()).toEqual(['p1', 'p2']);
    expect(total).toBe(2);
  });
});
