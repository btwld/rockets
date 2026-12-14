import type { InjectionToken, PlainLiteralObject, Type } from '@nestjs/common';
import { RepositoryModuleInterface } from '@concepta/nestjs-repository';

import { SchemaEntityCompiler } from './schema-entity-compiler.interface';

/**
 * Rockets extension of the upstream {@link RepositoryModuleInterface}.
 *
 * Adds the optional schema-first capability: compile a declarative
 * validation schema into the adapter's entity representation. Schema-first
 * resource layers (e.g. the zod layer) resolve the compiler from the same
 * `repository` option that selects the adapter, keeping entity generation
 * adapter-owned — see {@link SchemaEntityCompiler} for the contract.
 *
 * Kept here (not in `rockets-repository`) so that package stays byte-identical
 * to upstream `@concepta/rockets-repository`.
 */
export interface RocketsRepositoryModuleInterface
  extends RepositoryModuleInterface {
  readonly entityCompiler?: SchemaEntityCompiler;
  /**
   * Set by a store with a fixed mapping to report the top-level properties
   * of a mapped entity class that it saves and loads. Rockets checks a
   * mapped-class record's generated inputs and required outputs against it
   * at boot. Leave it unset for a store without a fixed mapping, such as a
   * document store.
   */
  readonly storedFields?: RepositoryStoredFieldsSource;
  /**
   * Set when every request shares one connection and so one open
   * transaction, as with SQLite. Rockets then lets one generated record
   * write run at a time on the store and rejects an overlapping one with
   * 409, so a rollback cannot discard another request's write.
   */
  readonly sharedConnection?: boolean;
}

/** Top-level properties of a mapped entity class, as the store maps them. */
export interface RepositoryStoredFields {
  /** Properties a create saves. */
  readonly insert: ReadonlySet<string>;
  /** Properties an update saves. */
  readonly update: ReadonlySet<string>;
  /** Properties every loaded row carries. */
  readonly select: ReadonlySet<string>;
  /** The version column's property, when the entity has one. */
  readonly version?: string;
}

/**
 * Resolves {@link RepositoryStoredFields} at boot, once the store's mapping
 * exists. `inject` lists the Nest tokens passed to `resolve` after the
 * entity class.
 */
export interface RepositoryStoredFieldsSource {
  readonly inject: ReadonlyArray<InjectionToken>;
  resolve(
    entity: Type<PlainLiteralObject>,
    ...dependencies: unknown[]
  ): RepositoryStoredFields;
}
