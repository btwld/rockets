import type { PlainLiteralObject, Type } from '@nestjs/common';

/**
 * A relation to another Firestore entity, read by federation: upstream
 * loads the related rows with a second query, since Firestore cannot
 * join. Both entities must be registered with the same
 * `defineFirestoreRepository`.
 */
export interface FirestoreEntityRelation {
  /** The related entity class. A thunk, so classes can refer to each other. */
  readonly target: () => Type<PlainLiteralObject>;
  /** This entity's field holding the link (`authorId`). */
  readonly from: string;
  /** The related entity's field it matches. Defaults to `id`. */
  readonly to?: string;
  /** `one` (the default) or `many` related rows. */
  readonly cardinality?: 'one' | 'many';
}

/** The stored shape of one entity class. */
export interface FirestoreEntityColumns {
  /** Every stored field, the `id` document key included. */
  readonly columns: readonly string[];
  /** The soft-delete date field, when the entity soft-deletes. */
  readonly softDeleteField?: string;
  /** The collection a zod schema names with `table`. */
  readonly collection?: string;
  /** What a read gives a field the document lacks (a zod `.default()`). */
  readonly defaults?: Readonly<Record<string, unknown>>;
  /** Relations the entity reads by federation, by name. */
  readonly relations?: Readonly<Record<string, FirestoreEntityRelation>>;
}

/** Options for {@link defineFirestoreEntity}. */
export interface DefineFirestoreEntityOptions<
  Entity extends PlainLiteralObject,
> {
  /** Every stored field. `id`, the document key, is added when left out. */
  readonly columns: ReadonlyArray<keyof Entity & string>;
  /** The soft-delete date field; it must be one of `columns`. */
  readonly softDeleteField?: keyof Entity & string;
  /**
   * Relations read by federation, by name. A resource that declares
   * `rel(Target, name, { federated: true })` needs the relation here.
   */
  readonly relations?: Readonly<
    Partial<
      Record<
        keyof Entity & string,
        FirestoreEntityRelation & { readonly from: keyof Entity & string }
      >
    >
  >;
}

const FIRESTORE_ID_FIELD = 'id';

const entityColumns = new WeakMap<
  Type<PlainLiteralObject>,
  FirestoreEntityColumns
>();

/**
 * Declares the fields a hand-written entity class stores. Firestore has no
 * schema, and a class's declared fields leave nothing on its prototype, so
 * the adapter cannot list them on its own. A zod resource compiled with
 * `firestoreZodEntityCompiler` declares them from its schema instead.
 *
 * ```ts
 * defineFirestoreEntity(ReportEntity, {
 *   columns: ['id', 'title', 'authorId', 'dateRemoved'],
 *   softDeleteField: 'dateRemoved',
 *   relations: { author: { target: () => AuthorEntity, from: 'authorId' } },
 * });
 * ```
 */
export function defineFirestoreEntity<Entity extends PlainLiteralObject>(
  entity: Type<Entity>,
  options: DefineFirestoreEntityOptions<Entity>,
): Type<Entity> {
  const relations: Record<string, FirestoreEntityRelation> = {};
  for (const [name, relation] of Object.entries(options.relations ?? {})) {
    if (relation !== undefined) relations[name] = relation;
  }
  registerFirestoreEntityColumns(entity, {
    columns: options.columns,
    softDeleteField: options.softDeleteField,
    ...(Object.keys(relations).length > 0 ? { relations } : {}),
  });
  return entity;
}

/** Records an entity's stored shape. Shared with the zod compiler. */
export function registerFirestoreEntityColumns(
  entity: Type<PlainLiteralObject>,
  shape: FirestoreEntityColumns,
): void {
  const columns = shape.columns.includes(FIRESTORE_ID_FIELD)
    ? [...shape.columns]
    : [FIRESTORE_ID_FIELD, ...shape.columns];
  if (
    shape.softDeleteField !== undefined &&
    !columns.includes(shape.softDeleteField)
  ) {
    throw new Error(
      `Firestore entity "${entity.name}": softDeleteField ` +
        `"${shape.softDeleteField}" is not one of its columns.`,
    );
  }
  for (const [name, relation] of Object.entries(shape.relations ?? {})) {
    if (!columns.includes(relation.from)) {
      throw new Error(
        `Firestore entity "${entity.name}": relation "${name}" is read by ` +
          `"${relation.from}", which is not one of its columns.`,
      );
    }
  }
  entityColumns.set(entity, { ...shape, columns });
}

/** The stored shape recorded for `entity`; fails when none was. */
export function getFirestoreEntityColumns(
  entity: Type<PlainLiteralObject>,
): FirestoreEntityColumns {
  const shape = entityColumns.get(entity);
  if (shape === undefined) {
    throw new Error(
      `Firestore entity "${entity.name}" declares no columns. Call ` +
        `defineFirestoreEntity(${entity.name}, { columns: [...] }) for a ` +
        'hand-written class, or compile its zod schema with ' +
        "firestoreZodEntityCompiler from '@concepta/rockets-repository-firestore/zod'.",
    );
  }
  return shape;
}

export { FIRESTORE_ID_FIELD };
