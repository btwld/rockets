import {
  AccessControlGrant,
  AccessControlQuery,
  type CanAccess,
} from '@concepta/nestjs-access-control';

/**
 * The metadata keys upstream's ACL decorators write under.
 *
 * Upstream exports neither key, and its decorators are no longer bare
 * `SetMetadata` calls (they also attach `AccessControlGuard`), so they
 * carry no `KEY`. Each key is derived by applying the decorator to a
 * throwaway class and finding the one metadata entry whose value is the
 * argument list the decorator was given. A spec pins the result.
 *
 * Resolved lazily and asserted loudly. Lazily, because this module is
 * reachable from the package's main barrel and a module-load throw would
 * break every consumer, including apps that never declared a policy.
 * Loudly, because the failure direction of a missing key is the one this
 * audit exists to remove: `readGrantField` would return `null` for every
 * route, `aclAction` would always be empty, and `requireAcl` would refuse
 * every route, or a policy declaring only `requireAclQuery` would boot
 * green while checking nothing.
 */
export function aclMetadataKeys(): { grant: string; query: string } {
  if (cached) return cached;

  const grantArg = { resource: '__rockets_probe__', action: 'read' };
  class QueryProbe implements CanAccess {
    async canAccess(): Promise<boolean> {
      return false;
    }
  }
  const queryArg = { service: QueryProbe };

  const grant = keyHolding(AccessControlGrant(grantArg), grantArg);
  const query = keyHolding(AccessControlQuery(queryArg), queryArg);

  if (grant === undefined || query === undefined) {
    throw new Error(
      'RouteAuditService: could not resolve the ACL metadata keys from ' +
        '@concepta/nestjs-access-control — AccessControlGrant / ' +
        'AccessControlQuery no longer record their arguments as class ' +
        'metadata. The upstream decorator contract changed; the audit ' +
        'cannot read grants and refuses to report every route as ' +
        'ungranted-by-default.',
    );
  }

  cached = { grant, query };
  return cached;
}

let cached: { grant: string; query: string } | undefined;

function keyHolding(
  decorator: ClassDecorator,
  argument: object,
): string | undefined {
  class Probe {}
  decorator(Probe);
  for (const key of Reflect.getOwnMetadataKeys(Probe)) {
    if (typeof key !== 'string') continue;
    const value: unknown = Reflect.getOwnMetadata(key, Probe);
    if (Array.isArray(value) && value.length === 1 && value[0] === argument) {
      return key;
    }
  }
  return undefined;
}
