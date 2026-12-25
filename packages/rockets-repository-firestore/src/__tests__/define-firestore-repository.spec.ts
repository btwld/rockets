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
  it('returns a repository adapter', () => {
    const adapter = defineFirestoreRepository();
    expect(typeof adapter.register).toBe('function');
  });

  it('names the adapter after its database', () => {
    const backend = new InMemoryFirestoreBackend();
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

  it('registers its entities through FirestoreRepositoryModule', () => {
    const backend = new InMemoryFirestoreBackend();
    const adapter = defineFirestoreRepository({ backend });
    const dynModule = adapter.register([
      { key: 'report', entity: ReportEntity, collection: 'reports_custom' },
    ]);

    expect(dynModule.module).toBe(FirestoreRepositoryModule);
    expect(dynModule.providers).toHaveLength(1);
    expect(dynModule.transactionFactories?.[0]?.key).toBe(
      `firestore:default:${backend.identity}`,
    );
  });
});
