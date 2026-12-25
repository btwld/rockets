import type { RepositoryAdapterRegistration } from '@concepta/nestjs-repository';

/**
 * One adapter with every entity row it serves, as
 * `RepositoryModule.forRoot({ adapters })` takes it.
 */
export type RepositoryPersistenceConfig = RepositoryAdapterRegistration;
