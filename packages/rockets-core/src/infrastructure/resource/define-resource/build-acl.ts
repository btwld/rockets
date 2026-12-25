import type { Type } from '@nestjs/common';
import { ActionEnum, Operation } from '@concepta/nestjs-core';
import {
  AccessControlGrant,
  type CanAccess,
} from '@concepta/nestjs-access-control';
import { AccessControlExempt } from '../../access-control/access-control-exempt.decorator';
import type {
  OperationAclConfig,
  ResourceAclAction,
  ResourceAclConfig,
  ResourceAclPlan,
} from '../../../domain/interfaces/resource-acl.interface';
import type { ResourceOperationName } from '../../../domain/interfaces/rockets-resource-definition.interface';
import type { InternalOperationOverride } from './internal-operation.types';

/**
 * Action each CRUD operation implies, matching upstream's CRUD grant
 * decorators (`AccessControlReadMany` and `AccessControlReadOne` both
 * grant `read`; soft delete and restore have their own actions, so a
 * role can archive without being able to destroy).
 */
const OPERATION_ACTIONS: Readonly<
  Record<ResourceOperationName, ResourceAclAction>
> = {
  [Operation.List]: ActionEnum.READ,
  [Operation.Read]: ActionEnum.READ,
  [Operation.Create]: ActionEnum.CREATE,
  [Operation.Update]: ActionEnum.UPDATE,
  [Operation.Replace]: ActionEnum.UPDATE,
  [Operation.Delete]: ActionEnum.DELETE,
  [Operation.SoftDelete]: ActionEnum.SOFT_DELETE,
  [Operation.Restore]: ActionEnum.RESTORE,
};

export interface OperationAclBinding {
  /**
   * Method decorator for the route: the grant, `@AccessControlExempt`
   * for `acl: false`, or `undefined` when the resource declares no `acl`.
   */
  readonly grant: MethodDecorator | undefined;
  /**
   * The `CanAccess` service for this route: the operation's own when it
   * declared one, otherwise the resource-level default.
   *
   * Stamped per route rather than once on the class: upstream reads
   * query metadata with `getAllAndOverride([handler, class])`, so a
   * class-level default would be replaced wholesale by any route-level
   * entry. One entry per route keeps what each route runs explicit.
   */
  readonly query: Type<CanAccess> | undefined;
}

/**
 * Resolves one operation's grant against the resource-level config.
 *
 * Throws rather than guessing whenever the two disagree: a grant that
 * silently disappears is an authenticated-but-unguarded route, which is
 * the failure this whole surface exists to remove.
 */
export function resolveOperationAcl(args: {
  readonly label: string;
  readonly operation: ResourceOperationName;
  readonly resourceAcl: ResourceAclConfig | undefined;
  readonly operationAcl: OperationAclConfig | undefined;
  readonly resourceKey: string;
  /** Whether the route bypasses authentication. */
  readonly isPublic: boolean;
}): OperationAclBinding {
  const { label, operation, resourceAcl, operationAcl, resourceKey, isPublic } =
    args;

  // A public route carries no authenticated user, so role resolution
  // yields nothing and every grant check fails: the route 403s for
  // everyone. Silently unreachable is worse than a boot failure.
  if (isPublic && resourceAcl !== undefined && operationAcl !== false) {
    throw new Error(
      `defineResource(${resourceKey}): operation "${label}" is public but ` +
        'carries an `acl` grant. A public route has no user to resolve ' +
        'roles from, so the grant can never pass — drop `acl` for this ' +
        'resource, or opt the operation out with `acl: false`.',
    );
  }

  if (operationAcl === false) {
    // No grant AND no query: an ungranted route is unguarded by
    // declaration, and running the resource's `CanAccess` on it anyway
    // would suggest otherwise.
    return {
      grant: AccessControlExempt(
        `${resourceKey}: operation "${label}" declares \`acl: false\``,
      ),
      query: undefined,
    };
  }

  if (operationAcl !== undefined && resourceAcl === undefined) {
    throw new Error(
      `defineResource(${resourceKey}): \`operations.${label}.acl\` needs a ` +
        `resource-level \`acl: { resource }\` — an action has nothing to ` +
        `grant against on its own.`,
    );
  }

  if (resourceAcl === undefined) {
    return { grant: undefined, query: undefined };
  }

  const action =
    operationAcl === undefined
      ? OPERATION_ACTIONS[operation]
      : typeof operationAcl === 'string'
      ? operationAcl
      : operationAcl.action;

  const query =
    typeof operationAcl === 'object' && operationAcl !== null
      ? operationAcl.query ?? resourceAcl.query
      : resourceAcl.query;

  return {
    grant: AccessControlGrant({
      resource: resourceAcl.resource,
      action,
    }),
    query,
  };
}

/**
 * Everything the planner needs from one bundle: the `CanAccess` classes
 * to register, and whether it declared `acl`.
 */
export function buildAclPlan(args: {
  readonly resourceKey: string;
  readonly resourceAcl: ResourceAclConfig | undefined;
  readonly operationQueries: readonly Type<CanAccess>[];
}): ResourceAclPlan {
  const { resourceKey, resourceAcl, operationQueries } = args;

  // Only what a route actually carries. The resource-level `query` is
  // stamped per route by `resolveOperationAcl`, so it is already in
  // `operationQueries` — unless every operation opted out with
  // `acl: false`, in which case registering it would be dead wiring.
  const queryServices = dedupe(operationQueries);

  return {
    queryServices,
    declared: resourceAcl !== undefined,
    label: resourceKey,
  };
}

function dedupe(services: readonly Type<CanAccess>[]): Type<CanAccess>[] {
  return [...new Set(services)];
}

/**
 * Appends the materialised access-control decorators to an operation
 * override without clobbering the ones the consumer declared.
 */
export function withAclDecorators(
  override: InternalOperationOverride | undefined,
  aclDecorators: readonly MethodDecorator[] | undefined,
): InternalOperationOverride | undefined {
  if (!aclDecorators?.length) return override;
  return {
    ...(override ?? {}),
    extraDecorators: [...(override?.extraDecorators ?? []), ...aclDecorators],
  };
}
