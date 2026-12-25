import type { DynamicModule, PlainLiteralObject, Type } from '@nestjs/common';
import { TypeOrmModule, type TypeOrmModuleOptions } from '@nestjs/typeorm';
import { TypeOrmRepositoryModule } from '@concepta/nestjs-repository-typeorm';
import type { RepositoryBootstrap } from '@concepta/rockets-core';
import type {
  DynamicRepositoryModule,
  RepositoryProviderOptions,
} from '@concepta/nestjs-repository';
import { assertSingleTypeOrmInstance } from './assert-single-typeorm';
import { typeOrmStoredFieldsSource } from './stored-fields';

// TypeORM drivers whose `createQueryRunner` returns one cached runner.
const SHARED_RUNNER_DRIVERS: ReadonlySet<string | undefined> = new Set([
  'sqlite',
  'better-sqlite3',
  'sqljs',
  'capacitor',
  'cordova',
  'nativescript',
  'react-native',
  'expo',
]);

/**
 * TypeORM repository bootstrap whose root entity list is derived by the
 * Rockets planner from resources and integration contributions.
 */
export function defineTypeOrmRepository<
  Connection extends TypeOrmModuleOptions,
>(connection: Connection): RepositoryBootstrap {
  return {
    name: 'typeorm-bootstrap',

    // TypeORM's own metadata says what each write saves and a read loads.
    storedFields: typeOrmStoredFieldsSource(connection),

    // These drivers hand every request the same query runner.
    sharedConnection: SHARED_RUNNER_DRIVERS.has(connection.type),

    // Mapped classes do not need the optional Zod peer. Load the compiler
    // only when a schema row is actually assembled by the planner.
    get entityCompiler() {
      const {
        typeOrmZodEntityCompiler,
      }: typeof import('./zod') = require('./zod');
      return typeOrmZodEntityCompiler;
    },

    forFeature(entities: RepositoryProviderOptions[]): DynamicRepositoryModule {
      return TypeOrmRepositoryModule.forFeature(entities);
    },

    forRoot(entities: ReadonlyArray<Type<PlainLiteralObject>>): DynamicModule {
      // Last point before Nest's opaque "could not find DataSource
      // element". Two copies of `typeorm` make that error the only
      // signal; this replaces it with the paths and the fix.
      assertSingleTypeOrmInstance();

      return TypeOrmModule.forRoot({
        ...connection,
        entities: [...entities],
      });
    },
  };
}
