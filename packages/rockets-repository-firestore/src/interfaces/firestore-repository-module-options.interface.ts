import type { FirestoreBackend } from './firestore-backend.interface';

/**
 * Options for the Firestore adapter as a whole, passed as a registration's
 * `options` in `RepositoryModule.forRoot({ adapters })`.
 *
 * Production apps omit `backend` — Firebase Admin must already be
 * initialized, and its default database is used. Tests may pass an
 * explicit in-memory backend.
 */
export interface FirestoreAdapterOptions {
  readonly backend?: FirestoreBackend;
}
