import type { DynamicModule, PlainLiteralObject, Type } from '@nestjs/common';
import type { RepositoryBootstrap } from '@concepta/rockets-core';
import type {
  DynamicRepositoryModule,
  RepositoryProviderOptions,
} from '@concepta/nestjs-repository';

import { FirestoreRepositoryModule } from '../firestore-repository.module';
import type { FirestoreBackend } from '../interfaces/firestore-backend.interface';
import { resolveFirestoreBackend } from '../utils/firestore-repository.util';
import type { DefineFirestoreRepositoryOptions } from './define-firestore-repository.config';

/**
 * Same contract as `defineTypeOrmRepository` from the TypeORM adapter: returns a
 * {@link RepositoryBootstrap} Rockets calls `forRoot` / `forFeature`.
 *
 * Does not read environment variables — the app must initialize Firebase
 * Admin before boot. Collection ids belong on the entity registration row
 * (`collection` on `defineModuleResource`) or the zod schema's `table`.
 *
 * Each database is its own adapter: give a per-entity `repository` override
 * a second `defineFirestoreRepository({ databaseId })` to keep a table in
 * another database. Its name, and so its transactions, follow the database.
 */
export function defineFirestoreRepository(
  options: DefineFirestoreRepositoryOptions = {},
): RepositoryBootstrap {
  if (options.backend !== undefined && options.databaseId !== undefined) {
    throw new Error(
      'defineFirestoreRepository: pass a backend or a databaseId, not both.',
    );
  }
  let backend: FirestoreBackend | undefined = options.backend;
  // Resolved on first use, after the app has initialized Firebase Admin.
  const resolve = (): FirestoreBackend =>
    (backend ??= resolveFirestoreBackend(undefined, options.databaseId));

  return {
    // A getter: an Admin backend names its database only once Firebase
    // Admin is initialized, and upstream reads the name after `forFeature`.
    get name(): string {
      return `firestore:${resolve().identity}`;
    },

    forFeature(entities: RepositoryProviderOptions[]): DynamicRepositoryModule {
      return FirestoreRepositoryModule.forFeature(entities, {
        backend: resolve(),
      });
    },

    forRoot(entities: ReadonlyArray<Type<PlainLiteralObject>>): DynamicModule {
      return FirestoreRepositoryModule.forRoot({
        backend: resolve(),
        entities: [...entities],
      });
    },
  };
}
