import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  InternalServerErrorException,
  Inject,
  Logger,
  Optional,
} from '@nestjs/common';
import { isAuthPublic } from '@concepta/nestjs-authentication';
import type {
  AuthAdapterInterface,
  AuthCookieCredential,
  AuthRequest,
} from '../../domain/interfaces/auth-adapter.interface';
import type { AuthorizedUser } from '../../domain/interfaces/auth-user.interface';
import { AUTH_ADAPTERS_TOKEN } from '../../rockets-core.constants';
import { setAuthCookieCredential } from '../auth/auth-cookie-credential';
import {
  COOKIE_CSRF_WIRING_TOKEN,
  CookieCsrfWiring,
  declaresCookieCredential,
} from '../auth/cookie-csrf-wiring';
import { isCsrfSafeMethod } from './csrf.guard';

/**
 * Shape of the native HTTP request as seen by the guard.
 * Kept minimal and platform-agnostic — the guard never depends on
 * Express/Fastify types.
 */
interface NativeRequest {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
  query?: Record<string, string | string[] | undefined>;
  user?: AuthorizedUser;
}

@Injectable()
export class AuthServerGuard implements CanActivate {
  private readonly logger = new Logger(AuthServerGuard.name);

  constructor(
    @Inject(AUTH_ADAPTERS_TOKEN)
    private readonly adapters: ReadonlyArray<AuthAdapterInterface>,
    @Optional()
    @Inject(COOKIE_CSRF_WIRING_TOKEN)
    private readonly cookieCsrf?: CookieCsrfWiring,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Upstream owns both the metadata key and the `true | 'classLevel'`
    // sentinel `AuthPublic` writes; reading it through their helper is
    // what keeps this guard from drifting when either one changes.
    if (isAuthPublic(context.getHandler(), context.getClass())) {
      return true;
    }

    const native = context.switchToHttp().getRequest<NativeRequest>();
    const request: AuthRequest = {
      headers: native.headers ?? {},
      query: native.query ?? {},
      raw: native,
    };

    for (const adapter of this.adapters) {
      const adapterName = adapter.constructor.name;
      let result;

      try {
        result = await adapter.authenticate(request);
      } catch (err) {
        this.logger.error(
          `Adapter ${adapterName} threw an unexpected error: ${
            err instanceof Error ? err.message : String(err)
          }`,
          err instanceof Error ? err.stack : undefined,
        );
        throw new UnauthorizedException('Authentication failed');
      }

      if (!result.matched) {
        this.logger.debug(`Adapter ${adapterName} did not match the request`);
        continue;
      }

      if ('error' in result) {
        // Adapter claimed the request but rejected the credential.
        // Stop the chain — trying other adapters would risk a
        // surprising passthrough on a credential the caller clearly
        // intended for this adapter.
        this.logger.debug(
          `Adapter ${adapterName} rejected the credential: ${result.error.message}`,
        );
        throw result.error;
      }

      this.checkCookieCredential(adapter, result.cookie, native);

      this.logger.debug(`Adapter ${adapterName} authenticated the request`);
      native.user = result.user;
      return true;
    }

    throw new UnauthorizedException('Authentication failed');
  }

  /**
   * Fails closed on a state-changing request whose credential source
   * cannot be CSRF-verified, and records the authenticating cookie for
   * `CsrfGuard`. Safe methods are never rejected here: CSRF does not
   * apply to them.
   */
  private checkCookieCredential(
    adapter: AuthAdapterInterface,
    cookie: AuthCookieCredential | null | undefined,
    native: NativeRequest,
  ): void {
    const adapterName = adapter.constructor.name;
    const declared = declaresCookieCredential(adapter.constructor);
    const unsafe = !isCsrfSafeMethod(native.method);

    if (declared && cookie === undefined && unsafe) {
      // A cookie-declaring adapter must say which credential it used;
      // an omitted source would let a cookie-authenticated write skip CSRF.
      this.rejectMisconfigured(
        `Adapter ${adapterName} declares \`usesCookieCredential\` but ` +
          'returned no `cookie` (report the cookie, or `cookie: null` for ' +
          'a non-cookie credential)',
      );
    }
    if (cookie === undefined || cookie === null) return;

    if (unsafe && !declared) {
      this.rejectMisconfigured(
        `Adapter ${adapterName} authenticated with cookie "${cookie.name}" ` +
          'but its class does not declare ' +
          '`static readonly usesCookieCredential = true`',
      );
    }
    if (unsafe && this.cookieCsrf?.isVerifiedFor(adapter) !== true) {
      // Registered by hand (no `RocketsCoreModule` audit), or the audit
      // never ran: nothing proved a CSRF guard runs after this one.
      this.rejectMisconfigured(
        `Adapter ${adapterName} authenticated a write with cookie ` +
          `"${cookie.name}", but no boot audit verified that \`CsrfGuard\` ` +
          'runs globally after `AuthServerGuard` for it',
      );
    }
    if (declared) {
      // `CsrfGuard` binds its check to exactly this cookie.
      setAuthCookieCredential(native, cookie);
    }
  }

  private rejectMisconfigured(reason: string): never {
    this.logger.error(`${reason}; rejecting the request.`);
    throw new InternalServerErrorException();
  }
}
