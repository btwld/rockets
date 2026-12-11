import type { Type } from '@nestjs/common';

import type { AuthAdapterInterface } from '../../domain/interfaces/auth-adapter.interface';

/** DI token for the app's {@link CookieCsrfWiring}. Internal to core. */
export const COOKIE_CSRF_WIRING_TOKEN = Symbol('ROCKETS_COOKIE_CSRF_WIRING');

/**
 * Whether an adapter CLASS declares
 * `static readonly usesCookieCredential = true`. Read from the class,
 * never an instance, so the audit can check it without resolving a
 * (possibly request-scoped) adapter.
 */
export function declaresCookieCredential(adapterClass: object): boolean {
  return (
    'usesCookieCredential' in adapterClass &&
    adapterClass.usesCookieCredential === true
  );
}

/**
 * The cookie-declaring adapter classes in the `auth` configuration, and
 * whether the boot audit verified that the built-in `CsrfGuard` runs
 * globally after `AuthServerGuard` for them.
 *
 * `AuthServerGuard` rejects a state-changing cookie success unless this
 * says so for the adapter that produced it. An app that registers the
 * guard and the adapter chain by hand has no audit, so it has no
 * verified wiring and its cookie-authenticated writes fail closed.
 */
export class CookieCsrfWiring {
  private verified = false;

  constructor(
    readonly cookieAdapters: ReadonlyArray<Type<AuthAdapterInterface>>,
  ) {}

  /** Called by the route audit once the guard ordering check passed. */
  markVerified(): void {
    this.verified = true;
  }

  isVerifiedFor(adapter: AuthAdapterInterface): boolean {
    return (
      this.verified &&
      this.cookieAdapters.some((type) => type === adapter.constructor)
    );
  }
}
