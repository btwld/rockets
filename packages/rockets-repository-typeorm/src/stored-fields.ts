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
 * `update` and `select` apply. A relation is saved when its side owns the
 * key, cascades the write or links existing rows, which an inverse side
 * does unless `persistence` is off. It is loaded only when it is eager.
 * `version` names a top-level `@VersionColumn()`.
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
    const linked = relation.isOwning || relation.persistenceEnabled;
    if (linked || relation.isCascadeInsert) insert.add(key);
    if (linked || relation.isCascadeUpdate) update.add(key);
    if (relation.isEager) select.add(key);
  }
  for (const { propertyName } of [
    ...metadata.relationIds,
    ...metadata.relationCounts,
  ]) {
    select.add(propertyName);
  }
  // A version column inside an embedded object is not a top-level field.
  const version = metadata.versionColumn;
  return version && !version.embeddedMetadata
    ? { insert, update, select, version: version.propertyName }
    : { insert, update, select };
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
