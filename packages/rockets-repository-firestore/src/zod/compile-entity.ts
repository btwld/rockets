import type { PlainLiteralObject, Type } from '@nestjs/common';
import type {
  SchemaEntityCompiler,
  SchemaEntityCompilerOptions,
} from '@concepta/rockets-core';
import {
  readEntityMeta,
  registerSchemaEntity,
  unwrapField,
  type SchemaPersistenceRow,
} from '@concepta/rockets-core/zod';
import { z } from 'zod';

import {
  FIRESTORE_ID_FIELD,
  registerFirestoreEntityColumns,
} from '../repository/firestore-entity-columns';

/**
 * Firestore implementation of the adapter-neutral
 * {@link SchemaEntityCompiler} contract from `@concepta/rockets-core`. It
 * narrows the `unknown` schema to a zod object (boot-time error otherwise)
 * and delegates to {@link compileEntity}.
 */
export const firestoreZodEntityCompiler: SchemaEntityCompiler = {
  compileEntity(
    schema: unknown,
    options: SchemaEntityCompilerOptions,
  ): Type<PlainLiteralObject> {
    if (!(schema instanceof z.ZodObject)) {
      throw new Error(
        `[firestoreZodEntityCompiler] "${options.name}" received a schema ` +
          'that is not a zod object — this compiler only supports zod v4 ' +
          'object schemas.',
      );
    }
    return compileEntity(schema, options);
  },
};

/** Options for {@link compileEntity}. */
export interface CompileEntityOptions {
  /** Class name, e.g. `TagEntity` — drives `deriveEntityKey`. */
  readonly name: string;
  /** Collection id, used unless the registration sets `collection`. */
  readonly table: string;
}

/**
 * Compiles a zod object schema into a named entity class and records its
 * stored fields for the Firestore adapter: every schema field except
 * computed ones, with `id` as the document key and an `f.deletedAt()`
 * field as the soft-delete date.
 *
 * Firestore keeps no schema, so a document missing a field reads it as
 * its `.default()` value, or `null`. What this adapter cannot honour fails
 * here, at definition time:
 *
 * - `f.version()`: the adapter keeps no version counter, so there would be
 *   no compare-and-swap behind it.
 * - `f.createdAt()` / `f.updatedAt()`: the adapter stamps no timestamps,
 *   and the response would hold `null`. Use `f.date()` and set it in a hook.
 * - Unique fields: the document id is a generated uuid, so nothing would
 *   enforce them.
 * - `hasMany`, and a relation the resource joins (`expose`, or
 *   `include: 'default'`): Firestore cannot join.
 * - `onDelete` on a relation: Firestore enforces no foreign keys.
 * - A primary key on any field but `id`.
 *
 * Index hints and raw `db.column` options are TypeORM's and are ignored.
 */
export function compileEntity<S extends z.ZodObject>(
  schema: S,
  options: CompileEntityOptions,
): Type<SchemaPersistenceRow<S>> {
  const cls = class {};
  Object.defineProperty(cls, 'name', { value: options.name });

  const columns: string[] = [];
  const defaults: Record<string, unknown> = {};
  const softDeleteFields: string[] = [];
  for (const [key, field] of Object.entries(schema.shape)) {
    const path = `${options.name}.${key}`;
    const column = compileColumn(key, field, path);
    if (column === undefined) continue;
    columns.push(key);
    if (column.softDelete) softDeleteFields.push(key);
    if (column.hasDefault) {
      // Asked for on every read: `.default(() => new Date())` would
      // otherwise answer with the moment the schema was compiled.
      Object.defineProperty(defaults, key, {
        enumerable: true,
        get: () => unwrapField(field, path).defaultValue,
      });
    }
  }

  if (softDeleteFields.length > 1) {
    throw new Error(
      `[firestoreZodEntityCompiler] "${options.name}" marks more than one ` +
        `soft-delete field (${softDeleteFields.join(', ')}).`,
    );
  }
  if ((readEntityMeta(schema).unique ?? []).length) {
    throw new Error(
      `[firestoreZodEntityCompiler] "${options.name}" declares unique ` +
        'constraints, which the Firestore adapter cannot enforce on a ' +
        'generated document id.',
    );
  }

  registerFirestoreEntityColumns(cls, {
    columns,
    softDeleteField: softDeleteFields[0],
    collection: options.table,
    defaults,
  });
  registerSchemaEntity(schema, cls);
  // Sanctioned boundary assertion: Firestore stores the schema's output
  // fields as they are; {@link SchemaPersistenceRow} is that output.
  return cls as Type<SchemaPersistenceRow<S>>;
}

function compileColumn(
  key: string,
  field: z.ZodType,
  path: string,
):
  | {
      readonly softDelete: boolean;
      readonly hasDefault: boolean;
    }
  | undefined {
  const { meta, hasDefault } = unwrapField(field, path);
  const db = meta.db ?? {};
  const reject = (reason: string): never => {
    throw new Error(`[firestoreZodEntityCompiler] "${path}" ${reason}`);
  };

  // Computed response fields are never stored.
  if (meta.compute !== undefined) return undefined;

  if (db.pk === true && key !== FIRESTORE_ID_FIELD) {
    reject(
      `is the primary key, but a Firestore document's key is its "${FIRESTORE_ID_FIELD}" field.`,
    );
  }
  if (db.version === true) {
    reject(
      'is a version column (f.version()), and the Firestore adapter keeps no version counter.',
    );
  }
  if (db.createdAt === true || db.updatedAt === true) {
    reject(
      'is a generated timestamp, and the Firestore adapter stamps none. Use f.date() and set it in a hook.',
    );
  }
  if (db.unique === true) {
    reject(
      'is unique, which the Firestore adapter cannot enforce on a generated document id.',
    );
  }

  const relation = meta.relation;
  if (relation !== undefined) {
    if ((relation.kind ?? 'manyToOne') === 'hasMany') {
      reject('is a hasMany relation, and Firestore cannot join.');
    }
    if (relation.onDelete !== undefined) {
      reject(
        'sets onDelete, and Firestore enforces no foreign keys. Drop onDelete.',
      );
    }
    if (relation.expose === true || relation.include === 'default') {
      reject(
        "is a relation the resource joins, and Firestore cannot join. Drop expose, or set include: 'never'.",
      );
    }
  }

  return { softDelete: db.deletedAt === true, hasDefault };
}
