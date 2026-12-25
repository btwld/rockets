import type { DynamicModule, ModuleMetadata } from '@nestjs/common';
import {
  RepositoryModule,
  type RepositoryAdapterInterface,
  type RepositoryProviderOptions,
} from '@concepta/nestjs-repository';

import { FirestoreRepositoryModule } from '../firestore-repository.module';
import type { FirestoreBackend } from '../interfaces/firestore-backend.interface';
import type { FirestoreProviderOptions } from '../interfaces/firestore-provider-options.interface';

/**
 * Registers `entities` with `adapter` and makes each key injectable, the
 * way an application does: one `RepositoryModule.forRoot()` binds every
 * repository, `forFeature()` exposes them.
 */
export function repositoriesFor<Options extends RepositoryProviderOptions>(
  adapter: RepositoryAdapterInterface<Options>,
  entities: Options[],
  imports: ModuleMetadata['imports'] = [],
): DynamicModule[] {
  return [
    RepositoryModule.forRoot({ imports, adapters: [{ adapter, entities }] }),
    RepositoryModule.forFeature(entities.map((entity) => entity.key)),
  ];
}

/** {@link repositoriesFor} with the Firestore adapter over `backend`. */
export function firestoreRepositories(
  entities: FirestoreProviderOptions[],
  options: { readonly backend: FirestoreBackend },
  imports: ModuleMetadata['imports'] = [],
): DynamicModule[] {
  return [
    RepositoryModule.forRoot({
      imports,
      adapters: [
        {
          adapter: FirestoreRepositoryModule,
          entities,
          options: { backend: options.backend },
        },
      ],
    }),
    RepositoryModule.forFeature(entities.map((entity) => entity.key)),
  ];
}
