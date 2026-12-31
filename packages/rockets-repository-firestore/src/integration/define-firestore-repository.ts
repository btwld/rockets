import type { PlainLiteralObject, Type } from '@nestjs/common';
import type {
  DynamicRepositoryModule,
  RepositoryAdapterInterface,
} from '@concepta/nestjs-repository';

import { FirestoreRepositoryModule } from '../firestore-repository.module';
import type { FirestoreBackend } from '../interfaces/firestore-backend.interface';
import type { FirestoreProviderOptions } from '../interfaces/firestore-provider-options.interface';
import { getFirestoreEntityColumns } from '../repository/firestore-entity-columns';
import { resolveFirestoreBackend } from '../utils/firestore-repository.util';
import type { DefineFirestoreRepositoryOptions } from './define-firestore-repository.config';

/** The Firestore adapter for one database, with its backend bound. */
export interface FirestoreRepositoryAdapter
  extends RepositoryAdapterInterface<FirestoreProviderOptions> {
  /** The relations `entity` declares with `defineFirestoreEntity`. */
  relationsOf(
    entity: Type<PlainLiteralObject>,
  ): { readonly name: string; readonly target: Type<PlainLiteralObject> }[];
}

/**
 * Same contract as `defineTypeOrmRepository` from the TypeORM adapter: the
 * adapter Rockets registers every entity routed to it with, in one
 * `RepositoryModule.forRoot()`.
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
): FirestoreRepositoryAdapter {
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
    // A getter: an Admin backend names its database once Firebase Admin is
    // initialized, so nothing is resolved until the name is first read,
    // when the app's modules are composed.
    get name(): string {
      return `firestore:${resolve().identity}`;
    },

    relationsOf(entity) {
      const { relations = {} } = getFirestoreEntityColumns(entity);
      return Object.entries(relations).map(([name, { target }]) => ({
        name,
        target: target(),
      }));
    },

    register(entities: FirestoreProviderOptions[]): DynamicRepositoryModule {
      return FirestoreRepositoryModule.register(entities, {
        backend: resolve(),
      });
    },
  };
}
