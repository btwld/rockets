import { Operation } from '@concepta/nestjs-core';
import type { ResourceOperationName } from '../../../domain/interfaces/rockets-resource-definition.interface';

/** The operations upstream reads an `If-Match` precondition on. */
export const PRECONDITION_OPERATIONS: ReadonlySet<ResourceOperationName> =
  new Set([
    Operation.Update,
    Operation.Replace,
    Operation.Delete,
    Operation.SoftDelete,
    Operation.Restore,
  ]);
