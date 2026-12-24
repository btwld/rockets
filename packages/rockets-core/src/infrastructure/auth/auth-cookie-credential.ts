import type { AuthCookieCredential } from '../../domain/interfaces/auth-adapter.interface';

/**
 * The cookie that authenticated each in-flight request, keyed by the
 * native request object: `AuthServerGuard` writes it, `CsrfGuard` reads
 * it. A `WeakMap` rather than a property on the request so nothing else
 * can forge or overwrite the entry, and it is released with the request.
 */
const credentials = new WeakMap<object, AuthCookieCredential>();

/** Records the cookie that authenticated `request`. */
export function setAuthCookieCredential(
  request: object,
  credential: AuthCookieCredential,
): void {
  credentials.set(request, credential);
}

/** The cookie that authenticated `request`, if a cookie did. */
export function getAuthCookieCredential(
  request: object,
): AuthCookieCredential | undefined {
  return credentials.get(request);
}
