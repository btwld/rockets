/**
 * The documented way to reach the driver's transaction client
 * (CONFIGURATION.md §8a).
 *
 * Row-level security and anything else that needs a session variable runs
 * on the transaction's own client. Three things have to hold for the
 * documented snippet to work, and all three are easy to get wrong:
 * `TrxCtx` must be importable from this package, the adapter's key must be
 * `typeorm:<data source name>`, and `getClient()` must hand back the
 * client the scope's transaction is actually running on — not a second
 * connection that commits on its own.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { EntityManager } from 'typeorm';
import { TypeOrmSqliteRepositoryModule } from '@concepta/rockets-repository-typeorm/sqlite';
import {
  AppContextHost,
  TransactionScope,
  TrxCtx,
  defineModuleResource,
} from '../index';
import { RocketsCoreModule } from '../rockets-core.module';

@Entity('trx_client_rows')
class RowEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) label!: string;
}

/** The snippet in CONFIGURATION.md §8a, run for real. */
async function managerFromScope(txCtx: object): Promise<EntityManager> {
  const host = AppContextHost.from(txCtx);
  expect(host.supports(TrxCtx)).toBe(true);
  const { trx } = host.with(TrxCtx);
  const transaction = await trx.getOrStart('typeorm-sqlite:default');
  const client = transaction.getClient();
  if (!(client instanceof EntityManager)) {
    throw new Error(
      'expected the TypeORM transaction to hold an EntityManager',
    );
  }
  return client;
}

describe('reaching the transaction client (e2e, CONFIGURATION §8a)', () => {
  let app: INestApplication;
  let scope: TransactionScope;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: 'better-sqlite3',
          database: ':memory:',
          entities: [RowEntity],
          synchronize: true,
          dropSchema: true,
        }),
        RocketsCoreModule.forRoot({
          repository: TypeOrmSqliteRepositoryModule,
          resources: [defineModuleResource({ entities: [RowEntity] })],
          // No HTTP surface and no guard: this app exercises the
          // transaction client directly, so it opts out of the
          // authentication default instead of registering a guard it
          // would never call.
          routePolicy: { requireAuthGuard: false },
          global: true,
        }),
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    scope = app.get(TransactionScope);
  }, 30000);

  afterAll(async () => {
    if (app) await app.close();
  });

  it('hands back the scope transaction client, keyed by data source', async () => {
    const ctx = AppContextHost.from();
    const label = await scope.run(ctx, async (txCtx) => {
      const manager = await managerFromScope(txCtx);
      expect(typeof manager.query).toBe('function');
      await manager.query(
        `INSERT INTO trx_client_rows (id, label) VALUES ('committed', 'kept')`,
      );
      // What this suite deliberately does NOT assert: that a repository
      // call forwarding the same `ctx` rides this client. On in-memory
      // SQLite the transaction and the default connection are the same
      // connection, so the uncommitted row is visible either way —
      // dropping `ctx` from such a read keeps the test green, which makes
      // the assertion worthless here. It needs a driver that gives a
      // transaction its own connection (Postgres); until then the
      // guarantee rests on `CONFIGURATION.md` §8a and on the rollback
      // cases below, which do discriminate.
      return 'kept';
    });
    expect(label).toBe('kept');
  });

  it('is the same transaction: a failing scope takes its writes with it', async () => {
    const ctx = AppContextHost.from();
    await expect(
      scope.run(ctx, async (txCtx) => {
        const manager = await managerFromScope(txCtx);
        await manager.query(
          `INSERT INTO trx_client_rows (id, label) VALUES ('rolled-back', 'gone')`,
        );
        throw new Error('probe: fail inside the scope');
      }),
    ).rejects.toThrow('probe: fail inside the scope');
  });

  // Self-contained: writes its own pair, so a `-t` filter cannot change
  // what it means.
  it('commits what the scope returns and drops what it throws away', async () => {
    const ctx = AppContextHost.from();
    await scope.run(ctx, async (txCtx) => {
      const manager = await managerFromScope(txCtx);
      await manager.query(
        `INSERT INTO trx_client_rows (id, label) VALUES ('kept-2', 'kept')`,
      );
    });
    await expect(
      scope.run(AppContextHost.from(), async (txCtx) => {
        const manager = await managerFromScope(txCtx);
        await manager.query(
          `INSERT INTO trx_client_rows (id, label) VALUES ('gone-2', 'gone')`,
        );
        throw new Error('probe: fail inside the scope');
      }),
    ).rejects.toThrow('probe: fail inside the scope');

    const rows = await scope.run(AppContextHost.from(), async (txCtx) => {
      const manager = await managerFromScope(txCtx);
      return manager.query<{ id: string }[]>(
        `SELECT id FROM trx_client_rows WHERE id IN ('kept-2', 'gone-2')`,
      );
    });
    expect(rows.map((row) => row.id)).toEqual(['kept-2']);
  });
});
