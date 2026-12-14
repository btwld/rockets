import type { PlainLiteralObject, Type } from '@nestjs/common';
import type { z } from 'zod';
import type {
  OperationHandlerFn,
  OperationHttpMethod,
  OperationResource,
} from '../../../domain/interfaces/operation-resource.interface';
import type { RocketsResourceDefinition } from '../../../domain/interfaces/rockets-resource-definition.interface';
import type { CrudResource } from '../../../domain/interfaces/rockets-resource-bundle.interface';
import type { EffectiveParams } from '../../../zod/zod-operation-resource';
import { defineResource as buildCrud } from './define-resource';
import {
  type Model,
  type Projection,
  type RecordResource,
  type RecordOptions,
  type ActionOptions,
  type EndpointOptions,
  defineExplicitResource,
} from './explicit-operations';

export type { RecordResource } from './explicit-operations';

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
  create: { input: z.ZodObject; requireVersion?: never };
  /** `requireVersion` makes If-Match mandatory, as for `delete`. */
  update: { input: z.ZodObject; requireVersion?: boolean };
  /**
   * `{ requireVersion: true }` refuses a request without an If-Match
   * version with 428 and a stale one with 409.
   */
  delete: true | { requireVersion: boolean };
  replace: never;
  restore: never;
  softDelete: never;
}

type OneGenerated = {
  [K in keyof Generated]: Pick<Generated, K>;
}[keyof Generated];

// A function property (rather than a bivariant method) also checks a
// class's input against the declared schema under strictFunctionTypes.
type HandlerClass<I, O, P extends object> = Type<{
  readonly handle: OperationHandlerFn<I, O, P>;
}>;

interface Action<I, O, P extends object> {
  readonly method: OperationHttpMethod;
  readonly path?: string;
  readonly public?: boolean;
  readonly status?: number;
  readonly summary?: string;
  readonly decorators?: readonly MethodDecorator[];
  readonly input?: I & z.ZodObject;
  readonly output: O & z.ZodObject;
  readonly handler:
    | OperationHandlerFn<z.output<I>, z.output<O>, P>
    | HandlerClass<z.output<I>, z.output<O>, P>
    | { useClass: HandlerClass<z.output<I>, z.output<O>, P> };
}

// Infer schemas and path literals independently for each key before
// contextually typing the handler. Generated keys have no custom handler.
type Operations<
  I,
  O,
  Paths,
  Base extends string,
  Params extends z.ZodObject | undefined,
  Reserved extends keyof Generated = never,
> = {
  [K in keyof O]: K extends Reserved
    ? Generated[K]
    : Action<
        K extends keyof I ? I[K] : unknown,
        O[K],
        EffectiveParams<
          Base,
          K extends keyof Paths
            ? Paths[K] extends string
              ? Paths[K]
              : ''
            : '',
          Params
        >
      >;
} & {
  [K in keyof I]: K extends Reserved ? Generated[K] : { input?: I[K] };
} & {
  [K in keyof Paths]: K extends Reserved
    ? Generated[K]
    : { path?: Paths[K] & string };
};

/** Record CRUD with explicit projections and optional named actions. */
export function defineResource<
  I,
  O,
  const Paths,
  M extends Model,
  V extends Projection,
  const Base extends string = '',
>(
  definition: RecordOptions & {
    readonly entity: M;
    readonly output: V;
    readonly owner: Owner<Stored<NoInfer<M>>> | false;
    readonly path?: Base;
    readonly operations: Operations<
      I,
      O,
      Paths,
      Base,
      undefined,
      keyof Generated
    > &
      OneGenerated;
  },
): RecordResource<M, V>;
/** A group of typed HTTP actions with no persistence registration. */
export function defineResource<
  I,
  O,
  const Paths,
  const Base extends string,
  Params extends z.ZodObject | undefined = undefined,
>(
  definition: ActionOptions & {
    readonly path: Base;
    readonly params?: Params;
    readonly entity?: never;
    readonly output?: never;
    readonly owner?: never;
    readonly name?: never;
    readonly operations: Operations<I, O, Paths, Base, Params>;
  },
): OperationResource;
/** Class-based CRUD with named schemas, hooks and operation overrides. */
export function defineResource<E extends PlainLiteralObject>(
  definition: RocketsResourceDefinition<E> & {
    readonly output?: never;
    readonly owner?: never;
    readonly name?: never;
  },
): CrudResource<E>;
export function defineResource<E extends PlainLiteralObject>(
  definition: RocketsResourceDefinition<E> | RecordOptions | EndpointOptions,
): CrudResource<E> | RecordResource | OperationResource {
  if ('output' in definition || !('entity' in definition)) {
    return defineExplicitResource(definition);
  }
  if ('owner' in definition || 'name' in definition) {
    throw new Error('A record resource requires an explicit output.');
  }
  return buildCrud(definition);
}
