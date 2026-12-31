import { afterEach, describe, expect, it, vi } from 'vitest';
import { ManyToOne } from 'typeorm';
import { TypeOrmModule, type TypeOrmModuleOptions } from '@nestjs/typeorm';
import { TypeOrmSqliteRepositoryModule } from '@concepta/nestjs-repository-typeorm/sqlite';
import { TypeOrmPostgresRepositoryModule } from '@concepta/nestjs-repository-typeorm/postgres';

// Imported from the package index (not the module directly) so this spec fails
// to compile if `defineTypeOrmRepository` stops being part of the public
// surface — the adapter is owned by this package, not the server.
import { defineTypeOrmRepository } from './index';

class TypeOrmRepositorySpecEntity {
  id!: string;
}

describe('defineTypeOrmRepository', () => {
  afterEach(() => vi.restoreAllMocks());

  it('registers through the adapter for the connection type and opens the connection with those entities', () => {
    const connection: TypeOrmModuleOptions = {
      type: 'better-sqlite3',
      database: ':memory:',
      synchronize: true,
    };
    const entities = [
      { key: 'typeormRepositorySpec', entity: TypeOrmRepositorySpecEntity },
    ];
    const register = vi.spyOn(TypeOrmSqliteRepositoryModule, 'register');
    const forRoot = vi.spyOn(TypeOrmModule, 'forRoot');

    const adapter = defineTypeOrmRepository(connection);
    const registered = adapter.register(entities);

    expect(adapter.name).toBe('typeorm:default');
    expect(register).toHaveBeenCalledWith(entities);
    expect(forRoot).toHaveBeenCalledWith({
      ...connection,
      entities: [TypeOrmRepositorySpecEntity],
    });
    expect(registered.imports?.[0]).toBe(forRoot.mock.results[0]?.value);
  });

  it('picks the Postgres adapter for a postgres connection', () => {
    const register = vi.spyOn(TypeOrmPostgresRepositoryModule, 'register');
    vi.spyOn(TypeOrmModule, 'forRoot');

    defineTypeOrmRepository({ type: 'postgres' }).register([
      { key: 'pg', entity: TypeOrmRepositorySpecEntity },
    ]);

    expect(register).toHaveBeenCalledTimes(1);
  });

  it('points every repository of a named connection at that data source', () => {
    const register = vi.spyOn(TypeOrmSqliteRepositoryModule, 'register');
    vi.spyOn(TypeOrmModule, 'forRoot');

    const adapter = defineTypeOrmRepository({
      type: 'better-sqlite3',
      database: ':memory:',
      name: 'audit',
    });
    adapter.register([{ key: 'audit', entity: TypeOrmRepositorySpecEntity }]);

    expect(adapter.name).toBe('typeorm:audit');
    expect(register).toHaveBeenCalledWith([
      {
        key: 'audit',
        entity: TypeOrmRepositorySpecEntity,
        dataSource: 'audit',
      },
    ]);
  });

  it('lists the relations an entity declares, inherited ones included', () => {
    class SpecTarget {
      id!: string;
    }
    class SpecUnregistered {
      id!: string;
    }
    class SpecBase {
      byThunk!: SpecTarget;
    }
    class SpecSource extends SpecBase {
      byName!: SpecTarget;
      other!: SpecUnregistered;
    }
    ManyToOne(() => SpecTarget)(SpecBase.prototype, 'byThunk');
    ManyToOne('SpecTarget')(SpecSource.prototype, 'byName');
    ManyToOne(() => SpecUnregistered)(SpecSource.prototype, 'other');

    const adapter = defineTypeOrmRepository({ type: 'postgres' });
    const relations = adapter.relationsOf(SpecSource, [SpecSource, SpecTarget]);

    expect(relations).toEqual([
      { name: 'byThunk', target: SpecTarget },
      { name: 'byName', target: SpecTarget },
    ]);
  });

  it('refuses a connection type with no adapter and names the supported ones', () => {
    const adapter = defineTypeOrmRepository({ type: 'sqljs' });

    expect(() => adapter.register([])).toThrow(
      /"sqljs" has no repository adapter\. Supported types: postgres, mysql, mariadb, oracle, mssql, better-sqlite3\./,
    );
  });
});
