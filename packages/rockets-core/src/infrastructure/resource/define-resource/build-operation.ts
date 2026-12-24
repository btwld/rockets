import type { PlainLiteralObject, Provider } from '@nestjs/common';
import { applyDecorators, HttpStatus, UseInterceptors } from '@nestjs/common';
import { Operation, UseHooks } from '@concepta/nestjs-core';
import {
  CrudResponsePaginated,
  CrudResponseResource,
  CrudListQuery,
  CrudReadQuery,
  CrudCreateCommand,
  CrudUpdateCommand,
  CrudReplaceCommand,
  CrudDeleteCommand,
  CrudSoftDeleteCommand,
  CrudRestoreCommand,
  CrudJoin,
  CrudLimit,
  CrudMaxLimit,
  CrudRequireVersion,
  type CrudOperationOptions,
  type CrudRequestConfig,
  type CrudResponseConfig,
} from '@concepta/nestjs-crud';
import type { JoinClause } from '@concepta/nestjs-repository';
import type { RocketsResourceConfig } from '../../../domain/interfaces/rockets-resource.interface';
import type {
  ResourceDtoConfig,
  ResourceHandlerOverrides,
  ResourceOperationName,
} from '../../../domain/interfaces/rockets-resource-definition.interface';
import type { RocketsEntityHookForResource } from '../../hooks/entity-hook';
import type { InternalOperationOverride } from './internal-operation.types';
import { DEFAULT_LIST_MAX_LIMIT } from './list-limit.constants';
import { RejectIncludeDeletedInterceptor } from '../../interceptors/reject-include-deleted.interceptor';

type CrudDecorator = ReturnType<typeof applyDecorators>;

/**
 * Operations whose upstream lookup honours `?includeDeleted`. List and read
 * return soft-deleted rows through it; update, replace, delete and
 * soft-delete find the row they act on through the same lookup, so the
 * parameter would let them edit a soft-deleted row or delete it for good.
 * Restore is absent: it always looks up with deleted rows included.
 */
const INCLUDE_DELETED_LOOKUP_OPERATIONS: ReadonlySet<ResourceOperationName> =
  new Set([
    Operation.List,
    Operation.Read,
    Operation.Update,
    Operation.Replace,
    Operation.Delete,
    Operation.SoftDelete,
  ]);

interface BuildOperationArgs {
  readonly dto: ResourceDtoConfig;
  readonly joins: readonly JoinClause[] | undefined;
  readonly handlers: ResourceHandlerOverrides;
  readonly override: InternalOperationOverride | undefined;
}

export function buildOperation(
  op: ResourceOperationName,
  args: BuildOperationArgs,
): CrudOperationOptions<PlainLiteralObject> {
  const { dto, joins, handlers, override = {} } = args;
  const extraDecorators = buildOperationDecorators({ op, joins, override });

  switch (op) {
    case Operation.List:
      return {
        operation: op,
        ...optionalEnvelope(op, override, extraDecorators),
        query: override.query ?? CrudListQuery,
        ...(handlers.list ? { queryHandler: handlers.list } : {}),
      } satisfies CrudOperationOptions<PlainLiteralObject>;

    case Operation.Read:
      return {
        operation: op,
        ...optionalEnvelope(op, override, extraDecorators),
        query: override.query ?? CrudReadQuery,
        ...(handlers.read ? { queryHandler: handlers.read } : {}),
      } satisfies CrudOperationOptions<PlainLiteralObject>;

    case Operation.Create:
      return {
        operation: op,
        ...optionalEnvelope(op, override, extraDecorators),
        ...(override.request === undefined && dto.create
          ? { request: { body: dto.create } }
          : {}),
        command: override.command ?? CrudCreateCommand,
        ...(handlers.create ? { commandHandler: handlers.create } : {}),
      } satisfies CrudOperationOptions<PlainLiteralObject>;

    case Operation.Update:
      return {
        operation: op,
        ...optionalEnvelope(op, override, extraDecorators),
        ...(override.request === undefined && dto.update
          ? { request: { body: dto.update } }
          : {}),
        command: override.command ?? CrudUpdateCommand,
        ...(handlers.update ? { commandHandler: handlers.update } : {}),
      } satisfies CrudOperationOptions<PlainLiteralObject>;

    case Operation.Replace:
      return {
        operation: op,
        ...optionalEnvelope(op, override, extraDecorators),
        ...(override.request === undefined && dto.replace
          ? { request: { body: dto.replace } }
          : {}),
        command: override.command ?? CrudReplaceCommand,
        ...(handlers.replace ? { commandHandler: handlers.replace } : {}),
      } satisfies CrudOperationOptions<PlainLiteralObject>;

    case Operation.Delete:
      return {
        operation: op,
        ...optionalEnvelope(op, override, extraDecorators),
        command: override.command ?? CrudDeleteCommand,
        ...(handlers.delete ? { commandHandler: handlers.delete } : {}),
      } satisfies CrudOperationOptions<PlainLiteralObject>;

    case Operation.SoftDelete:
      return {
        operation: op,
        ...optionalEnvelope(op, override, extraDecorators),
        command: override.command ?? CrudSoftDeleteCommand,
        ...(handlers.softDelete ? { commandHandler: handlers.softDelete } : {}),
      } satisfies CrudOperationOptions<PlainLiteralObject>;

    case Operation.Restore:
      return {
        operation: op,
        ...optionalEnvelope(op, override, extraDecorators),
        command: override.command ?? CrudRestoreCommand,
        ...(handlers.restore ? { commandHandler: handlers.restore } : {}),
      } satisfies CrudOperationOptions<PlainLiteralObject>;
  }
}

/**
 * Hand-built RocketsResourceConfig entries bypass buildOperation. Supply
 * the same defaults at registration without changing the caller's config
 * or overwriting explicit OpenAPI responses.
 */
export function withCrudSuccessStatuses(
  resource: RocketsResourceConfig,
): RocketsResourceConfig {
  const { crud } = resource;
  if (!('operations' in crud)) return resource;

  const operations = crud.operations.map((op) => {
    const { api } = op;
    if (api?.response?.status !== undefined) return op;
    const status = crudSuccessStatus(op.operation, op.response);
    if (status === undefined) return op;
    return { ...op, api: { ...api, response: { ...api?.response, status } } };
  });
  return { ...resource, crud: { ...crud, operations } };
}

/**
 * `@concepta/nestjs-crud` (8.0.0-alpha.12) defaults ApiResponse to 200.
 * Create and batch create use Nest's Post() default of 201. Delete,
 * soft delete and restore set HttpCode from the operation's response
 * flags, returning 204 unless the route returns a row.
 */
function crudSuccessStatus(
  op: Operation,
  response: CrudResponseConfig | undefined,
): HttpStatus | undefined {
  switch (op) {
    case Operation.Create:
    case Operation.CreateBatch:
      return HttpStatus.CREATED;
    case Operation.Delete:
    case Operation.SoftDelete:
      return response?.returnDeleted === true
        ? HttpStatus.OK
        : HttpStatus.NO_CONTENT;
    case Operation.Restore:
      return response?.returnRestored === true
        ? HttpStatus.OK
        : HttpStatus.NO_CONTENT;
    default:
      return undefined;
  }
}

function optionalEnvelope(
  op: ResourceOperationName,
  override: InternalOperationOverride,
  extraDecorators: CrudDecorator[],
): {
  path?: string | string[];
  methodName?: string;
  transactional?: boolean;
  request?: CrudRequestConfig<PlainLiteralObject>;
  response?: CrudResponseConfig;
  api?: { response: { status: HttpStatus } };
  extraDecorators?: CrudDecorator[];
} {
  const status = crudSuccessStatus(op, override.response);
  return {
    ...(override.path !== undefined && { path: override.path }),
    ...(override.methodName !== undefined && {
      methodName: override.methodName,
    }),
    ...(override.transactional !== undefined && {
      transactional: override.transactional,
    }),
    ...(override.request !== undefined && { request: override.request }),
    ...(override.response !== undefined && { response: override.response }),
    ...(status !== undefined && { api: { response: { status } } }),
    ...(extraDecorators.length && { extraDecorators }),
  };
}

function buildOperationDecorators(args: {
  op: ResourceOperationName;
  joins: readonly JoinClause[] | undefined;
  override: InternalOperationOverride;
}): CrudDecorator[] {
  const decorators: CrudDecorator[] = [];

  // Upstream reads `response.resource` / `response.paginated` from the
  // CONTROLLER only — `CrudList`/`CrudRead`/… consume nothing but
  // `response.serialization` from their per-operation options. Both
  // metadata keys are declared `MethodAndClass`, and the serialize
  // interceptor and the OpenAPI builder both resolve method-first, so
  // stamping them on the route is what actually makes a per-operation
  // `output` take effect. Without this the override is accepted,
  // documented nowhere, and silently serialized with the resource-level
  // DTO.
  const resource = args.override.response?.resource;
  if (resource !== undefined) {
    decorators.push(applyDecorators(CrudResponseResource(resource)));
  }
  const paginated = args.override.response?.paginated;
  if (paginated !== undefined) {
    decorators.push(applyDecorators(CrudResponsePaginated(paginated)));
  }

  if (
    args.joins?.length &&
    (args.op === Operation.List || args.op === Operation.Read)
  ) {
    decorators.push(applyDecorators(CrudJoin([...args.joins])));
  }

  if (args.override.hooks?.length) {
    decorators.push(applyDecorators(UseHooks(...args.override.hooks)));
  }

  if (args.override.requireVersion !== undefined) {
    decorators.push(
      applyDecorators(CrudRequireVersion(args.override.requireVersion)),
    );
  }

  if (
    INCLUDE_DELETED_LOOKUP_OPERATIONS.has(args.op) &&
    args.override.includeDeleted !== true
  ) {
    decorators.push(
      applyDecorators(UseInterceptors(RejectIncludeDeletedInterceptor)),
    );
  }

  if (args.op === Operation.List) {
    if (args.override.limit !== undefined) {
      decorators.push(applyDecorators(CrudLimit(args.override.limit)));
    }
    decorators.push(
      applyDecorators(
        CrudMaxLimit(args.override.maxLimit ?? DEFAULT_LIST_MAX_LIMIT),
      ),
    );
  }

  if (args.override.extraDecorators?.length) {
    for (const d of args.override.extraDecorators) {
      decorators.push(applyDecorators(d));
    }
  }

  return decorators;
}

export function mergeProviders<E extends PlainLiteralObject>(args: {
  handlers: ResourceHandlerOverrides;
  hooks: readonly RocketsEntityHookForResource<E>[] | undefined;
  extra: readonly Provider[];
  autoRegisterHandlers: boolean;
}): Provider[] {
  const seen = new Set<Provider>();
  const out: Provider[] = [];
  const add = (p: Provider | undefined): void => {
    if (!p) return;
    if (seen.has(p)) return;
    seen.add(p);
    out.push(p);
  };

  if (args.autoRegisterHandlers) {
    const { handlers } = args;
    add(handlers.list);
    add(handlers.read);
    add(handlers.create);
    add(handlers.update);
    add(handlers.replace);
    add(handlers.delete);
    add(handlers.softDelete);
    add(handlers.restore);

    for (const hook of args.hooks ?? []) add(hook);
  }
  for (const p of args.extra) add(p);

  return out;
}
