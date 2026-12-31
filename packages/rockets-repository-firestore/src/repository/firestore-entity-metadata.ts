import { Logger, type PlainLiteralObject, type Type } from '@nestjs/common';
import type { RepositoryMetadataInterface } from '@concepta/nestjs-repository';

import {
  FIRESTORE_ID_FIELD,
  type FirestoreEntityColumns,
} from './firestore-entity-columns';

/** Names the adapter used to take for the soft-delete date on its own. */
const FORMERLY_GUESSED_FIELDS = ['dateRemoved', 'deletedAt'];

/**
 * Repository metadata from an entity's declared columns. The document id
 * is the primary key. `isVersion` is always false: this adapter keeps no
 * version counter, so claiming a column would be a lie the moment
 * upstream's `getVersionColumn()` reads it. Relations are empty because
 * Firestore cannot join.
 */
export function buildFirestoreEntityMetadata<Entity extends PlainLiteralObject>(
  entityType: Type<Entity>,
  collection: string,
  shape: FirestoreEntityColumns,
  softDeleteFieldOverride?: string,
): RepositoryMetadataInterface<Entity> {
  const softDeleteField = softDeleteFieldOverride ?? shape.softDeleteField;
  if (
    softDeleteField !== undefined &&
    !shape.columns.includes(softDeleteField)
  ) {
    throw new Error(
      `Firestore entity "${entityType.name}": softDeleteField ` +
        `"${softDeleteField}" is not one of its columns.`,
    );
  }
  const unmarked = FORMERLY_GUESSED_FIELDS.find((name) =>
    shape.columns.includes(name),
  );
  if (softDeleteField === undefined && unmarked !== undefined) {
    // Allowed, since the name alone proves nothing, but an app that relied
    // on the guess would otherwise see its deleted documents come back.
    Logger.warn(
      `Firestore entity "${entityType.name}" stores "${unmarked}" and names ` +
        'no softDeleteField, so reads return documents that have it set. ' +
        'If it marks soft-deleted documents, name it as softDeleteField ' +
        '(or use f.deletedAt() in a zod schema).',
      'FirestoreRepository',
    );
  }
  // Sanctioned boundary assertion: the names come from the entity's own
  // declaration (`defineFirestoreEntity` is typed `keyof Entity`, the zod
  // compiler reads the schema the class was compiled from).
  const names = shape.columns as ReadonlyArray<keyof Entity & string>;
  return {
    name: collection,
    type: entityType,
    columns: names.map((name) => ({
      name,
      isPrimary: name === FIRESTORE_ID_FIELD,
      isRemoveDate: name === softDeleteField,
      isVersion: false,
    })),
    relations: [],
  };
}

export function resolveSoftDeleteFieldFromMetadata<
  Entity extends PlainLiteralObject,
>(metadata: RepositoryMetadataInterface<Entity>): string | undefined {
  const column = metadata.columns.find((col) => col.isRemoveDate);
  return column?.name;
}
