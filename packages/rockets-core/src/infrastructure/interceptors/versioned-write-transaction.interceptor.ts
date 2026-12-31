import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  type PlainLiteralObject,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { requireAppContext } from '@concepta/nestjs-core';
import { CrudCtx } from '@concepta/nestjs-crud';
import {
  getDynamicRepositoryToken,
  getTransactionalOptions,
  TransactionScope,
  type RepositoryInterface,
} from '@concepta/nestjs-repository';
import { defaultIfEmpty, from, lastValueFrom, type Observable } from 'rxjs';

/**
 * Runs a generated write in a transaction when its entity has a version
 * column, so the version check and the write hold one row lock.
 *
 * The column is read from the repository metadata at request time: a
 * hand-written entity class declares it to its ORM (TypeORM's
 * `@VersionColumn()`), which `defineResource` cannot see. Interim, until
 * upstream checks the version in the write statement itself.
 *
 * A route that carries its own `Transactional()` metadata, on or off, is
 * left alone. `transactional` set on the operation is handled before this:
 * such a route does not get the interceptor.
 */
@Injectable()
export class VersionedWriteTransactionInterceptor implements NestInterceptor {
  constructor(private readonly moduleRef: ModuleRef) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (
      getTransactionalOptions(context.getHandler(), context.getClass()) !==
      undefined
    ) {
      return next.handle();
    }
    const appContext = requireAppContext(context);
    const { entity } = appContext.with(CrudCtx);
    if (!this.hasVersionColumn(entity)) {
      return next.handle();
    }
    return from(
      this.moduleRef
        .get(TransactionScope, { strict: false })
        .run(appContext, () =>
          lastValueFrom(next.handle().pipe(defaultIfEmpty(undefined))),
        ),
    );
  }

  private hasVersionColumn(entity: string): boolean {
    const repository = this.moduleRef.get<
      RepositoryInterface<PlainLiteralObject>
    >(getDynamicRepositoryToken(entity), { strict: false });
    return repository.metadata.columns.some((column) => column.isVersion);
  }
}
