import type { RelationConfig } from '@concepta/nestjs-repository';
import type { ResourceRelationEntry } from '../../../domain/interfaces/rockets-resource-definition.interface';

export function buildPersistenceRelations(
  relations: readonly ResourceRelationEntry[] | undefined,
): Record<string, RelationConfig> | undefined {
  if (!relations?.length) return undefined;
  const map: Record<string, RelationConfig> = {};
  for (const entry of relations) {
    const cfg: RelationConfig = {};
    if (entry.federated !== undefined) cfg.federated = entry.federated;
    if (entry.distinctFilter !== undefined)
      cfg.distinctFilter = entry.distinctFilter;
    if (Object.keys(cfg).length === 0) continue;
    map[entry.propertyName] = cfg;
  }
  return Object.keys(map).length ? map : undefined;
}
