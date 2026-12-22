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
import {
  keepTransactionOptions,
  keepWriteGuard,
  rejectOverlappingWrites,
  requireIfMatch,
  validateRecordWrites,
} from './record-write-contract';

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

const writeSchema = {
  create: z.strictObject({ input: z.instanceof(z.ZodObject) }),
  update: z.strictObject({
    input: z.instanceof(z.ZodObject),
    requireVersion: z.boolean().optional(),
  }),
};
const deleteSchema = z.union([
  z.literal(true),
  z.strictObject({ requireVersion: z.boolean() }),
]);

function declaresRequireVersion(value: unknown): boolean {
  return (
    typeof value === 'object' && value !== null && 'requireVersion' in value
  );
}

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
      if (
        (op === 'list' || op === 'read' || op === 'create') &&
        declaresRequireVersion(value)
      ) {
        throw new Error(
          `${name}.requireVersion is only read by update and delete, which take If-Match.`,
        );
      }
      if (op === 'list' || op === 'read') {
        if (value !== true) throw new Error(`${name}.${op} requires true.`);
        generated[op] = {};
        continue;
      }
      if (op === 'delete') {
        const parsed = deleteSchema.safeParse(value);
        if (!parsed.success) {
          throw new Error(
            `${name}.delete requires true or { requireVersion: boolean }.`,
          );
        }
        generated.delete =
          parsed.data !== true && parsed.data.requireVersion
            ? { requireVersion: true }
            : {};
        continue;
      }
      if (
        op === 'update' &&
        typeof value === 'object' &&
        value !== null &&
        'requireVersion' in value &&
        value.requireVersion !== undefined &&
        typeof value.requireVersion !== 'boolean'
      ) {
        throw new Error(`${name}.update requireVersion must be a boolean.`);
      }
      if (op === 'create' || op === 'update') {
        const parsed = writeSchema[op].safeParse(value);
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
          // false is the default: If-Match stays optional.
          ...(parsed.data &&
          'requireVersion' in parsed.data &&
          parsed.data.requireVersion
            ? { requireVersion: true }
            : {}),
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
    const guard = 'entity' in options && method !== 'GET';
    actions[op] = pendingJsonOperation(builder, {
      ...parsed.data,
      decorators: guard
        ? [...(parsed.data.decorators ?? []), keepWriteGuard]
        : parsed.data.decorators,
    });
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
    decorators:
      'entity' in options
        ? [rejectOverlappingWrites(), ...(options.decorators ?? [])]
        : options.decorators,
    operations: () => actions,
  });
}

function persistedString(field: z.ZodType | undefined): boolean {
  if (!(field instanceof z.ZodString || field instanceof z.ZodStringFormat))
    return false;
  const { compute, relation } = readFieldMetaDeep(field);
  return compute === undefined && relation === undefined;
}

// Zod's own marker for a key that may be absent, read without running
// schema code. A default also accepts absence, but fills a value in.
function acceptsAbsent(field: z.ZodType): boolean {
  return field._zod.optin === 'optional';
}

// True only when the structure alone shows that the field rejects null.
// Coercion, catch, lazy, custom fields and pipes whose input side is a
// transform, such as `z.preprocess`, may turn null into a valid value, so
// they keep the stored value unchanged. A pipe whose input side rejects
// null, such as `z.string().transform(...)`, fails before its transform.
function rejectsNull(field: z.core.$ZodType): boolean {
  if (
    field instanceof z.ZodOptional ||
    field instanceof z.ZodDefault ||
    field instanceof z.ZodReadonly
  ) {
    return rejectsNull(field.def.innerType);
  }
  if (field instanceof z.ZodPipe) {
    return rejectsNull(field.def.in);
  }
  if (field instanceof z.ZodLiteral) {
    return !field.def.values.includes(null);
  }
  if (field instanceof z.ZodUnion) {
    return field.options.every(rejectsNull);
  }
  if (
    field instanceof z.ZodString ||
    field instanceof z.ZodNumber ||
    field instanceof z.ZodBoolean ||
    field instanceof z.ZodBigInt ||
    field instanceof z.ZodDate
  ) {
    return field.def.coerce !== true;
  }
  return (
    field instanceof z.ZodStringFormat ||
    field instanceof z.ZodEnum ||
    field instanceof z.ZodObject ||
    field instanceof z.ZodArray ||
    field instanceof z.ZodTuple ||
    field instanceof z.ZodRecord
  );
}

// SQL stores an omitted optional value as NULL and returns it on every
// read. For a key the output declares optional and cannot hold null in,
// NULL means "not set": drop it, as the write never sent it. A nullable or
// nullish key keeps its null. Keys are read on first use so lazy and
// later-declared fields resolve at request time.
function absentWhenNull(output: z.ZodObject) {
  let keys: readonly string[] | undefined;
  return (row: Record<string, unknown>): Record<string, unknown> => {
    keys ??= Object.entries(output.shape)
      .filter(([, field]) => acceptsAbsent(field) && rejectsNull(field))
      .map(([key]) => key);
    if (!keys.some((key) => row[key] === null)) return row;
    // Keep the prototype so class getters still answer on the copy.
    const copy: Record<string, unknown> = Object.assign(
      Object.create(Object.getPrototypeOf(row)),
      row,
    );
    for (const key of keys) {
      if (copy[key] === null) delete copy[key];
    }
    return copy;
  };
}

function isRow(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

// Every output reads stored rows through here. A strict output also rejects
// each stored column it omits, such as the owner, so it validates only the
// fields it declares. A preprocess output receives the raw row by design;
// its declared object sees the author's projection. The projection is
// cloned from its own definition, so checks chained on it (`.refine()`)
// and its metadata stay in force.
function publicFields(output: Projection): z.ZodType {
  if (output instanceof z.ZodPipe) {
    const absent = absentWhenNull(output.out);
    return output.clone(
      {
        ...output.def,
        out: z.preprocess(
          (row) => (isRow(row) ? absent(row) : row),
          output.out,
        ),
      },
      { parent: true },
    );
  }
  if (!(output instanceof z.ZodObject)) return output;
  const absent = absentWhenNull(output);
  if (!(output.def.catchall instanceof z.ZodNever)) {
    return z.preprocess((row) => (isRow(row) ? absent(row) : row), output);
  }
  const keys = Object.keys(output.shape);
  return z.preprocess((row) => {
    if (!isRow(row)) return row;
    const picked: Record<string, unknown> = {};
    for (const key of keys) {
      if (key in row) picked[key] = Reflect.get(row, key);
    }
    return absent(picked);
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
  // Generated writes check the saved row inside their transaction.
  const validated = validateRecordWrites(response);
  const writes: string[] = [];
  for (const op of ['create', 'update'] as const) {
    const write = generated[op];
    if (!write) continue;
    writes.push(op);
    generated[op] = {
      ...write,
      transactional: true,
      decorators: write.requireVersion
        ? [validated, requireIfMatch(), keepWriteGuard]
        : [validated, keepWriteGuard],
    };
  }
  // The version check and the delete commit or roll back together.
  if (generated.delete?.requireVersion) {
    writes.push('delete');
    generated.delete = {
      requireVersion: true,
      transactional: true,
      decorators: [requireIfMatch(), keepWriteGuard],
    };
  } else if (generated.delete) {
    generated.delete = { decorators: [keepWriteGuard] };
  }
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
      decorators: [
        ...(options.decorators ?? []),
        keepTransactionOptions(name, writes),
      ],
      repository,
      dto: { response },
      operations: generated,
    },
  };
}
