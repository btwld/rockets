import {
  Injectable,
  type OnModuleInit,
  type PlainLiteralObject,
  type Type,
} from '@nestjs/common';
import { z } from 'zod';
import {
  deriveEntityKey,
  InjectDynamicRepository,
  type RocketsRepositoryModuleInterface,
} from '../../../common';
import type { RepositoryInterface } from '@concepta/nestjs-repository';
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

type Entity = Type<PlainLiteralObject>;

// Zod's structural marker for an object key that may be absent. Reading it
// runs no default, transform or refinement. Without it, Zod rejects a
// missing key, even for z.unknown() and z.any().
function acceptsAbsent(field: z.ZodType): boolean {
  return field._zod.optin === 'optional';
}

interface StoredFields {
  /** A generated input key the repository saves. */
  readonly writes: (key: string) => boolean;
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
      const key = Object.keys(input.shape).find((key) => !writes(key));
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

// Wait for app assembly so lazy output fields can reference later declarations.
// A mapped class is checked at boot against its repository's metadata.
function assertWireMatchesEntity(resource: RecordResource): void {
  const { name, entity } = resource;
  if (!(entity instanceof z.ZodObject)) return;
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
 * another source may map it. A repository with complete metadata reports
 * the real mapping once it exists, so this provider checks the record at
 * boot. Inputs must be mapped columns or relations. A required output may
 * also be a getter on the class, which every loaded row answers.
 */
function mappedFieldsCheck(resource: RecordResource, entity: Entity): Type {
  const label = `${resource.name}MappedFieldsCheck`;
  const Check = {
    [label]: class implements OnModuleInit {
      constructor(
        private readonly repo: RepositoryInterface<PlainLiteralObject>,
      ) {}

      onModuleInit(): void {
        const { columns, relations = [] } = this.repo.metadata;
        const mapped = new Set<string>([
          ...columns.map(({ name }) => name),
          ...relations.map(({ name }) => name),
        ]);
        assertStored(resource, {
          writes: (key) => mapped.has(key),
          reads: (key) => mapped.has(key) || hasGetter(entity.prototype, key),
        });
      }
    },
  }[label];
  InjectDynamicRepository(resource.key)(Check, undefined, 0);
  Injectable()(Check);
  return Check;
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

  function buildRecord(resource: RecordResource): CrudResource {
    const { key, owner, crud } = resource;
    assertWireMatchesEntity(resource);
    const entity = resolveEntity(resource);
    const checked =
      !(resource.entity instanceof z.ZodObject) &&
      (crud.repository ?? root)?.completeMetadata === true;
    return buildCrud({
      ...crud,
      key,
      entity,
      ...(checked ? { providers: [mappedFieldsCheck(resource, entity)] } : {}),
      hooks:
        owner === false
          ? undefined
          : [
              OwnerStampHook.for(entity, owner),
              OwnerScopeHook.for(entity, owner),
            ],
    });
  }
  return { registerSchema, buildRecord };
}
