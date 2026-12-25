import type { Type } from '@nestjs/common';
import type { CanAccess } from '@concepta/nestjs-access-control';
import type { ResourceAclPlan } from '../../../domain/interfaces/resource-acl.interface';

export interface AccessControlPlanInput {
  /** ACL summaries from every CRUD and operation bundle. */
  readonly plans: ReadonlyArray<ResourceAclPlan>;
  /** Whether the app configured root `accessControl`. */
  readonly configured: boolean;
}

/**
 * Boot-time access-control validation, plus the `CanAccess` services to
 * hand `AccessControlModule.forRoot`.
 *
 * A route with no grant is caught later, by the route audit's
 * `requireAcl` (on whenever `accessControl` is configured), which sees
 * every controller, not only the ones this planner generates.
 */
export function planAccessControl(
  input: AccessControlPlanInput,
): ReadonlyArray<Type<CanAccess>> {
  const { plans, configured } = input;

  const declaring = plans.filter((plan) => plan.declared);
  if (declaring.length > 0 && !configured) {
    throw new Error(
      `buildAppRegistrationPlan: ${declaring
        .map((plan) => plan.label)
        .join(', ')} declared \`acl\` but the app configured no root ` +
        '`accessControl`. Add it to `RocketsCoreModule.forRoot({ accessControl })` ' +
        'or drop the resource-level `acl`.',
    );
  }

  return [...new Set(plans.flatMap((plan) => [...plan.queryServices]))];
}
