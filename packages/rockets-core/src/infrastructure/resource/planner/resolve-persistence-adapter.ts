import type { RepositoryAdapterInterface } from '@concepta/nestjs-repository';

export function resolvePersistenceAdapter(
  override: RepositoryAdapterInterface | undefined,
  rootAdapter: RepositoryAdapterInterface | undefined,
  origin: string,
): RepositoryAdapterInterface {
  const adapter = override ?? rootAdapter;
  if (!adapter) {
    throw new Error(
      `buildAppRegistrationPlan: ${origin} has no persistence adapter — ` +
        `set \`extras.repository\` at the root or supply \`repository\` on the entry.`,
    );
  }
  return adapter;
}
