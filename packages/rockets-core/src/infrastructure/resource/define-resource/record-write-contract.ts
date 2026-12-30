import {
  applyDecorators,
  ConflictException,
  Injectable,
  Optional,
  type PlainLiteralObject,
  RequestMethod,
  UseInterceptors,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { METHOD_METADATA } from '@nestjs/common/constants';
import { AppContextHost, getAppContext } from '@concepta/nestjs-core';
import {
  getTransactionalOptions,
  isTransactional,
  Transactional,
  TransactionScope,
  TransactionTimeoutException,
  TrxCtx,
  Where,
  type RepositoryInterface,
} from '@concepta/nestjs-repository';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import { defer, lastValueFrom, type Observable } from 'rxjs';
import type { z } from 'zod';
import { standardSchemaBadRequest } from '../../../common/utils/standard-schema.util';
import { InjectDynamicRepository } from '../../../common';

type Result = StandardSchemaV1.Result<unknown>;

function isRow(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

/**
 * Checks a generated create or update against the record's output, inside
 * the operation's transaction. The row checked is the one the write saved,
 * read back the way a read loads it, so a value the store changes on save
 * (a column transformer, a trigger, a default) is checked as a later read
 * will serve it. A row that breaks the output fails with 400 and the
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

/**
 * A GET that opens a transaction holds the shared connection like a write:
 * another request's write would join it, and its commit or rollback would
 * decide that write's fate.
 */
function takesWriteGuard(context: ExecutionContext): boolean {
  return (
    !isRead(context) ||
    isTransactional(context.getHandler(), context.getClass())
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
 * non-GET action as a writer, and every transactional route as one too.
 */
@Injectable()
class RecordWriteInterceptor implements NestInterceptor {
  constructor(@Optional() private readonly writes?: SharedConnectionWrites) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    const { writes } = this;
    if (!writes || !takesWriteGuard(context)) return next.handle();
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
 * The read that finds a saved row again: equality on its `id`, under the
 * request's context so hooks and the transaction apply. Only a string or a
 * number is a key, so the filter never carries an object value.
 */
function savedRowRead(request: object, row: unknown) {
  if (!isRow(row) || !('id' in row)) return undefined;
  const { id } = row;
  if (typeof id !== 'string' && typeof id !== 'number') return undefined;
  return {
    where: Where.eq<PlainLiteralObject>('id', id),
    ctx: getAppContext(request),
  };
}

/**
 * Reads a saved row back inside the write's transaction, through the same
 * repository and hooks a read uses. Falls back to the returned row when it
 * has no string or number id, or the read finds nothing (a read hook hides
 * it): the check then sees what the write returned.
 */
async function reloadSavedRow(
  repository: RepositoryInterface<PlainLiteralObject>,
  request: object,
  row: unknown,
): Promise<unknown> {
  const read = savedRowRead(request, row);
  if (!read) return row;
  const saved = await repository.findOne(read);
  return saved ?? row;
}

/**
 * Times out a generated write from inside its transaction. The client gets
 * its answer at once, but the transaction rolls back only after the handler
 * settles. A rollback between two statements of a running save would let the
 * second one commit on its own. The read-back and the output check cannot
 * write, so they do not delay the rollback.
 */
function timeOutRecordWrite(
  timeout: number,
  check: (row: unknown) => Promise<unknown>,
  key?: string,
): MethodDecorator {
  @Injectable()
  class TimeOutRecordWrite implements NestInterceptor {
    constructor(
      @Optional()
      private readonly repository?: RepositoryInterface<PlainLiteralObject>,
    ) {}

    intercept(context: ExecutionContext, next: CallHandler) {
      const { repository } = this;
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
          const checked = (async () =>
            check(
              repository ? await reloadSavedRow(repository, request, row) : row,
            ))();
          return await Promise.race([expired, checked]);
        } finally {
          clearTimeout(timer);
        }
      });
    }
  }
  if (key) InjectDynamicRepository(key)(TimeOutRecordWrite, undefined, 0);
  return UseInterceptors(TimeOutRecordWrite);
}

// The default of `TransactionScope`, which Rockets does not configure.
const DEFAULT_TIMEOUT = 30_000;

/**
 * Runs each generated create and update in a transaction that checks the
 * saved row before it commits. A delete needs one only when the resource
 * declares `Transactional()`. Route options replace the resource's own, so
 * carry those over. Apply after the resource's decorators.
 */
export function transactRecordWrites(
  name: string,
  key: string,
  response: z.ZodType,
  writes: readonly ('create' | 'update' | 'delete')[],
): ClassDecorator {
  const checkOutput = recordOutputCheck(response);
  return (controller) => {
    const options = getTransactionalOptions(controller) || undefined;
    // A read-only transaction never commits, so even a delete would answer
    // 204 and keep its row.
    if (options?.readOnly && writes.length) {
      throw new Error(
        `${name} generated writes cannot commit in a read-only transaction. Set readOnly on the custom operations that need it.`,
      );
    }
    const timeout = options?.timeout ?? DEFAULT_TIMEOUT;
    // `TransactionScope` would roll back while the handler still runs, so only
    // `timeOutRecordWrite` applies the timeout.
    const transactional = Transactional({ ...options, timeout: MAX_TIMER });
    for (const op of writes) {
      const route = Object.getOwnPropertyDescriptor(controller.prototype, op);
      if (!route) throw new Error(`${name}.${op} has no generated route.`);
      const steps =
        op === 'delete'
          ? options
            ? [transactional, timeOutRecordWrite(timeout, async (row) => row)]
            : []
          : [transactional, timeOutRecordWrite(timeout, checkOutput, key)];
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
