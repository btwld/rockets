import { MutableAggregate } from '@concepta/nestjs-core/aggregate';
import { UserEntityInterface, UserInterface } from '@concepta/nestjs-user';

/**
 * Maps a v8 user aggregate to the entity-shape interface consumers expect.
 *
 * `MutableAggregate<UserInterface>.toPlain()` returns a shape that
 * satisfies `UserEntityInterface`, including aggregate metadata and audit
 * fields. No cast is needed; TypeScript infers the assignment directly.
 */
export function userAggregateToEntity(
  aggregate: MutableAggregate<UserInterface>,
): UserEntityInterface {
  return aggregate.toPlain();
}
