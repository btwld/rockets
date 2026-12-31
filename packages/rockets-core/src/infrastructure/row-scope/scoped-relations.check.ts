import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  getDynamicRepositoryToken,
  RepositoryAdapter,
} from '@concepta/nestjs-repository';

export const SCOPED_RELATION_KEYS = Symbol('SCOPED_RELATION_KEYS');

/**
 * Stops the boot when a relation into an entity with a row scope would be
 * joined instead of read under that scope. The planner federates the
 * relations an adapter lists with `relationsOf`; this reads the metadata
 * the store built, so an adapter that lists none, or misses one, is found.
 */
@Injectable()
export class ScopedRelationsCheck implements OnApplicationBootstrap {
  constructor(
    @Inject(SCOPED_RELATION_KEYS) private readonly keys: readonly string[],
    private readonly moduleRef: ModuleRef,
  ) {}

  onApplicationBootstrap(): void {
    const joined = this.keys.flatMap((key) => {
      const repository: unknown = this.moduleRef.get(
        getDynamicRepositoryToken(key),
        { strict: false },
      );
      if (!(repository instanceof RepositoryAdapter)) return [];
      return [...repository.relationsIntoScoped.keys()]
        .filter((name) => !repository.federatedRelations.has(name))
        .map((name) => `${key}.${name}`);
    });
    if (joined.length === 0) return;
    throw new Error(
      `Relations into an entity with a row scope: ${joined.join(', ')}. ` +
        'Their repository adapter does not list them, so they would be ' +
        'read without that scope. Implement `relationsOf` on the adapter, ' +
        'or use `defineTypeOrmRepository`.',
    );
  }
}
