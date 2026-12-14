import type { PlainLiteralObject, Type } from '@nestjs/common';
import { z } from 'zod';
import {
  deriveEntityKey,
  type RocketsRepositoryModuleInterface,
} from '../../../common';
import type { CrudResource } from '../../../domain/interfaces/rockets-resource-bundle.interface';
import type { ZodResourceManifest } from '../../../zod/zod-resource-contracts';
import { resolveRelationTarget } from '../../../zod/schema-registry';
import { OwnerScopeHook } from '../../hooks/owner-scope.hook';
import { OwnerStampHook } from '../../hooks/owner-stamp.hook';
import type { RecordResource } from '../define-resource';
import { defineResource as buildCrud } from '../define-resource/define-resource';

type Entity = Type<PlainLiteralObject>;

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
    const entity = resolveEntity(resource);
    return buildCrud({
      ...crud,
      key,
      entity,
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
