import type { PlainLiteralObject, Type } from '@nestjs/common';
import { withOpenApi } from '@concepta/nestjs-core';
import { z } from 'zod';
import type { RocketsRepositoryModuleInterface } from '../../../common';
import type {
  OperationResource,
  OperationResourceDefinition,
} from '../../../domain/interfaces/operation-resource.interface';
import { ResourceKind } from '../../../domain/interfaces/resource-kind.enum';
import type {
  ResourceOperationsObject,
  RocketsResourceDefinition,
} from '../../../domain/interfaces/rockets-resource-definition.interface';
import { readFieldMetaDeep } from '../../../zod/field-meta';
import { assertEntityIdentity } from '../../../zod/base-entity';
import {
  createBoundBuilders,
  operationResource,
  type BoundBuilders,
  type OperationRecord,
} from '../../../zod/zod-operation-resource';
import type { RocketsEntityHookForResource } from '../../hooks/entity-hook';
import { defaultPathFromKey } from './defaults';

export type Model = z.ZodObject | Type<PlainLiteralObject>;
/**
 * An object output, or a `z.preprocess` whose function receives the stored
 * row. `z.ZodPreprocess<z.ZodObject>` would reject every concrete preprocess:
 * its reverse transform takes the object's specific input contravariantly.
 * The definition check still requires a real `z.preprocess`.
 */
export type Projection =
  | z.ZodObject
  | (z.ZodType<object, unknown> & {
      readonly in: z.core.$ZodTransform;
      readonly out: z.ZodObject;
    });

/** Options every form shares with its actions controller. */
export type SharedOptions = Pick<
  OperationResourceDefinition,
  'imports' | 'providers' | 'tags' | 'decorators' | 'acl'
>;

/** Opt-in entity hooks for one record action. */
export interface RecordActionHooks<
  Row extends PlainLiteralObject = PlainLiteralObject,
> {
  /**
   * Entity hooks for this action's repository calls made with
   * `ctx.context`. The owner hooks apply without being listed; nothing
   * else from the generated CRUD routes does.
   */
  readonly hooks?: readonly RocketsEntityHookForResource<Row>[];
}

/** The `op` builders of a record's `actions` callback. */
export type RecordActionBuilders<
  Base extends string,
  Row extends PlainLiteralObject,
> = BoundBuilders<Base, undefined, RecordActionHooks<Row>>;

/** One authored record action: the pending operation plus its hooks. */
export type RecordAction = OperationRecord[string] & RecordActionHooks;

export interface EndpointOptions extends SharedOptions {
  readonly path: string;
  readonly params?: z.ZodObject;
  readonly actions: (
    op: BoundBuilders<string, z.ZodObject | undefined>,
  ) => OperationRecord;
}

export interface RecordOptions extends SharedOptions {
  readonly name: string;
  readonly path?: string;
  readonly owner: string | false;
  readonly entity: Model;
  readonly output: Projection;
  readonly repository?: RocketsRepositoryModuleInterface;
  readonly operations: object;
  readonly actions?: (
    op: RecordActionBuilders<string, PlainLiteralObject>,
  ) => OperationRecord;
}

/**
 * Authored record actions. The controller is built at app assembly, after
 * the entity resolves, so owner policy and hooks bind to the real class.
 */
export interface RecordActions
  extends Pick<OperationResourceDefinition, 'imports' | 'providers'> {
  readonly operations: Readonly<Record<string, RecordAction>>;
}

/** Resolved once per registration plan, after the app selects a repository. */
export interface RecordResource<
  M extends Model = Model,
  V extends Projection = Projection,
> {
  readonly kind: ResourceKind.Record;
  readonly key: string;
  readonly entity: M;
  readonly output: V;
  readonly actions?: RecordActions;
  readonly name: string;
  readonly owner: string | false;
  readonly crud: Pick<
    RocketsResourceDefinition<PlainLiteralObject>,
    'repository' | 'path' | 'tags' | 'decorators' | 'acl' | 'dto' | 'operations'
  >;
}

const writeSchema = z.strictObject({ input: z.instanceof(z.ZodObject) });

function normalizeOperations(options: RecordOptions) {
  const { name, owner, operations } = options;
  if (
    !operations ||
    typeof operations !== 'object' ||
    Array.isArray(operations) ||
    !Object.keys(operations).length
  ) {
    throw new Error('defineResource requires an explicit operations object.');
  }

  const generated: {
    -readonly [K in keyof ResourceOperationsObject]?: ResourceOperationsObject[K];
  } = {};
  for (const [op, value] of Object.entries(operations)) {
    if (op === 'list' || op === 'read' || op === 'delete') {
      if (value !== true) throw new Error(`${name}.${op} requires true.`);
      generated[op] = {};
      continue;
    }
    if (op === 'create' || op === 'update') {
      const parsed = writeSchema.safeParse(value);
      const input = parsed.data?.input;
      if (
        !input ||
        !(input.def.catchall instanceof z.ZodNever) ||
        Object.prototype.hasOwnProperty.call(input.shape, 'id') ||
        (owner !== false &&
          Object.prototype.hasOwnProperty.call(input.shape, owner))
      ) {
        throw new Error(
          `${name}.${op} requires a strict input excluding id${
            owner === false ? '' : ` and ${owner}`
          }.`,
        );
      }
      const label = op === 'create' ? 'Create' : 'Update';
      generated[op] = {
        input: withOpenApi(input, `${name}${label}InputDto`),
      };
      continue;
    }
    throw new Error(
      `${name}.operations.${op} is not a generated operation. Use list, ` +
        `read, create, update or delete, and declare custom routes in ` +
        `actions: (op) => ({ ${op}: op.write({ ... }) }).`,
    );
  }
  return generated;
}

// Builders that remember what they built, so a hand-written object (the
// removed `{ method, handler }` form) fails here instead of compiling into
// a route with a guessed method.
function recordActionBuilders() {
  const op = createBoundBuilders<string, undefined>();
  const built = new WeakSet<object>();
  const keep = <T extends object>(pending: T): T => {
    built.add(pending);
    return pending;
  };
  const builders: RecordActionBuilders<string, PlainLiteralObject> = {
    read: (config) => keep({ ...op.read(config), hooks: config.hooks }),
    write: (config) => keep({ ...op.write(config), hooks: config.hooks }),
    delete: (config) => keep({ ...op.delete(config), hooks: config.hooks }),
    sse: (config) => keep({ ...op.sse(config), hooks: config.hooks }),
  };
  return { builders, built };
}

function authorActions(options: RecordOptions): RecordActions | undefined {
  const { name, owner, actions } = options;
  if (actions === undefined) {
    if (options.providers || options.imports) {
      throw new Error('Custom operation wiring requires a custom operation.');
    }
    return undefined;
  }
  if (typeof actions !== 'function') {
    throw new Error(`${name}.actions must be a function: (op) => ({ ... }).`);
  }
  const { builders, built } = recordActionBuilders();
  const operations: Readonly<Record<string, RecordAction>> = actions(builders);
  if (
    !operations ||
    typeof operations !== 'object' ||
    !Object.keys(operations).length
  ) {
    throw new Error(`${name}.actions must return at least one action.`);
  }
  for (const [key, action] of Object.entries(operations)) {
    if (typeof action !== 'object' || action === null || !built.has(action)) {
      throw new Error(
        `${name}.actions.${key} must be built with op.read, op.write, ` +
          `op.delete or op.sse.`,
      );
    }
    // The owner hooks and the item lookup filter by the signed-in user.
    // Without one, they cannot scope anything.
    if (owner !== false && action.public === true) {
      throw new Error(
        `${name}.actions.${key} cannot be public: rows are owned by ` +
          `"${owner}" and only a signed-in user can be scoped to them.`,
      );
    }
  }
  return { operations, providers: options.providers, imports: options.imports };
}

function persistedString(field: z.ZodType | undefined): boolean {
  if (!(field instanceof z.ZodString || field instanceof z.ZodStringFormat))
    return false;
  const { compute, relation } = readFieldMetaDeep(field);
  return compute === undefined && relation === undefined;
}

// A strict output rejects every stored column it omits, such as the owner.
// Validate only the fields it declares. Strip-mode objects already drop
// undeclared keys and a preprocess output sees the raw row by design.
function publicFields(output: Projection): Projection {
  if (
    !(output instanceof z.ZodObject) ||
    !(output.def.catchall instanceof z.ZodNever)
  ) {
    return output;
  }
  const keys = Object.keys(output.shape);
  return z.preprocess((row) => {
    if (typeof row !== 'object' || row === null) return row;
    const picked: Record<string, unknown> = {};
    for (const key of keys) {
      if (key in row) picked[key] = Reflect.get(row, key);
    }
    return picked;
  }, output);
}

const sharedKeys = [
  'path',
  'actions',
  'providers',
  'imports',
  'tags',
  'decorators',
  'acl',
];

// Never discard policy or persistence configuration from a different form.
export function defineExplicitResource(
  options: RecordOptions | EndpointOptions,
): RecordResource | OperationResource {
  const keys =
    'entity' in options
      ? [
          ...sharedKeys,
          'operations',
          'owner',
          'name',
          'entity',
          'output',
          'repository',
        ]
      : [...sharedKeys, 'params'];
  const unknown = Object.keys(options).find((key) => !keys.includes(key));
  if (unknown === 'operations') {
    throw new Error(
      'defineResource: operations lists generated record CRUD. Declare ' +
        'endpoint routes in actions: (op) => ({ ... }).',
    );
  }
  if (unknown)
    throw new Error(`defineResource: unsupported option "${unknown}".`);

  if (!('entity' in options)) {
    const { path, params, actions } = options;
    if (typeof path !== 'string' || !path.trim()) {
      throw new Error('A group of actions needs a path.');
    }
    if (typeof actions !== 'function') {
      throw new Error('defineResource requires actions: (op) => ({ ... }).');
    }
    return operationResource({
      path,
      params,
      acl: options.acl,
      providers: options.providers,
      imports: options.imports,
      tags: options.tags,
      decorators: options.decorators,
      operations: actions,
    });
  }
  const { entity, name, owner, output, repository } = options;
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error('A record resource requires a name.');
  }
  if (
    !(
      output instanceof z.ZodObject ||
      (output instanceof z.ZodPreprocess && output.out instanceof z.ZodObject)
    )
  ) {
    throw new Error(`${name} requires an output object.`);
  }
  if (entity instanceof z.ZodObject) {
    assertEntityIdentity(entity);
  } else if (typeof entity !== 'function') {
    throw new Error(`${name} requires a Zod row or entity constructor.`);
  }
  if (
    owner !== false &&
    (typeof owner !== 'string' ||
      !owner.trim() ||
      owner === 'id' ||
      (entity instanceof z.ZodObject && !persistedString(entity.shape[owner])))
  ) {
    throw new Error(`${name} requires a string owner key or owner: false.`);
  }
  // The record's identity comes from its name, whatever stores it. A mapped
  // class keeps its table; its class name never renames routes or keys.
  const key = name.charAt(0).toLowerCase() + name.slice(1);
  const path = options.path ?? defaultPathFromKey(key);
  const generated = normalizeOperations(options);
  const actions = authorActions(options);
  const response = withOpenApi(publicFields(output), `${name}ResponseDto`);
  return {
    kind: ResourceKind.Record,
    key,
    entity,
    output,
    actions,
    name,
    owner,
    crud: {
      path,
      tags: options.tags,
      decorators: options.decorators,
      acl: options.acl,
      repository,
      dto: { response },
      operations: generated,
    },
  };
}
