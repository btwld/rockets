import { Module } from '@nestjs/common';
import type { DynamicRepositoryModule } from '@concepta/nestjs-repository';

import { FIRESTORE_REPOSITORY_MODULE_NAME } from './constants/firestore-repository.constants';
import type { FirestoreProviderOptions } from './interfaces/firestore-provider-options.interface';
import type { FirestoreAdapterOptions } from './interfaces/firestore-repository-module-options.interface';
import { createFirestoreRegistration } from './utils/firestore-repository.util';

/**
 * The Firestore adapter, as `RepositoryModule.forRoot({ adapters })` lists
 * it:
 *
 * ```ts
 * RepositoryModule.forRoot({
 *   adapters: [
 *     {
 *       adapter: FirestoreRepositoryModule,
 *       entities: [{ key: 'note', entity: NoteEntity }],
 *       options: { backend },
 *     },
 *   ],
 * });
 * ```
 *
 * Rockets apps use `defineFirestoreRepository()` instead, which binds the
 * backend and is the root `repository` option.
 */
@Module({})
export class FirestoreRepositoryModule {
  static register(
    entities: FirestoreProviderOptions[],
    options?: FirestoreAdapterOptions,
  ): DynamicRepositoryModule {
    return createFirestoreRegistration(entities, options?.backend);
  }
}

Object.defineProperty(FirestoreRepositoryModule, 'name', {
  value: FIRESTORE_REPOSITORY_MODULE_NAME,
  configurable: true,
});
