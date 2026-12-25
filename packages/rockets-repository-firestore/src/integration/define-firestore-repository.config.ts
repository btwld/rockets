import type { FirestoreBackend } from '../interfaces/firestore-backend.interface';

/**
 * Optional settings for {@link defineFirestoreRepository}.
 *
 * Production apps initialize Firebase Admin centrally (e.g.
 * `defineFirebaseAuth` / `ensureFirebaseAdminApp`) before Rockets registers
 * repositories, and pass at most a `databaseId`.
 */
export interface DefineFirestoreRepositoryOptions {
  /** The backend to use, such as an `InMemoryFirestoreBackend` in tests. */
  readonly backend?: FirestoreBackend;
  /**
   * A named database of the initialized Firebase app. Omit for the
   * project's default database. Not with `backend`.
   */
  readonly databaseId?: string;
}
