import type { PlainLiteralObject, Type } from '@nestjs/common';
import type { z } from 'zod';
import type { OperationResource } from '../../../domain/interfaces/operation-resource.interface';
import type { RocketsResourceDefinition } from '../../../domain/interfaces/rockets-resource-definition.interface';
import type { CrudResource } from '../../../domain/interfaces/rockets-resource-bundle.interface';
import type {
  BoundBuilders,
  OperationRecord,
  ZodOperationResource,
} from '../../../zod/zod-operation-resource';
import { defineResource as buildCrud } from './define-resource';
import {
  type Model,
  type Projection,
  type RecordActionBuilders,
  type RecordResource,
  type RecordOptions,
  type SharedOptions,
  type EndpointOptions,
  defineExplicitResource,
} from './explicit-operations';

export type {
  RecordAction,
  RecordActionBuilders,
  RecordActionHooks,
  RecordActions,
  RecordResource,
} from './explicit-operations';

type Stored<M extends Model> = M extends z.ZodObject
  ? z.output<M>
  : M extends Type<infer Row>
  ? Row
  : never;

type Owner<Row> = Exclude<
  {
    [K in keyof Row]: Row[K] extends string ? K : never;
  }[keyof Row] &
    string,
  'id'
>;

interface Generated {
  list: true;
  read: true;
  create: { input: z.ZodObject };
  update: { input: z.ZodObject };
  delete: true;
}

// Every key optional, at least one present. Custom routes go in `actions`.
type GeneratedOperations = Partial<Generated> &
  {
    [K in keyof Generated]: Pick<Generated, K>;
  }[keyof Generated];

/**
 * Record CRUD with an explicit projection. `operations` enables generated
 * routes; `actions` adds typed custom routes on the same path, built with
 * the `op` builders of `operationResource`.
 */
export function defineResource<
  M extends Model,
  V extends Projection,
  const Base extends string = '',
>(
  definition: Omit<RecordOptions, 'operations' | 'actions'> & {
    readonly entity: M;
    readonly output: V;
    readonly owner: Owner<Stored<NoInfer<M>>> | false;
    readonly path?: Base;
    readonly operations: GeneratedOperations;
    readonly actions?: (
      op: RecordActionBuilders<Base, Stored<NoInfer<M>>>,
    ) => OperationRecord;
  },
): RecordResource<M, V>;
/** A group of typed HTTP actions with no persistence registration. */
export function defineResource<
  const Base extends string,
  TOps extends OperationRecord,
  Params extends z.ZodObject | undefined = undefined,
>(
  definition: SharedOptions & {
    readonly path: Base;
    readonly params?: Params;
    readonly entity?: never;
    readonly output?: never;
    readonly owner?: never;
    readonly name?: never;
    readonly operations?: never;
    readonly actions: (op: BoundBuilders<Base, Params>) => TOps;
  },
): ZodOperationResource<TOps>;
/** Class-based CRUD with named schemas, hooks and operation overrides. */
export function defineResource<E extends PlainLiteralObject>(
  definition: RocketsResourceDefinition<E> & {
    readonly output?: never;
    readonly owner?: never;
    readonly name?: never;
    readonly actions?: never;
  },
): CrudResource<E>;
export function defineResource<E extends PlainLiteralObject>(
  definition: RocketsResourceDefinition<E> | RecordOptions | EndpointOptions,
): CrudResource<E> | RecordResource | OperationResource {
  if ('output' in definition || !('entity' in definition)) {
    return defineExplicitResource(definition);
  }
  if (
    'owner' in definition ||
    'name' in definition ||
    'actions' in definition
  ) {
    throw new Error('A record resource requires an explicit output.');
  }
  return buildCrud(definition);
}
