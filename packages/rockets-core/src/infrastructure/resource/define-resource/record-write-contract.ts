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
import { METHOD_METADATA } from '@nestjs/common/constants';
import { AppContextHost, getAppContext } from '@concepta/nestjs-core';
import {
  getTransactionalOptions,
  Transactional,
  TransactionScope,
  TransactionTimeoutException,
  TrxCtx,
} from '@concepta/nestjs-repository';
import { ApiResponse, DECORATORS } from '@nestjs/swagger';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import { defer, lastValueFrom, type Observable } from 'rxjs';
import type { z } from 'zod';
import { standardSchemaBadRequest } from '../../../common/utils/standard-schema.util';
import type {
  ResourceOperationsObject,
  RocketsResourceDefinition,
} from '../../../domain/interfaces/rockets-resource-definition.interface';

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
 * Checks the row a generated create or update returns against the record's
 * output, inside the operation's transaction. That row is the complete
 * candidate: the stored row merged with the edit, plus repository-produced
 * ids and defaults. A row that breaks the output fails with 400 and the
 * transaction rolls the write back.
 *
 * The serializer validates the same row object again after the commit. The
 * result computed here is handed to that call once, so output transforms
 * and refinements run once per response. Every other call, including reads
 * and any row this check never saw, parses normally.
 *
 * `response` must be the resource's own named output schema. Upstream
 * `withOpenApi` extends the same `~standard` object with the OpenAPI bridge.
 */
function recordOutputCheck(response: z.ZodType) {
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
  return async (row: unknown): Promise<unknown> => {
    if (!isRow(row)) return row;
    const result = await parse(row);
    if (result.issues) throw standardSchemaBadRequest(result.issues);
    settled.set(row, result);
    return row;
  };
}

/** One per store and app: the record write that holds its connection. */
export class SharedConnectionWrites {
  request?: object;
  /** Work and transactions of `request` that have not settled. */
  pending = 0;
}

// Finds a request's guard from inside its route. The weakly held entry stays
// after the last hold: an interceptor can end that hold early, and the write
// that resumes later must take the guard again instead of running without it.
const guards = new WeakMap<object, SharedConnectionWrites>();

/**
 * Whether this request holds the write guard. Its handler may own a
 * transaction on the shared connection, so its route must not settle first.
 */
export function holdsWriteGuard(request: object): boolean {
  return guards.get(request)?.request === request;
}

function isRead(context: ExecutionContext): boolean {
  return (
    Reflect.getMetadata(METHOD_METADATA, context.getHandler()) ===
    RequestMethod.GET
  );
}

function surroundingTransaction(request: object) {
  const context = getAppContext(request);
  return context.supports(TrxCtx) ? context.with(TrxCtx).trx : undefined;
}

/**
 * Runs the rest of the route as a promise: an interceptor that stops
 * waiting, such as a timeout, unsubscribes but cannot cancel it. The guard
 * clears once that work and the transaction around it have both settled.
 */
async function holdWriteGuard(
  writes: SharedConnectionWrites,
  request: object,
  route: Observable<unknown>,
): Promise<unknown> {
  if (writes.pending && writes.request !== request) {
    throw new ConflictException(
      'Another write is in progress on this connection. Retry the request.',
    );
  }
  const release = () => {
    writes.pending -= 1;
    if (!writes.pending) writes.request = undefined;
  };
  const transaction = surroundingTransaction(request);
  transaction?.onCommit(release);
  transaction?.onRollback(release);
  guards.set(request, writes);
  writes.request = request;
  writes.pending += transaction ? 2 : 1;
  try {
    return await lastValueFrom(route);
  } finally {
    release();
  }
}

/**
 * A transaction that `TransactionScope` times out rolls back and leaves the
 * request's context while the handler may still run. The handler's next
 * write would then commit on its own. Put the closed transaction back until
 * the handler settles, so that the repository rejects the write.
 */
async function keepClosedTransaction(
  request: object,
  route: Observable<unknown>,
): Promise<unknown> {
  const transaction = surroundingTransaction(request);
  if (!transaction) return lastValueFrom(route);
  const context = getAppContext(request);
  let running = true;
  transaction.onRollback(() => {
    if (running) context.defineOverlay(TrxCtx, { trx: transaction });
  });
  try {
    return await lastValueFrom(route);
  } finally {
    running = false;
    if (transaction.isClosed) context.removeOverlay(TrxCtx);
  }
}

/**
 * For a store whose requests share one connection and its open
 * transaction, such as SQLite. A rollback there discards every write made
 * while the transaction was open, including another request's. While one
 * record write runs, a second fails with 409 before its handler runs.
 * Custom actions can write through an injected repository, so treat every
 * non-GET action as a writer.
 */
@Injectable()
class RecordWriteInterceptor implements NestInterceptor {
  constructor(@Optional() private readonly writes?: SharedConnectionWrites) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    const { writes } = this;
    if (!writes || isRead(context)) return next.handle();
    const request = context.switchToHttp().getRequest<object>();
    // Nest binds the async context when `handle()` is called.
    const route = next.handle();
    return defer(() => holdWriteGuard(writes, request, route));
  }
}

/**
 * Innermost on every record write, directly around its handler. The class
 * interceptor cannot see past an interceptor below it that settles early, so
 * a guarded request also holds from here.
 */
export const settleRecordWrite: MethodDecorator = UseInterceptors({
  intercept(context, next) {
    const request = context.switchToHttp().getRequest<object>();
    const route = next.handle();
    const work = defer(() => keepClosedTransaction(request, route));
    const writes = guards.get(request);
    return writes ? defer(() => holdWriteGuard(writes, request, work)) : work;
  },
} satisfies NestInterceptor);

// The longest delay a Node timer accepts.
const MAX_TIMER = 2 ** 31 - 1;

// The transactions of generated writes, which `timeOutRecordWrite` times out.
const recordTransactions = new WeakSet<object>();

/**
 * A nested `run()` has a timeout of its own, 30 seconds by default, and rolls
 * back the transaction it joined when that expires. The TypeORM repository
 * nests one around every update of an entity with a version column. Inside a
 * generated write that rollback could land under the running save, so there
 * the nested timeout does not apply.
 */
@Injectable()
export class RecordTransactionScope extends TransactionScope {
  override async run<T>(
    ...[ctx, operation, options]: Parameters<
      typeof TransactionScope.prototype.run<T>
    >
  ): Promise<T> {
    const context = AppContextHost.from(ctx);
    const nested =
      context.supports(TrxCtx) &&
      recordTransactions.has(context.with(TrxCtx).trx);
    return super.run(
      context,
      operation,
      nested ? { ...options, timeout: MAX_TIMER } : options,
    );
  }
}

// How a request's client gets an answer before its route settles.
const answers = new WeakMap<object, (error: Error) => void>();

/** Outermost on generated writes, so a timeout answers at once. */
export const answerTimedOutWrites: ClassDecorator = UseInterceptors({
  intercept(context, next) {
    if (isRead(context)) return next.handle();
    const request = context.switchToHttp().getRequest<object>();
    const route = next.handle();
    return defer(
      () =>
        new Promise((resolve, reject) => {
          answers.set(request, reject);
          lastValueFrom(route).then(resolve, reject);
        }),
    );
  },
} satisfies NestInterceptor);

/**
 * Times out a generated write from inside its transaction. The client gets
 * its answer at once, but the transaction rolls back only after the handler
 * settles. A rollback between two statements of a running save would let the
 * second one commit on its own. The output check cannot write, so it does
 * not delay the rollback.
 */
function timeOutRecordWrite(
  timeout: number,
  check: (row: unknown) => Promise<unknown>,
): MethodDecorator {
  return UseInterceptors({
    intercept(context, next) {
      const request = context.switchToHttp().getRequest<object>();
      const route = next.handle();
      return defer(async () => {
        const transaction = surroundingTransaction(request);
        if (transaction) recordTransactions.add(transaction);
        const answer = answers.get(request);
        let timer: NodeJS.Timeout | undefined;
        const expired = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            const error = new TransactionTimeoutException(timeout);
            transaction?.markFailed(error);
            answer?.(error);
            reject(error);
          }, timeout);
        });
        // The handler may still run when this rejects.
        expired.catch(() => undefined);
        try {
          const row = await lastValueFrom(route);
          return await Promise.race([expired, check(row)]);
        } finally {
          clearTimeout(timer);
        }
      });
    },
  } satisfies NestInterceptor);
}

// The default of `TransactionScope`, which Rockets does not configure.
const DEFAULT_TIMEOUT = 30_000;

/**
 * Runs each generated create and update in a transaction that checks the
 * saved row before it commits. A versioned delete must check the version
 * and remove the row in the same transaction. An ordinary delete only
 * joins when the resource declares `Transactional()`. Apply after the
 * resource's decorators so the route inherits their options.
 */
export function transactRecordWrites(
  name: string,
  response: z.ZodType,
  operations: ResourceOperationsObject,
): ClassDecorator {
  const checkOutput = recordOutputCheck(response);
  return (controller) => {
    const options = getTransactionalOptions(controller) || undefined;
    if (options?.readOnly && writesInTransaction(operations)) {
      throw new Error(
        `${name} generated writes cannot commit in a read-only transaction. Set readOnly on the custom operations that need it.`,
      );
    }
    const timeout = options?.timeout ?? DEFAULT_TIMEOUT;
    // `TransactionScope` would roll back while the handler still runs, so only
    // `timeOutRecordWrite` applies the timeout.
    const transactional = Transactional({ ...options, timeout: MAX_TIMER });
    for (const op of ['create', 'update', 'delete'] as const) {
      const write = operations[op];
      if (!write) continue;
      const route = Object.getOwnPropertyDescriptor(controller.prototype, op);
      if (!route) throw new Error(`${name}.${op} has no generated route.`);
      const check = op === 'delete' ? async (row: unknown) => row : checkOutput;
      const steps =
        op === 'delete' && !write.requireVersion && !options
          ? []
          : [transactional, timeOutRecordWrite(timeout, check)];
      applyDecorators(...steps, settleRecordWrite)(
        controller.prototype,
        op,
        route,
      );
    }
  };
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
