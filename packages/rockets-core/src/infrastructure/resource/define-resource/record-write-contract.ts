import {
  applyDecorators,
  ConflictException,
  Injectable,
  Optional,
  RequestMethod,
  UseInterceptors,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
  type PlainLiteralObject,
} from '@nestjs/common';
import {
  INTERCEPTORS_METADATA,
  METHOD_METADATA,
} from '@nestjs/common/constants';
import { ApiResponse, DECORATORS } from '@nestjs/swagger';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import { finalize, mergeMap } from 'rxjs';
import type { z } from 'zod';
import { standardSchemaBadRequest } from '../../../common/utils/standard-schema.util';
import type { RocketsResourceDefinition } from '../../../domain/interfaces/rockets-resource-definition.interface';

type Result = StandardSchemaV1.Result<unknown>;

/**
 * Whether a record's generated writes need a transaction to roll back.
 * Create and update validate the saved row before commit. A delete that
 * requires a version checks it in the same transaction as the delete.
 * An ordinary delete needs none.
 */
export function writesInTransaction(
  operations: RocketsResourceDefinition<PlainLiteralObject>['operations'],
): boolean {
  if (!operations) return false;
  return (
    'create' in operations ||
    'update' in operations ||
    ('delete' in operations && operations.delete?.requireVersion === true)
  );
}

function isIfMatch(parameter: unknown): parameter is object {
  return (
    typeof parameter === 'object' &&
    parameter !== null &&
    'in' in parameter &&
    parameter.in === 'header' &&
    'name' in parameter &&
    parameter.name === 'If-Match'
  );
}

/**
 * Documents `If-Match` as required on a route that requires a version.
 * Upstream's update and delete decorators always add the header as
 * optional, and `@nestjs/swagger` keeps the first entry for a header name,
 * so a second `ApiHeader` would be ignored. Upstream applies an operation's
 * own decorators before its extra decorators, so this one finds that entry
 * and marks it required. It fails when it finds no entry or several, so a
 * change in upstream's decorators cannot leave the document wrong.
 */
export function requireIfMatch(): MethodDecorator {
  const required: MethodDecorator = (_target, _key, descriptor) => {
    const method: unknown = descriptor.value;
    const parameters: unknown[] =
      typeof method === 'function'
        ? Reflect.getMetadata(DECORATORS.API_PARAMETERS, method) ?? []
        : [];
    if (
      typeof method !== 'function' ||
      parameters.filter(isIfMatch).length !== 1
    ) {
      throw new Error(
        'A required version needs the one If-Match header that the generated update or delete documents.',
      );
    }
    Reflect.defineMetadata(
      DECORATORS.API_PARAMETERS,
      parameters.map((parameter) =>
        isIfMatch(parameter)
          ? {
              ...parameter,
              required: true,
              description:
                'The version the client last read, as a quoted integer (e.g. `"3"`). Without it the request fails with 428. A version that is no longer current fails with 409.',
            }
          : parameter,
      ),
      method,
    );
  };
  return applyDecorators(
    required,
    ApiResponse({
      status: 409,
      description:
        'The If-Match version is no longer current, or another write holds a shared connection such as SQLite. Read the row again and retry.',
    }),
  );
}

function isRow(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

/**
 * Validates the row a generated create or update returns with the record's
 * output, inside the operation's transaction. That row is the complete
 * candidate: the stored row merged with the edit, plus repository-produced
 * ids and defaults. A row that breaks the output fails with 400 and the
 * transaction rolls the write back.
 *
 * The serializer validates the same row object again after the commit. The
 * result computed here is handed to that call once, so output transforms
 * and refinements run once per response. Every other call, including reads
 * and any row this interceptor never saw, parses normally.
 *
 * `response` must be the resource's own named output schema. Upstream
 * `withOpenApi` extends the same `~standard` object with the OpenAPI bridge.
 */
export function validateRecordWrites(response: z.ZodType): MethodDecorator {
  const settled = new WeakMap<object, Result>();
  // One asynchronous parse. Zod's own `~standard.validate` tries a
  // synchronous parse first and repeats it when an async check is found,
  // which would run every synchronous transform twice.
  const parse = async (value: unknown): Promise<Result> => {
    const result = await response.safeParseAsync(value);
    return result.success
      ? { value: result.data }
      : { issues: result.error.issues };
  };
  Object.assign(response['~standard'], {
    validate(value: unknown): Result | Promise<Result> {
      if (isRow(value)) {
        const result = settled.get(value);
        if (result !== undefined) {
          settled.delete(value);
          return result;
        }
      }
      return parse(value);
    },
  });
  const interceptor: NestInterceptor = {
    intercept(_context, next) {
      return next.handle().pipe(
        mergeMap(async (row: unknown) => {
          if (!isRow(row)) return row;
          const result = await parse(row);
          if (result.issues) throw standardSchemaBadRequest(result.issues);
          settled.set(row, result);
          return row;
        }),
      );
    },
  };
  return UseInterceptors(interceptor);
}

/** One per store and app: whether a record write holds its connection. */
export class SharedConnectionWrites {
  busy = false;
}

/**
 * For a store whose requests share one connection and its open
 * transaction, such as SQLite. A rollback there discards every write made
 * while the transaction was open, including another request's. While one
 * record write runs, a second fails with 409 before its handler runs.
 * A class interceptor surrounds the route's transaction, so the flag
 * clears only after commit or rollback. Custom actions can write through
 * an injected repository, so treat every non-GET action as a writer.
 */
@Injectable()
class RecordWriteInterceptor implements NestInterceptor {
  constructor(@Optional() private readonly writes?: SharedConnectionWrites) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    const { writes } = this;
    if (
      !writes ||
      Reflect.getMetadata(METHOD_METADATA, context.getHandler()) ===
        RequestMethod.GET
    ) {
      return next.handle();
    }
    if (writes.busy) {
      throw new ConflictException(
        'Another write is in progress on this connection. Retry the request.',
      );
    }
    writes.busy = true;
    return next.handle().pipe(
      finalize(() => {
        writes.busy = false;
      }),
    );
  }
}

/**
 * Whether the write guard surrounds this controller's routes. A guarded
 * action must not settle its route before its handler does: the flag
 * clears when the route settles, while the handler may still hold an open
 * transaction on the shared connection.
 */
export function guardsOverlappingWrites(controller: object): boolean {
  const interceptors: unknown[] =
    Reflect.getMetadata(INTERCEPTORS_METADATA, controller) ?? [];
  return interceptors.some(
    (interceptor) =>
      interceptor === RecordWriteInterceptor ||
      interceptor instanceof RecordWriteInterceptor,
  );
}

// CRUD controllers are built with the store already selected. Action
// controllers are defined earlier, so Nest supplies the same flag from
// their module only when the selected store shares a connection.
export function rejectOverlappingWrites(
  writes?: SharedConnectionWrites,
): ClassDecorator {
  return UseInterceptors(
    writes ? new RecordWriteInterceptor(writes) : RecordWriteInterceptor,
  );
}
