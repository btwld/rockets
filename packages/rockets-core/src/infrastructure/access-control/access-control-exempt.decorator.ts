import { SetMetadata } from '@nestjs/common';

/** Metadata key holding the reason a route needs no access-control grant. */
export const ROCKETS_ACL_EXEMPT_METADATA = 'ROCKETS_ACL_EXEMPT_METADATA';

/**
 * Records that an authenticated route deliberately carries no
 * access-control grant, and why.
 *
 * With `accessControl` configured the route audit's `requireAcl` refuses
 * any authenticated route without a grant, because upstream's guard lets
 * such a route through. This decorator is how a route says the omission
 * is intended (`/me` serves only the caller's own record; an admin
 * controller has its own guard). The audit accepts it and prints the
 * reason. `acl: false` on a generated operation writes it.
 *
 * Applies to a handler or a whole controller; a handler's reason wins.
 */
export function AccessControlExempt(
  reason: string,
): ClassDecorator & MethodDecorator {
  if (reason.trim() === '') {
    throw new Error('AccessControlExempt: give the reason the route is exempt');
  }
  return SetMetadata(ROCKETS_ACL_EXEMPT_METADATA, reason);
}
