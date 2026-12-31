import type { PlainLiteralObject } from '@nestjs/common';
import type { RepositoryFindOptions } from '@concepta/nestjs-repository';
import { TypeOrmRepository } from '@concepta/nestjs-repository-typeorm';

/**
 * Makes `repository` load the primary key whenever a read joins a relation
 * and picks its columns.
 *
 * Workaround for `@concepta/nestjs-repository` `8.0.0-alpha.16`. A filter by
 * a federated relation first reads candidate rows with only the foreign key
 * selected, plus the other joins and a `take`. TypeORM pages a joined read
 * through a `DISTINCT` over the primary key, so the query fails when that
 * key is not selected. `findOne` pages by one row, so it needs the same.
 * Callers see no difference: upstream returns only the columns they asked
 * for.
 *
 * It wraps the instance because upstream builds the repository itself, for
 * six databases, and a transaction reads through the same methods. Remove it
 * once upstream selects the key.
 */
export function selectPrimaryKeyWithJoins(
  repository: TypeOrmRepository<PlainLiteralObject>,
): void {
  const primaryKey = repository.metadata.columns
    .filter((column) => column.isPrimary)
    .map((column) => column.name);
  const withPrimaryKey = <
    Options extends Pick<
      RepositoryFindOptions<PlainLiteralObject>,
      'select' | 'join'
    >,
  >(
    options: Options,
  ): Options =>
    options.select?.length && options.join?.length
      ? { ...options, select: [...options.select, ...primaryKey] }
      : options;

  // Element access reaches the protected methods and stays type-checked, so
  // a rename upstream fails the build.
  const buildMany = repository['buildNativeFindManyOptions'].bind(repository);
  const buildOne = repository['buildNativeFindOneOptions'].bind(repository);
  repository['buildNativeFindManyOptions'] = (options) =>
    buildMany(withPrimaryKey(options));
  repository['buildNativeFindOneOptions'] = (options) =>
    buildOne(withPrimaryKey(options));
}
