import type { PlainLiteralObject, Provider, Type } from '@nestjs/common';
import { z } from 'zod';
import {
  deriveEntityKey,
  type RepositoryStoredFieldsSource,
  type RocketsRepositoryModuleInterface,
} from '../../../common';
import type { CrudResource } from '../../../domain/interfaces/rockets-resource-bundle.interface';
import type { ZodResourceManifest } from '../../../zod/zod-resource-contracts';
import {
  readFieldMetaDeep,
  relationPropertyFor,
} from '../../../zod/field-meta';
import { resolveRelationTarget } from '../../../zod/schema-registry';
import { OwnerScopeHook } from '../../hooks/owner-scope.hook';
import { OwnerStampHook } from '../../hooks/owner-stamp.hook';
import type { RecordResource } from '../define-resource';
import { defineResource as buildCrud } from '../define-resource/define-resource';
import {
  rejectOverlappingWrites,
  SharedConnectionWrites,
} from '../define-resource/record-write-contract';

type Entity = Type<PlainLiteralObject>;

// Zod's structural marker for an object key that may be absent. Reading it
// runs no default, transform or refinement. Without it, Zod rejects a
// missing key, even for z.unknown() and z.any().
function acceptsAbsent(field: z.ZodType): boolean {
  return field._zod.optin === 'optional';
}

interface StoredFields {
  /** A generated input key the repository saves for that operation. */
  readonly writes: (key: string, op: 'create' | 'update') => boolean;
  /** A required output key every loaded row carries. */
  readonly reads: (key: string) => boolean;
}

function assertStored(
  { name, output, crud: { operations } }: RecordResource,
  { writes, reads }: StoredFields,
): void {
  if (operations && ('create' in operations || 'update' in operations)) {
    for (const op of ['create', 'update'] as const) {
      const input = operations[op]?.input;
      if (!(input instanceof z.ZodObject)) continue;
      const key = Object.keys(input.shape).find((key) => !writes(key, op));
      if (key !== undefined) {
        throw new Error(
          `${name}.${op} input "${key}" is not stored by the entity. Add it to the entity or remove it from the input.`,
        );
      }
    }
  }
  // A preprocess output is the author's projection and may derive fields.
  if (!(output instanceof z.ZodObject)) return;
  for (const [key, field] of Object.entries(output.shape)) {
    if (!reads(key) && !acceptsAbsent(field)) {
      throw new Error(
        `${name} output requires "${key}", which the entity does not store. Add it to the entity, make it optional or derive it in a z.preprocess output.`,
      );
    }
  }
}

function requiresVersion({ crud: { operations } }: RecordResource): boolean {
  if (!operations) return false;
  return (
    ('update' in operations && operations.update?.requireVersion === true) ||
    ('delete' in operations && operations.delete?.requireVersion === true)
  );
}

// Unlike a transform, Zod's overwrite retains the original schema type.
// Either the object or the version field can rewrite the stored value.
function rewritesValue(schema: z.ZodType): boolean {
  return (
    schema.def.checks?.some(
      (check) => check instanceof z.core.$ZodCheckOverwrite,
    ) ?? false
  );
}

function servesStoredNumber(field: z.ZodType): boolean {
  const inner = field instanceof z.ZodDefault ? field.def.innerType : field;
  return (
    inner instanceof z.ZodNumber &&
    inner.def.coerce !== true &&
    !rewritesValue(inner) &&
    (inner === field || !rewritesValue(field))
  );
}

// If-Match names the version a client read, so every read must serve the
// stored version unchanged. The server sets every version.
function assertVersion(
  { name, output, crud: { operations } }: RecordResource,
  version: string | undefined,
): void {
  if (version === undefined) {
    throw new Error(
      `${name} requires a version column for requireVersion. Add f.version() to the row or a version column to the class.`,
    );
  }
  // A preprocess output may rewrite the row before any field check runs.
  if (!(output instanceof z.ZodObject)) {
    throw new Error(
      `${name} requires a plain object output with requireVersion, so clients read the stored version.`,
    );
  }
  const field = output.shape[version];
  if (!Object.prototype.hasOwnProperty.call(output.shape, version)) {
    throw new Error(
      `${name} output must declare the version "${version}" that If-Match names.`,
    );
  }
  if (rewritesValue(output) || !servesStoredNumber(field)) {
    throw new Error(
      `${name} output "${version}" must be a number or f.version(), without optional, nullable, coercion or transform, so clients read the stored version.`,
    );
  }
  if (!operations || !('create' in operations || 'update' in operations)) {
    return;
  }
  for (const op of ['create', 'update'] as const) {
    const input = operations[op]?.input;
    if (!(input instanceof z.ZodObject)) continue;
    if (rewritesValue(input)) {
      throw new Error(
        `${name}.${op} input must not use object-level .overwrite() because the server sets "${version}".`,
      );
    }
    if (Object.prototype.hasOwnProperty.call(input.shape, version)) {
      throw new Error(
        `${name}.${op} input must not contain the version "${version}". The server sets it.`,
      );
    }
  }
}

// Wait for app assembly so lazy output fields can reference later declarations.
// A mapped class is checked at boot against its repository's metadata.
function assertWireMatchesEntity(resource: RecordResource): void {
  const { name, entity } = resource;
  if (!(entity instanceof z.ZodObject)) return;
  if (requiresVersion(resource)) {
    assertVersion(
      resource,
      Object.keys(entity.shape).find(
        (key) => readFieldMetaDeep(entity.shape[key]).db?.version === true,
      ),
    );
  }
  const stored = new Set<string>();
  for (const [key, field] of Object.entries(entity.shape)) {
    const { compute, relation } = readFieldMetaDeep(field);
    if (compute !== undefined) continue;
    stored.add(key);
    if (relation !== undefined && relation.kind !== 'hasMany') {
      stored.add(relationPropertyFor(key, relation, `${name}.${key}`));
    }
  }
  const has = (key: string) => stored.has(key);
  assertStored(resource, { writes: has, reads: has });
}

function hasGetter(target: object | null, key: string): boolean {
  for (
    let proto = target;
    proto !== null;
    proto = Object.getPrototypeOf(proto)
  ) {
    const descriptor = Object.getOwnPropertyDescriptor(proto, key);
    if (descriptor) return descriptor.get !== undefined;
  }
  return false;
}

/**
 * Decorators cannot prove a class field is unmapped: an `EntitySchema` or
 * another source may map it, and column options decide what each write
 * saves. A store with a fixed mapping reports its real top-level fields
 * once that mapping exists, so this provider checks the record at boot.
 * Create and update inputs must be fields that operation saves. A required
 * output must be loaded, or be a getter on the class. A required version
 * must be the class's version column.
 */
function storedFieldsCheck(
  resource: RecordResource,
  entity: Entity,
  source: RepositoryStoredFieldsSource,
): Provider {
  return {
    provide: Symbol(`${resource.name}StoredFieldsCheck`),
    inject: [...source.inject],
    useFactory: (...dependencies: unknown[]) => {
      const { insert, update, select, version } = source.resolve(
        entity,
        ...dependencies,
      );
      if (requiresVersion(resource)) {
        assertVersion(resource, version);
        // A default would stand in for a version the read never loaded.
        if (version !== undefined && !select.has(version)) {
          throw new Error(
            `${resource.name} version "${version}" is not loaded on read. Select the version column.`,
          );
        }
      }
      assertStored(resource, {
        writes: (key, op) => (op === 'create' ? insert : update).has(key),
        reads: (key) => select.has(key) || hasGetter(entity.prototype, key),
      });
      return true;
    },
  };
}

// TypeORM evaluates relation thunks after planning. Keep each store's
// bindings alive for that lookup without sharing them between app boots.
function storeBindings() {
  const rows = new Map<z.ZodObject, Map<string, Entity>>();
  function resolveRelation(target: () => unknown, path: string): Entity {
    const schema = target();
    if (!(schema instanceof z.ZodObject)) {
      return resolveRelationTarget(() => schema, path);
    }
    const tables = rows.get(schema);
    if (!tables?.size) {
      throw new Error(`Relation "${path}" has no target in this repository.`);
    }
    if (tables.size > 1) {
      throw new Error(
        `Relation "${path}" is ambiguous across tables: ${[
          ...tables.keys(),
        ].join(', ')}.`,
      );
    }
    return [...tables.values()][0];
  }
  return { rows, resolveRelation };
}

export function createRecordResourceBuilder(
  root?: RocketsRepositoryModuleInterface,
) {
  const stores = new Map<
    RocketsRepositoryModuleInterface,
    ReturnType<typeof storeBindings>
  >();

  function binding(
    repository: RocketsRepositoryModuleInterface,
    schema: z.ZodObject,
  ) {
    const store = stores.get(repository) ?? storeBindings();
    stores.set(repository, store);
    const tables = store.rows.get(schema) ?? new Map<string, Entity>();
    store.rows.set(schema, tables);
    return { tables, resolveRelation: store.resolveRelation };
  }

  // A mixed plan may still use zodResource for a parent. Only import the
  // mapping carried by a real registration on this store. Lazy lookup keeps
  // child-before-parent declaration order valid.
  function registerSchema(
    bundle: CrudResource & { readonly zod?: ZodResourceManifest },
  ) {
    const repository = bundle.persistence.module ?? root;
    if (!repository || !bundle.zod) return;
    const { schema, table, name } = bundle.zod.definition;
    binding(repository, schema).tables.set(
      table ?? `${name.toLowerCase()}s`,
      bundle.persistence.entity.entity,
    );
  }

  function resolveEntity({ name, entity, key, crud }: RecordResource): Entity {
    if (!(entity instanceof z.ZodObject)) return entity;
    const repository = crud.repository ?? root;
    const compiler = repository?.entityCompiler;
    if (!repository || !compiler) {
      throw new Error(
        `${name} needs a compiler on its repository or an existing entity class.`,
      );
    }
    const { tables, resolveRelation } = binding(repository, entity);
    const table = `${key}s`;
    const existing = tables.get(table);
    if (existing) return existing;
    const target = compiler.compileEntity(entity, {
      name: `${name}Entity`,
      table,
      resolveRelation,
    });
    if (deriveEntityKey(target) !== key) {
      throw new Error(`${name} resolved an inconsistent repository key.`);
    }
    tables.set(table, target);
    return target;
  }

  // One flag per shared-connection store in this app.
  const sharedWrites = new Map<
    RocketsRepositoryModuleInterface,
    SharedConnectionWrites
  >();
  function overlapGuard(
    repository: RocketsRepositoryModuleInterface | undefined,
  ): SharedConnectionWrites | undefined {
    if (!repository?.sharedConnection) return undefined;
    const writes = sharedWrites.get(repository) ?? new SharedConnectionWrites();
    sharedWrites.set(repository, writes);
    return writes;
  }

  function buildRecord(resource: RecordResource) {
    const { key, owner, crud, actions } = resource;
    const repository = crud.repository ?? root;
    const writes = overlapGuard(repository);
    assertWireMatchesEntity(resource);
    const entity = resolveEntity(resource);
    const stored =
      resource.entity instanceof z.ZodObject
        ? undefined
        : repository?.storedFields;
    // Fail closed: only the store's mapping can confirm a class's version.
    if (
      !stored &&
      !(resource.entity instanceof z.ZodObject) &&
      requiresVersion(resource)
    ) {
      throw new Error(
        `${resource.name} requires a version column for requireVersion, and repository "${repository?.name}" does not report stored fields to confirm it.`,
      );
    }
    const generated = buildCrud({
      ...crud,
      key,
      entity,
      ...(stored
        ? { providers: [storedFieldsCheck(resource, entity, stored)] }
        : {}),
      ...(writes
        ? {
            decorators: [
              rejectOverlappingWrites(writes),
              ...(crud.decorators ?? []),
            ],
          }
        : {}),
      hooks:
        owner === false
          ? undefined
          : [
              OwnerStampHook.for(entity, owner),
              OwnerScopeHook.for(entity, owner),
            ],
    });
    if (!actions || !writes) return { generated, actions };
    const providers = [
      ...actions.providers,
      { provide: SharedConnectionWrites, useValue: writes },
    ];
    return { generated, actions: { ...actions, providers } };
  }
  return { registerSchema, buildRecord };
}
