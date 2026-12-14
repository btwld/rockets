import {
  applyDecorators,
  ConflictException,
  SetMetadata,
  UseInterceptors,
  type NestInterceptor,
} from '@nestjs/common';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import { finalize, mergeMap } from 'rxjs';
import type { z } from 'zod';
import { standardSchemaBadRequest } from '../../../common/utils/standard-schema.util';

type Result = StandardSchemaV1.Result<unknown>;

/** Marks the generated create and update routes of an explicit record. */
const RECORD_WRITE = Symbol('RocketsRecordWrite');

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
  return applyDecorators(
    SetMetadata(RECORD_WRITE, true),
    UseInterceptors(interceptor),
  );
}

/** One per store and app: whether a record write holds its connection. */
export interface SharedConnectionWrites {
  busy: boolean;
}

/**
 * For a store whose requests share one connection and its open
 * transaction, such as SQLite. A rollback there discards every write made
 * while the transaction was open, including another request's. While one
 * generated record write runs, a second fails with 409 before its
 * transaction opens. The flag clears once the first has committed or
 * rolled back. Class-level interceptors run outside the route's
 * transaction, which is why this is not a route decorator. Reads, custom
 * actions and other writers on the connection are not covered.
 */
export function rejectOverlappingWrites(
  writes: SharedConnectionWrites,
): ClassDecorator {
  const interceptor: NestInterceptor = {
    intercept(context, next) {
      if (Reflect.getMetadata(RECORD_WRITE, context.getHandler()) !== true) {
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
    },
  };
  return UseInterceptors(interceptor);
}
