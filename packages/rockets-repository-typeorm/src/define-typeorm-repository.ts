import type { DynamicModule, PlainLiteralObject, Type } from '@nestjs/common';
import { TypeOrmModule, type TypeOrmModuleOptions } from '@nestjs/typeorm';
import type {
  DynamicRepositoryModule,
  RepositoryAdapterInterface,
} from '@concepta/nestjs-repository';
import type { TypeOrmProviderOptionsInterface } from '@concepta/nestjs-repository-typeorm';
import { TypeOrmMariadbRepositoryModule } from '@concepta/nestjs-repository-typeorm/mariadb';
import { TypeOrmMysqlRepositoryModule } from '@concepta/nestjs-repository-typeorm/mysql';
import { TypeOrmOracleRepositoryModule } from '@concepta/nestjs-repository-typeorm/oracle';
import { TypeOrmPostgresRepositoryModule } from '@concepta/nestjs-repository-typeorm/postgres';
import { TypeOrmSqliteRepositoryModule } from '@concepta/nestjs-repository-typeorm/sqlite';
import { TypeOrmSqlServerRepositoryModule } from '@concepta/nestjs-repository-typeorm/sqlserver';
import { assertSingleTypeOrmInstance } from './assert-single-typeorm';

/** The per-database adapter module upstream registers each `type` with. */
const ADAPTER_BY_TYPE: Readonly<
  Record<
    string,
    {
      register(
        entities: TypeOrmProviderOptionsInterface[],
      ): DynamicRepositoryModule;
    }
  >
> = {
  postgres: TypeOrmPostgresRepositoryModule,
  mysql: TypeOrmMysqlRepositoryModule,
  mariadb: TypeOrmMariadbRepositoryModule,
  oracle: TypeOrmOracleRepositoryModule,
  mssql: TypeOrmSqlServerRepositoryModule,
  'better-sqlite3': TypeOrmSqliteRepositoryModule,
};

/** The TypeORM adapter: owns the connection and the repositories on it. */
export type TypeOrmRepositoryAdapter =
  RepositoryAdapterInterface<TypeOrmProviderOptionsInterface>;

/**
 * The TypeORM repository adapter for one connection.
 *
 * `register()` receives every entity row the Rockets planner routes to it,
 * picks upstream's adapter for the connection's database (`type`), and
 * opens the connection with exactly those entities, so each entity is
 * listed once, on its resource.
 *
 * Supported `type`s: `postgres`, `mysql`, `mariadb`, `oracle`, `mssql`
 * and `better-sqlite3`. Any other throws when the app starts, naming them.
 */
export function defineTypeOrmRepository<
  Connection extends TypeOrmModuleOptions,
>(connection: Connection): TypeOrmRepositoryAdapter {
  return {
    name: `typeorm:${connection.name ?? 'default'}`,

    register(
      entities: TypeOrmProviderOptionsInterface[],
    ): DynamicRepositoryModule {
      const type: string | undefined = connection.type;
      const adapter = type === undefined ? undefined : ADAPTER_BY_TYPE[type];
      if (adapter === undefined) {
        throw new Error(
          `defineTypeOrmRepository: connection type "${String(type)}" ` +
            'has no repository adapter. Supported types: ' +
            `${Object.keys(ADAPTER_BY_TYPE).join(', ')}.`,
        );
      }

      // Last point before Nest's opaque "could not find DataSource
      // element". Two copies of `typeorm` make that error the only
      // signal; this replaces it with the paths and the fix.
      assertSingleTypeOrmInstance();

      // A named connection is not TypeORM's `default`: each repository
      // must look its data source up under that name.
      const rows =
        connection.name === undefined
          ? entities
          : entities.map((row) => ({
              ...row,
              dataSource: row.dataSource ?? connection.name,
            }));
      const registered = adapter.register(rows);
      const root: DynamicModule = TypeOrmModule.forRoot({
        ...connection,
        entities: entityClasses(entities),
      });
      return {
        ...registered,
        imports: [root, ...(registered.imports ?? [])],
      };
    },
  };
}

function entityClasses(
  entities: readonly TypeOrmProviderOptionsInterface[],
): Type<PlainLiteralObject>[] {
  return [...new Set(entities.map((row) => row.entity))];
}
