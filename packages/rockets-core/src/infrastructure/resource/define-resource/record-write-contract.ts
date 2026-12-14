import { UseInterceptors, type NestInterceptor } from '@nestjs/common';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import { mergeMap } from 'rxjs';
import type { z } from 'zod';
import { standardSchemaBadRequest } from '../../../common/utils/standard-schema.util';

type Result = StandardSchemaV1.Result<unknown>;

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
