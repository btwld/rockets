import { Logger, type PlainLiteralObject, type Type } from '@nestjs/common';
import type {
  RepositoryMetadataInterface,
  RepositoryRelationMetadataInterface,
} from '@concepta/nestjs-repository';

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
 * upstream's `getVersionColumn()` reads it. Relations are the ones the
 * entity declares, which upstream reads by federation since Firestore
 * cannot join.
 *
 * `urn` names the rows the entity reads — one collection of one database,
 * `urn:firestore:<project>/<database>:<collection>` — so two
 * registrations of the same collection are refused at startup whatever
 * their class names.
 */
export function buildFirestoreEntityMetadata<Entity extends PlainLiteralObject>(
  entityType: Type<Entity>,
  collection: string,
  shape: FirestoreEntityColumns,
  databaseIdentity: string,
  softDeleteFieldOverride?: string,
  relations: RepositoryRelationMetadataInterface[] = [],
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
    urn: firestoreUrn(databaseIdentity, collection),
    type: entityType,
    columns: names.map((name) => ({
      name,
      isPrimary: name === FIRESTORE_ID_FIELD,
      isRemoveDate: name === softDeleteField,
      isVersion: false,
    })),
    relations,
  };
}

/** The urn naming one collection of one database. */
export function firestoreUrn(
  databaseIdentity: string,
  collection: string,
): string {
  return `urn:firestore:${databaseIdentity}:${collection}`;
}

/** Where a registered Firestore entity stores its rows. */
export interface FirestoreRelationTarget {
  readonly collection: string;
  readonly shape: FirestoreEntityColumns;
}

/**
 * Relation metadata for an entity's declared relations. Each target must
 * be registered on the same database: `findTarget` answers from the
 * adapter's own rows, and a relation to anything else fails here, at
 * startup, rather than reading nothing.
 */
export function buildFirestoreRelationMetadata(args: {
  readonly entityName: string;
  readonly shape: FirestoreEntityColumns;
  readonly databaseIdentity: string;
  readonly findTarget: (
    target: Type<PlainLiteralObject>,
  ) => FirestoreRelationTarget | undefined;
}): RepositoryRelationMetadataInterface[] {
  const { entityName, shape, databaseIdentity, findTarget } = args;
  return Object.entries(shape.relations ?? {}).map(([name, relation]) => {
    const targetType = relation.target();
    const target = findTarget(targetType);
    if (target === undefined) {
      throw new Error(
        `Firestore entity "${entityName}": relation "${name}" points at ` +
          `${targetType.name}, which this Firestore database does not ` +
          'register. Register both entities with the same ' +
          'defineFirestoreRepository.',
      );
    }
    const to = relation.to ?? FIRESTORE_ID_FIELD;
    if (!target.shape.columns.includes(to)) {
      throw new Error(
        `Firestore entity "${entityName}": relation "${name}" matches ` +
          `${targetType.name}.${to}, which is not one of its columns.`,
      );
    }
    const targetSoftDelete = target.shape.softDeleteField;
    return {
      name,
      targetEntity: target.collection,
      targetUrn: firestoreUrn(databaseIdentity, target.collection),
      targetColumns: target.shape.columns.map((column) => ({
        name: column,
        isPrimary: column === FIRESTORE_ID_FIELD,
        isRemoveDate: column === targetSoftDelete,
        isVersion: false,
      })),
      cardinality: relation.cardinality ?? 'one',
      on: { from: relation.from, to },
    };
  });
}

export function resolveSoftDeleteFieldFromMetadata<
  Entity extends PlainLiteralObject,
>(metadata: RepositoryMetadataInterface<Entity>): string | undefined {
  const column = metadata.columns.find((col) => col.isRemoveDate);
  return column?.name;
}
