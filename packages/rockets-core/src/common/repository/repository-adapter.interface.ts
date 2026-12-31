import type { PlainLiteralObject, Type } from '@nestjs/common';
import { RepositoryAdapterInterface } from '@concepta/nestjs-repository';

import { SchemaEntityCompiler } from './schema-entity-compiler.interface';

/** A relation of an entity: its property and the class it points at. */
export interface EntityRelation {
  readonly name: string;
  readonly target: Type<PlainLiteralObject>;
}

/**
 * Rockets extension of the upstream {@link RepositoryAdapterInterface}.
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
export interface RocketsRepositoryAdapterInterface
  extends RepositoryAdapterInterface {
  readonly entityCompiler?: SchemaEntityCompiler;

  /**
   * The relations an entity class declares in this adapter's own mapping,
   * whether or not a resource lists them. The planner reads a relation into
   * an entity with a row scope through that entity's repository, so it has
   * to know every one of them. Without it, a relation into such an
   * entity stops the boot.
   */
  relationsOf?(
    entity: Type<PlainLiteralObject>,
    entities: readonly Type<PlainLiteralObject>[],
  ): readonly EntityRelation[];
}
