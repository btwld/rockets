import type { AuthAdapterInterface } from '../../domain/interfaces/auth-adapter.interface';

/** DI token for the app's {@link CookieCsrfWiring}. Internal to core. */
export const COOKIE_CSRF_WIRING_TOKEN = Symbol('ROCKETS_COOKIE_CSRF_WIRING');

/**
 * Whether an adapter CLASS declares
 * `static readonly usesCookieCredential = true`. Both the boot audit
 * and `AuthServerGuard` pass the RESOLVED adapter's class, so they read
 * the declaration from the same place.
 */
export function declaresCookieCredential(adapterClass: object): boolean {
  return (
    'usesCookieCredential' in adapterClass &&
    adapterClass.usesCookieCredential === true
  );
}

/**
 * The cookie-declaring adapters of the audited chain, recorded by the
 * route audit once it verified that the built-in `CsrfGuard` runs
 * globally after `AuthServerGuard`.
 *
 * The audit resolves the chain exactly as Nest supplies it (`useClass`
 * subclass, factory, request scope), so the declaration is read from the
 * resolved instances at boot, the same place `AuthServerGuard` reads it
 * per request. Entries are those instances' classes rather than the
 * instances themselves: a request-scoped adapter is a new instance on
 * every request.
 *
 * `AuthServerGuard` rejects a state-changing cookie success unless this
 * says so for the adapter that produced it. An app that registers the
 * guard and the adapter chain by hand has no audit, so it has no
 * verified wiring and its cookie-authenticated writes fail closed.
 */
export class CookieCsrfWiring {
  private verifiedClasses: ReadonlySet<object> | undefined;

  /** Called by the route audit once the guard ordering check passed. */
  markVerified(chain: ReadonlyArray<AuthAdapterInterface>): void {
    this.verifiedClasses = new Set(
      chain
        .map((adapter) => adapter.constructor)
        .filter(declaresCookieCredential),
    );
  }

  isVerifiedFor(adapter: AuthAdapterInterface): boolean {
    return this.verifiedClasses?.has(adapter.constructor) === true;
  }
}
