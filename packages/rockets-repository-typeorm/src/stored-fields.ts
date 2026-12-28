import type { PlainLiteralObject, Type } from '@nestjs/common';
import { getDataSourceToken, type TypeOrmModuleOptions } from '@nestjs/typeorm';
import type { DataSource, EntityMetadata } from 'typeorm';
import type {
  RepositoryStoredFields,
  RepositoryStoredFieldsSource,
} from '@concepta/rockets-core';

type EmbeddedMetadata = EntityMetadata['embeddeds'][number];

// A column inside an embedded object is saved and loaded under the
// embedded object's top-level property, never under its own name.
function topLevel(
  embedded: EmbeddedMetadata | undefined,
  property: string,
): string {
  let root = embedded;
  while (root?.parentEmbeddedMetadata) root = root.parentEmbeddedMetadata;
  return root?.propertyName ?? property;
}

/**
 * Top-level properties TypeORM saves on insert and update and loads on a
 * plain read, from the entity's own metadata. Column options `insert`,
 * `update` and `select` apply. A relation whose key is on this row (a
 * many-to-one, or the owning side of a one-to-one) is always saved. Any
 * other relation is saved through a join table or the other row's key,
 * which TypeORM skips when `persistence` is off, cascade or not. A
 * relation is loaded only when it is eager.
 */
export function typeOrmStoredFields(
  metadata: EntityMetadata,
): RepositoryStoredFields {
  const insert = new Set<string>();
  const update = new Set<string>();
  const select = new Set<string>();
  for (const column of metadata.columns) {
    const key = topLevel(column.embeddedMetadata, column.propertyName);
    if (column.isInsert) insert.add(key);
    if (column.isUpdate) update.add(key);
    // A relation's virtual join column is not hydrated under the relation
    // property. The eager check below decides whether a read loads it.
    if (column.isSelect && !column.isVirtual) select.add(key);
  }
  for (const relation of metadata.relations) {
    const key = topLevel(relation.embeddedMetadata, relation.propertyName);
    const keyOnRow = relation.isManyToOne || relation.isOneToOneOwner;
    if (keyOnRow || relation.persistenceEnabled) {
      insert.add(key);
      update.add(key);
    }
    if (relation.isEager) select.add(key);
  }
  for (const { propertyName } of [
    ...metadata.relationIds,
    ...metadata.relationCounts,
  ]) {
    select.add(propertyName);
  }
  return { insert, update, select };
}

/** Reads the mapping from the DataSource this connection opens. */
export function typeOrmStoredFieldsSource(
  connection: TypeOrmModuleOptions,
): RepositoryStoredFieldsSource {
  return {
    inject: [getDataSourceToken(connection.name)],
    resolve(entity: Type<PlainLiteralObject>, dataSource: DataSource) {
      return typeOrmStoredFields(dataSource.getMetadata(entity));
    },
  };
}
