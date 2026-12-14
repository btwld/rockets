import type { PlainLiteralObject, Type } from '@nestjs/common';
import { withOpenApi } from '@concepta/nestjs-core';
import { z } from 'zod';
import {
  deriveEntityKey,
  type RocketsRepositoryModuleInterface,
} from '../../../common';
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
  operationResource,
  pendingJsonOperation,
  type OperationRecord,
} from '../../../zod/zod-operation-resource';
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

export interface ActionOptions
  extends Pick<
    OperationResourceDefinition,
    'imports' | 'providers' | 'tags' | 'decorators'
  > {
  readonly operations: object;
}

export interface EndpointOptions extends ActionOptions {
  readonly path: string;
  readonly params?: z.ZodObject;
}

export interface RecordOptions extends ActionOptions {
  readonly name: string;
  readonly path?: string;
  readonly owner: string | false;
  readonly entity: Model;
  readonly output: Projection;
  readonly repository?: RocketsRepositoryModuleInterface;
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
  readonly actions?: OperationResource;
  readonly name: string;
  readonly owner: string | false;
  readonly crud: Pick<
    RocketsResourceDefinition<PlainLiteralObject>,
    'repository' | 'path' | 'tags' | 'decorators' | 'dto' | 'operations'
  >;
}

const actionSchema = z.strictObject({
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  path: z.string().optional(),
  public: z.boolean().optional(),
  status: z.int().min(200).max(299).optional(),
  summary: z.string().optional(),
  decorators: z
    .array(z.custom<MethodDecorator>((v) => typeof v === 'function'))
    .optional(),
  input: z.instanceof(z.ZodObject).optional(),
  output: z.instanceof(z.ZodObject),
  handler: z.unknown(), // operationResource validates function/class/useClass.
});

const writeSchema = z.strictObject({ input: z.instanceof(z.ZodObject) });

function normalizeOperations(options: RecordOptions | EndpointOptions) {
  const { operations } = options;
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
  const actions: Record<string, OperationRecord[string]> = Object.create(null);
  for (const [op, value] of Object.entries(operations)) {
    if ('entity' in options) {
      const { name, owner } = options;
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
      if (op === 'replace' || op === 'restore' || op === 'softDelete') {
        throw new Error(`${name}.${op} is reserved for generated operations.`);
      }
    }

    const parsed = actionSchema.safeParse(value);
    if (!parsed.success) {
      throw new Error(
        `Invalid custom operation: ${op}. ${parsed.error.message}`,
      );
    }
    const { method } = parsed.data;
    const builder =
      method === 'GET' ? 'read' : method === 'DELETE' ? 'delete' : 'write';
    actions[op] = pendingJsonOperation(builder, parsed.data);
  }
  return { generated, actions };
}

function buildActions(
  options: ActionOptions,
  path: string,
  actions: OperationRecord,
  params?: z.ZodObject,
): OperationResource {
  if (typeof path !== 'string' || !path.trim()) {
    throw new Error('A group of operations needs a path.');
  }
  return operationResource({
    path,
    params,
    providers: options.providers,
    imports: options.imports,
    tags: options.tags,
    decorators: options.decorators,
    operations: () => actions,
  });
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
  'operations',
  'providers',
  'imports',
  'tags',
  'decorators',
];

// Never discard policy or persistence configuration from a different form.
export function defineExplicitResource(
  options: RecordOptions | EndpointOptions,
): RecordResource | OperationResource {
  const keys =
    'entity' in options
      ? [...sharedKeys, 'owner', 'name', 'entity', 'output', 'repository']
      : [...sharedKeys, 'params'];
  const unknown = Object.keys(options).find((key) => !keys.includes(key));
  if (unknown)
    throw new Error(`defineResource: unsupported option "${unknown}".`);

  const { generated, actions } = normalizeOperations(options);
  if (!('entity' in options)) {
    return buildActions(options, options.path, actions, options.params);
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
  const key =
    entity instanceof z.ZodObject
      ? name.charAt(0).toLowerCase() + name.slice(1)
      : deriveEntityKey(entity);
  const path = options.path ?? defaultPathFromKey(key);
  if (!Object.keys(generated).length) {
    throw new Error(`${name} requires at least one generated operation.`);
  }
  const custom = Object.keys(actions).length
    ? buildActions(options, path, actions)
    : undefined;
  if (!custom && (options.providers || options.imports)) {
    throw new Error('Custom operation wiring requires a custom operation.');
  }
  const response = withOpenApi(publicFields(output), `${name}ResponseDto`);
  return {
    kind: ResourceKind.Record,
    key,
    entity,
    output,
    actions: custom,
    name,
    owner,
    crud: {
      path,
      tags: options.tags,
      decorators: options.decorators,
      repository,
      dto: { response },
      operations: generated,
    },
  };
}
