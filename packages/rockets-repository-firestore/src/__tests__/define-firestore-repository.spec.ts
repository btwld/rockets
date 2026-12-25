import { describe, it, expect } from 'vitest';
import { FirestoreRepositoryModule } from '../firestore-repository.module';
import { InMemoryFirestoreBackend } from '../backends/in-memory-firestore.backend';
import { defineFirestoreRepository } from '../integration/define-firestore-repository';
import { defineFirestoreEntity } from '../repository/firestore-entity-columns';

class ReportEntity {
  id!: string;
}
defineFirestoreEntity(ReportEntity, { columns: ['id'] });

describe('defineFirestoreRepository', () => {
  it('returns a RepositoryBootstrap with forRoot and forFeature', () => {
    const bootstrap = defineFirestoreRepository();
    expect(bootstrap.name).toBe('firestore:(default)');
    expect(typeof bootstrap.forRoot).toBe('function');
    expect(typeof bootstrap.forFeature).toBe('function');
  });

  it('names each database its own adapter', () => {
    const backend = new InMemoryFirestoreBackend();
    expect(defineFirestoreRepository({ databaseId: 'audit' }).name).toBe(
      'firestore:audit',
    );
    expect(defineFirestoreRepository({ backend }).name).toBe(
      `firestore:${backend.identity}`,
    );
  });

  it('refuses a backend together with a databaseId', () => {
    expect(() =>
      defineFirestoreRepository({
        backend: new InMemoryFirestoreBackend(),
        databaseId: 'audit',
      }),
    ).toThrow('pass a backend or a databaseId, not both');
  });

  it('delegates forFeature to FirestoreRepositoryModule', () => {
    const backend = new InMemoryFirestoreBackend();
    const bootstrap = defineFirestoreRepository({ backend });
    const dynModule = bootstrap.forFeature([
      { key: 'report', entity: ReportEntity, collection: 'reports_custom' },
    ]);

    expect(dynModule.module).toBe(FirestoreRepositoryModule);
  });

  it('delegates forRoot to FirestoreRepositoryModule with entities', () => {
    const backend = new InMemoryFirestoreBackend();
    const bootstrap = defineFirestoreRepository({ backend });
    const root = bootstrap.forRoot([ReportEntity]);

    expect(root.global).toBe(true);
    expect(root.module).toBe(FirestoreRepositoryModule);
  });
});
