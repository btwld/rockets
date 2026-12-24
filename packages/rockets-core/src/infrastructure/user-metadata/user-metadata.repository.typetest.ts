import type { RepositoryInterface } from '@concepta/nestjs-repository';
import { UserMetadataRepository } from './user-metadata.repository';

interface Profile {
  id: string;
  userId: string;
  lastName: string | null;
}

/**
 * The write input is typed against the row: a direct caller skips the
 * route's schema validation, so a wrong-typed application field must fail
 * to compile instead of reaching the store.
 */
export function writeInput(repo: RepositoryInterface<Profile>): void {
  const writer = new UserMetadataRepository<Profile>(repo);

  // @ts-expect-error — `lastName` is `string | null`, not a number.
  void writer.save({}, 'owner', { lastName: 27 });
  // @ts-expect-error — same contract on the concrete entry point.
  void writer.createOrUpdate({}, 'owner', { lastName: 27 });

  void writer.save({}, 'owner', { lastName: 'Doe' });
  void writer.save({}, 'owner', { lastName: null });
  // Managed fields stay accepted; the writer strips them.
  void writer.save({}, 'owner', { id: 'x', userId: 'y', lastName: 'Doe' });
}
