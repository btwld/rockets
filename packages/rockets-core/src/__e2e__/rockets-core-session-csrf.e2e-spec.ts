/**
 * Real-app proof for CSRF on cookie-authenticated writes (issue #58).
 *
 * `CsrfGuard` enforces the double-submit check on every state-changing
 * request that a COOKIE authenticated — whatever the route's decorators
 * say — and on every `@AuthSession()` route, verifying the token against
 * the cookie that actually authenticated the request. A bearer request
 * that merely carries an unrelated cookie is not a cookie-authenticated
 * request. A cookie adapter in the chain without a CSRF guard running
 * after the authentication guard fails the boot.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type CanActivate,
  Controller,
  Get,
  Head,
  Injectable,
  INestApplication,
  Options,
  Post,
  type Provider,
  Scope,
  type Type,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { z } from 'zod';
import request from 'supertest';

import type {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
} from '../domain/interfaces/auth-adapter.interface';
import { extractBearerToken } from '../infrastructure/auth/extract-bearer-token';
import { extractCookie } from '../infrastructure/auth/parse-cookies';
import { generateCsrfToken } from '../infrastructure/auth/csrf-token';
import { RocketsCoreModule } from '../rockets-core.module';
import { AuthServerGuard } from '../infrastructure/guards/auth-server.guard';
import {
  CsrfGuard,
  type CsrfGuardOptions,
} from '../infrastructure/guards/csrf.guard';
import { defineAuthAdapter } from '../infrastructure/auth/define-auth-adapter';
import type { AuthBootstrap } from '../domain/interfaces/auth-bootstrap.interface';
import { operationResource } from '../zod/zod-operation-resource';
import { AuthSession } from '../decorators/auth-session.decorator';
import {
  AUTH_ADAPTERS_TOKEN,
  CSRF_GUARD_OPTIONS_TOKEN,
} from '../rockets-core.constants';
import type { RoutePolicy } from '../infrastructure/audit/route-audit.types';

// 32+ chars: CsrfGuard refuses to boot below MIN_CSRF_SECRET_LENGTH.
const CSRF_SECRET = 'e2e-csrf-secret-0123456789abcdef0123456789';
const SESSION_COOKIE_NAME = '__session';
const CUSTOM_COOKIE_NAME = 'sid';
const BEARER = 'Bearer good-token';

/**
 * Trivial session store: cookie value IS the session id, and any
 * non-empty session id maps to one fixed user — the point under test is
 * CSRF enforcement, not session-store design.
 */
@Injectable()
class SessionCookieAuthAdapter implements AuthAdapterInterface {
  static readonly usesCookieCredential = true;

  async authenticate(request: AuthRequest): Promise<AuthAttemptResult> {
    const session = extractCookie(request, SESSION_COOKIE_NAME);
    if (session === null) return { matched: false };
    return {
      matched: true,
      user: { id: 'u1', sub: 'u1' },
      cookie: { name: SESSION_COOKIE_NAME, value: session },
    };
  }
}

/**
 * A custom cookie adapter reading a cookie `CsrfGuard`'s
 * `sessionCookieName` does not name — the guard must bind to the cookie
 * this adapter REPORTS, not to the one its options name.
 */
@Injectable()
class CustomCookieAuthAdapter implements AuthAdapterInterface {
  static readonly usesCookieCredential = true;

  async authenticate(request: AuthRequest): Promise<AuthAttemptResult> {
    const session = extractCookie(request, CUSTOM_COOKIE_NAME);
    if (session === null) return { matched: false };
    return {
      matched: true,
      user: { id: 'u2', sub: 'u2' },
      cookie: { name: CUSTOM_COOKIE_NAME, value: session },
    };
  }
}

/** Bearer adapter: a header a browser never attaches cross-site. */
@Injectable()
class BearerAuthAdapter implements AuthAdapterInterface {
  async authenticate(request: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(request);
    if (token === null) return { matched: false };
    return { matched: true, user: { id: 'b1', sub: 'b1' } };
  }
}

/**
 * Declares the cookie credential but also accepts a bearer header,
 * reporting `cookie: null` for it — the explicit non-cookie source.
 */
@Injectable()
class HybridAuthAdapter implements AuthAdapterInterface {
  static readonly usesCookieCredential = true;

  async authenticate(request: AuthRequest): Promise<AuthAttemptResult> {
    if (extractBearerToken(request) !== null) {
      return { matched: true, user: { id: 'h1', sub: 'h1' }, cookie: null };
    }
    const session = extractCookie(request, SESSION_COOKIE_NAME);
    if (session === null) return { matched: false };
    return {
      matched: true,
      user: { id: 'h1', sub: 'h1' },
      cookie: { name: SESSION_COOKIE_NAME, value: session },
    };
  }
}

/** Declares the cookie credential but OMITS the source on success. */
@Injectable()
class OmittingCookieAuthAdapter implements AuthAdapterInterface {
  static readonly usesCookieCredential = true;

  async authenticate(request: AuthRequest): Promise<AuthAttemptResult> {
    const session = extractCookie(request, SESSION_COOKIE_NAME);
    if (session === null) return { matched: false };
    return { matched: true, user: { id: 'o1', sub: 'o1' } };
  }
}

/** A cookie adapter resolved per request. */
@Injectable({ scope: Scope.REQUEST })
class RequestScopedCookieAuthAdapter extends SessionCookieAuthAdapter {}

/** A second recognised authentication guard that runs no adapter chain. */
@Injectable()
class OtherAuthGuard implements CanActivate {
  canActivate(): boolean {
    return true;
  }
}

/** A custom CSRF guard that only ever looks at the annotation. */
@Injectable()
class DecoratorOnlyCsrfGuard implements CanActivate {
  canActivate(): boolean {
    return true;
  }
}

/** `CsrfGuard`, but transient: never runs for a singleton controller. */
@Injectable({ scope: Scope.TRANSIENT })
class TransientCsrfGuard extends CsrfGuard {}

/** Hand-written routes for every safe method, plus one write. */
@ApiTags('csrf-probe-e2e')
@Controller('probe')
class MethodProbeController {
  @Get()
  @ApiOkResponse({ description: 'probe' })
  get(): { ok: boolean } {
    return { ok: true };
  }

  @Head()
  @ApiOkResponse({ description: 'probe' })
  head(): void {}

  @Options()
  @ApiOkResponse({ description: 'probe' })
  options(): void {}

  @Post()
  @ApiOkResponse({ description: 'probe' })
  post(): { ok: boolean } {
    return { ok: true };
  }
}

/** A valid subclass Nest supplies for the configured class via `useClass`. */
@Injectable()
class SubclassedCookieAuthAdapter extends SessionCookieAuthAdapter {}

/** `AuthServerGuard`, but transient: runs only for request-scoped controllers. */
@Injectable({ scope: Scope.TRANSIENT })
class TransientAuthServerGuard extends AuthServerGuard {}

/** A request-scoped controller — the one transient global guards run for. */
@ApiTags('csrf-request-scoped-e2e')
@Controller({ path: 'scoped', scope: Scope.REQUEST })
class RequestScopedProbeController {
  @Post()
  @ApiOkResponse({ description: 'probe' })
  post(): { ok: boolean } {
    return { ok: true };
  }
}

/** Supplies `provider` for the class token `adapter` in its own host module. */
function bootstrapWith(
  adapter: Type<AuthAdapterInterface>,
  provider: Provider,
): AuthBootstrap {
  return {
    adapter,
    forRoot: () => ({
      module: class AuthAdapterOverrideHostModule {},
      providers: [provider],
      exports: [adapter],
    }),
  };
}

/** Reports a cookie WITHOUT declaring `usesCookieCredential`. */
@Injectable()
class UndeclaredCookieAuthAdapter implements AuthAdapterInterface {
  async authenticate(request: AuthRequest): Promise<AuthAttemptResult> {
    const session = extractCookie(request, SESSION_COOKIE_NAME);
    if (session === null) return { matched: false };
    return {
      matched: true,
      user: { id: 'u3', sub: 'u3' },
      cookie: { name: SESSION_COOKIE_NAME, value: session },
    };
  }
}

/**
 * A FUNCTION, not a shared constant: this file boots several independent
 * apps and each must own its own generated controller class rather than
 * two module graphs decorating one.
 */
const buildOps = () =>
  operationResource({
    path: 'profile',
    operations: (op) => ({
      // Annotated `@AuthSession()` — CSRF always applies to writes.
      update: op.write({
        status: 200,
        decorators: [AuthSession()],
        input: z.object({ name: z.string() }),
        output: z.object({ name: z.string() }),
        handler: (ctx) => ({ name: ctx.input.name }),
      }),
      read: op.read({
        status: 200,
        decorators: [AuthSession()],
        output: z.object({ ok: z.boolean() }),
        handler: () => ({ ok: true }),
      }),
      // Ordinary routes — CSRF applies exactly when a cookie
      // authenticated the request.
      internalUpdate: op.write({
        status: 200,
        input: z.object({ name: z.string() }),
        output: z.object({ name: z.string() }),
        handler: (ctx) => ({ name: ctx.input.name }),
      }),
      internalRead: op.read({
        status: 200,
        output: z.object({ ok: z.boolean() }),
        handler: () => ({ ok: true }),
      }),
    }),
  });

interface BootOptions {
  readonly adapters: ReadonlyArray<Type<AuthAdapterInterface>>;
  /** Replaces `adapters` with hand-built bootstraps. */
  readonly bootstraps?: ReadonlyArray<AuthBootstrap>;
  /** Global guards, in registration (= execution) order. */
  readonly guards?: ReadonlyArray<Type<unknown>>;
  readonly headerName?: string;
  readonly routePolicy?: RoutePolicy;
  readonly controllers?: ReadonlyArray<Type<unknown>>;
}

async function boot(options: BootOptions): Promise<INestApplication> {
  const csrfOptions: CsrfGuardOptions = {
    secret: CSRF_SECRET,
    sessionCookieName: SESSION_COOKIE_NAME,
    headerName: options.headerName,
  };
  const guards = options.guards ?? [AuthServerGuard, CsrfGuard];

  const moduleRef = await Test.createTestingModule({
    imports: [
      RocketsCoreModule.forRoot({
        auth:
          options.bootstraps ??
          options.adapters.map((adapter) => defineAuthAdapter(adapter)),
        resources: [buildOps()],
        routePolicy: options.routePolicy,
        global: true,
      }),
    ],
    controllers: [...(options.controllers ?? [])],
    providers: [
      ...guards.map((guard) => ({ provide: APP_GUARD, useClass: guard })),
      { provide: CSRF_GUARD_OPTIONS_TOKEN, useValue: csrfOptions },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  try {
    await app.init();
  } catch (error) {
    await app.close();
    throw error;
  }
  return app;
}

describe('cookie-authenticated writes + CsrfGuard (e2e, issue #58)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    // Bearer FIRST: a request carrying both credentials is a bearer
    // request, and its cookie is incidental.
    app = await boot({
      adapters: [BearerAuthAdapter, SessionCookieAuthAdapter],
    });
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('rejects a session-route write with no session cookie at all (AuthServerGuard, not CsrfGuard)', async () => {
    await request(app.getHttpServer())
      .post('/profile/update')
      .send({ name: 'x' })
      .expect(401);
  });

  it('rejects a session-route write with a session cookie but no CSRF token', async () => {
    await request(app.getHttpServer())
      .post('/profile/update')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .send({ name: 'x' })
      .expect(403);
  });

  it('rejects a session-route write with the WRONG CSRF token', async () => {
    await request(app.getHttpServer())
      .post('/profile/update')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .set('x-csrf-token', 'wrong-token')
      .send({ name: 'x' })
      .expect(403);
  });

  it('accepts a session-route write with a valid CSRF token', async () => {
    const token = generateCsrfToken('sess-1', CSRF_SECRET);

    const res = await request(app.getHttpServer())
      .post('/profile/update')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .set('x-csrf-token', token)
      .send({ name: 'Jane' })
      .expect(200);

    expect(res.body).toEqual({ name: 'Jane' });
  });

  it('a CSRF token minted for a DIFFERENT session cookie is rejected', async () => {
    const token = generateCsrfToken('sess-OTHER', CSRF_SECRET);

    await request(app.getHttpServer())
      .post('/profile/update')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .set('x-csrf-token', token)
      .send({ name: 'x' })
      .expect(403);
  });

  it('a GET on a session route needs no CSRF token — safe methods are exempt', async () => {
    const res = await request(app.getHttpServer())
      .get('/profile/read')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .expect(200);

    expect(res.body).toEqual({ ok: true });
  });

  // The defect this suite pins: an ordinary write authenticated by the
  // session cookie used to succeed with no token at all, because only
  // `@AuthSession()` turned the check on.
  it('rejects an ORDINARY write the session cookie authenticated when it has no CSRF token', async () => {
    await request(app.getHttpServer())
      .post('/profile/internalUpdate')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .send({ name: 'x' })
      .expect(403);
  });

  it('rejects an ordinary cookie-authenticated write with the WRONG CSRF token', async () => {
    await request(app.getHttpServer())
      .post('/profile/internalUpdate')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .set('x-csrf-token', generateCsrfToken('sess-OTHER', CSRF_SECRET))
      .send({ name: 'x' })
      .expect(403);
  });

  it('accepts an ordinary cookie-authenticated write with a valid CSRF token', async () => {
    const res = await request(app.getHttpServer())
      .post('/profile/internalUpdate')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .set('x-csrf-token', generateCsrfToken('sess-1', CSRF_SECRET))
      .send({ name: 'Jane' })
      .expect(200);

    expect(res.body).toEqual({ name: 'Jane' });
  });

  it('a GET on an ordinary route needs no CSRF token — safe methods are exempt', async () => {
    const res = await request(app.getHttpServer())
      .get('/profile/internalRead')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .expect(200);

    expect(res.body).toEqual({ ok: true });
  });

  it('a bearer write carrying an incidental session cookie needs no CSRF token on an ordinary route', async () => {
    const res = await request(app.getHttpServer())
      .post('/profile/internalUpdate')
      .set('Authorization', BEARER)
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .send({ name: 'Bearer' })
      .expect(200);

    expect(res.body).toEqual({ name: 'Bearer' });
  });

  it('a bearer write with no cookie needs no CSRF token on an ordinary route', async () => {
    await request(app.getHttpServer())
      .post('/profile/internalUpdate')
      .set('Authorization', BEARER)
      .send({ name: 'Bearer' })
      .expect(200);
  });

  // `@AuthSession()` is an explicit requirement: it still demands a token
  // bound to the configured session cookie when a bearer header, not
  // the cookie, authenticated the request.
  it('a bearer write to an @AuthSession() route still requires the CSRF token', async () => {
    await request(app.getHttpServer())
      .post('/profile/update')
      .set('Authorization', BEARER)
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .send({ name: 'x' })
      .expect(403);

    await request(app.getHttpServer())
      .post('/profile/update')
      .set('Authorization', BEARER)
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .set('x-csrf-token', generateCsrfToken('sess-1', CSRF_SECRET))
      .send({ name: 'Jane' })
      .expect(200);
  });

  // A valid token with garbage appended used to VERIFY: Buffer.from(hex)
  // truncates at the first non-hex character instead of throwing, so the
  // decoded bytes matched exactly. Proven end to end because the whole
  // point is that the guard, not just the helper, rejects it.
  it('rejects a valid CSRF token with garbage appended', async () => {
    const token = generateCsrfToken('sess-1', CSRF_SECRET);

    await request(app.getHttpServer())
      .post('/profile/update')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .set('x-csrf-token', `${token}-appended-garbage`)
      .send({ name: 'x' })
      .expect(403);
  });

  // Duplicate `__session` cookies resolve FIRST-wins, like the `cookie`
  // npm package. The token is minted for the FIRST value, so it must be
  // accepted; under the old last-wins parser the guard read `sess-EVIL`,
  // the token failed to match, and this request 403'd — meaning the
  // guard and every other cookie reader disagreed about the session.
  it('reads the FIRST of two duplicate session cookies, like the ecosystem', async () => {
    const token = generateCsrfToken('sess-1', CSRF_SECRET);

    const res = await request(app.getHttpServer())
      .post('/profile/update')
      .set(
        'Cookie',
        `${SESSION_COOKIE_NAME}=sess-1; ${SESSION_COOKIE_NAME}=sess-EVIL`,
      )
      .set('x-csrf-token', token)
      .send({ name: 'Jane' })
      .expect(200);

    expect(res.body).toEqual({ name: 'Jane' });
  });
});

/**
 * `headerName` is compared case-insensitively. Node lower-cases every
 * inbound header name, so a guard reading `headers[headerName]` verbatim
 * with the extremely common `'X-CSRF-Token'` convention found nothing
 * and rejected EVERY state-changing session request — a self-inflicted
 * outage that fails closed and so never looks like a security bug.
 *
 * This is a real app over supertest ON PURPOSE: a hand-built headers
 * object can be given any casing the test wants, which is exactly how
 * the original suite missed this.
 */
describe('CsrfGuard with a mixed-case headerName (e2e, issue #58)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await boot({
      adapters: [SessionCookieAuthAdapter],
      headerName: 'X-CSRF-Token',
    });
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('accepts a valid token sent with the configured mixed-case header', async () => {
    const token = generateCsrfToken('sess-1', CSRF_SECRET);

    const res = await request(app.getHttpServer())
      .post('/profile/update')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .set('X-CSRF-Token', token)
      .send({ name: 'Jane' })
      .expect(200);

    expect(res.body).toEqual({ name: 'Jane' });
  });

  it('accepts the same token sent with the header in lower case', async () => {
    const token = generateCsrfToken('sess-1', CSRF_SECRET);

    await request(app.getHttpServer())
      .post('/profile/update')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .set('x-csrf-token', token)
      .send({ name: 'Jane' })
      .expect(200);
  });

  it('still rejects a request that omits the token entirely', async () => {
    await request(app.getHttpServer())
      .post('/profile/update')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .send({ name: 'x' })
      .expect(403);
  });
});

/**
 * Adapter order decides which credential authenticated a request that
 * carries both — and with it whether CSRF applies.
 */
describe('CsrfGuard with the cookie adapter FIRST in the chain (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await boot({
      adapters: [SessionCookieAuthAdapter, BearerAuthAdapter],
    });
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('treats a request carrying both credentials as cookie-authenticated', async () => {
    await request(app.getHttpServer())
      .post('/profile/internalUpdate')
      .set('Authorization', BEARER)
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .send({ name: 'x' })
      .expect(403);

    await request(app.getHttpServer())
      .post('/profile/internalUpdate')
      .set('Authorization', BEARER)
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .set('x-csrf-token', generateCsrfToken('sess-1', CSRF_SECRET))
      .send({ name: 'Jane' })
      .expect(200);
  });

  it('a bearer-only write still needs no CSRF token', async () => {
    await request(app.getHttpServer())
      .post('/profile/internalUpdate')
      .set('Authorization', BEARER)
      .send({ name: 'Bearer' })
      .expect(200);
  });
});

/**
 * A custom adapter on a cookie the guard's `sessionCookieName` does not
 * name: the token must bind to the cookie that AUTHENTICATED the
 * request, so a token minted for a decoy `__session` value never passes.
 */
describe('CsrfGuard with a custom cookie adapter (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await boot({ adapters: [CustomCookieAuthAdapter] });
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it.each(['/profile/internalUpdate', '/profile/update'])(
    '%s: rejects a missing token and a token bound to a decoy cookie',
    async (path) => {
      await request(app.getHttpServer())
        .post(path)
        .set('Cookie', `${CUSTOM_COOKIE_NAME}=s-1`)
        .send({ name: 'x' })
        .expect(403);

      await request(app.getHttpServer())
        .post(path)
        .set(
          'Cookie',
          `${CUSTOM_COOKIE_NAME}=s-1; ${SESSION_COOKIE_NAME}=decoy`,
        )
        .set('x-csrf-token', generateCsrfToken('decoy', CSRF_SECRET))
        .send({ name: 'x' })
        .expect(403);
    },
  );

  it.each(['/profile/internalUpdate', '/profile/update'])(
    '%s: accepts a token bound to the authenticating cookie',
    async (path) => {
      const res = await request(app.getHttpServer())
        .post(path)
        .set(
          'Cookie',
          `${CUSTOM_COOKIE_NAME}=s-1; ${SESSION_COOKIE_NAME}=decoy`,
        )
        .set('x-csrf-token', generateCsrfToken('s-1', CSRF_SECRET))
        .send({ name: 'Jane' })
        .expect(200);

      expect(res.body).toEqual({ name: 'Jane' });
    },
  );

  it('a GET authenticated by the custom cookie needs no CSRF token', async () => {
    await request(app.getHttpServer())
      .get('/profile/internalRead')
      .set('Cookie', `${CUSTOM_COOKIE_NAME}=s-1`)
      .expect(200);
  });
});

/**
 * A declared cookie integration fails CLOSED when its CSRF protection is
 * missing or runs before the authentication guard has said which cookie
 * authenticated the request.
 */
describe('cookie auth without working CSRF protection fails closed (e2e)', () => {
  let app: INestApplication | undefined;

  afterEach(async () => {
    if (app) await app.close();
    app = undefined;
  });

  it('refuses to boot with a cookie adapter and no CSRF guard', async () => {
    await expect(
      boot({
        adapters: [SessionCookieAuthAdapter],
        guards: [AuthServerGuard],
      }),
    ).rejects.toThrow(
      /SessionCookieAuthAdapter authenticates with a cookie .*registers no global `CsrfGuard`/,
    );
  });

  it('refuses to boot when CsrfGuard runs BEFORE AuthServerGuard', async () => {
    await expect(
      boot({
        adapters: [SessionCookieAuthAdapter],
        guards: [CsrfGuard, AuthServerGuard],
      }),
    ).rejects.toThrow(/`CsrfGuard` runs BEFORE the final `AuthServerGuard`/);
  });

  it('boots a bearer-only chain with no CSRF guard', async () => {
    app = await boot({
      adapters: [BearerAuthAdapter],
      guards: [AuthServerGuard],
    });

    await request(app.getHttpServer())
      .post('/profile/internalUpdate')
      .set('Authorization', BEARER)
      .send({ name: 'Bearer' })
      .expect(200);
  });

  it('rejects an undeclared cookie success on a write, but not on GET/HEAD/OPTIONS', async () => {
    app = await boot({
      adapters: [UndeclaredCookieAuthAdapter],
      controllers: [MethodProbeController],
    });
    const server = app.getHttpServer();
    const cookie = `${SESSION_COOKIE_NAME}=sess-1`;
    const token = generateCsrfToken('sess-1', CSRF_SECRET);

    await request(server)
      .post('/probe')
      .set('Cookie', cookie)
      .set('x-csrf-token', token)
      .expect(500);
    await request(server).get('/probe').set('Cookie', cookie).expect(200);
    await request(server).head('/probe').set('Cookie', cookie).expect(200);
    await request(server).options('/probe').set('Cookie', cookie).expect(200);
  });

  it('rejects a write from a declared adapter that omits its credential source', async () => {
    app = await boot({ adapters: [OmittingCookieAuthAdapter] });

    await request(app.getHttpServer())
      .post('/profile/internalUpdate')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .send({ name: 'x' })
      .expect(500);
    await request(app.getHttpServer())
      .get('/profile/internalRead')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .expect(200);
  });

  it('accepts an explicit non-cookie source from a declared adapter', async () => {
    app = await boot({ adapters: [HybridAuthAdapter] });

    // `cookie: null` — the bearer header authenticated it, no CSRF.
    await request(app.getHttpServer())
      .post('/profile/internalUpdate')
      .set('Authorization', BEARER)
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .send({ name: 'Bearer' })
      .expect(200);
    // The same adapter's cookie path is still CSRF-checked.
    await request(app.getHttpServer())
      .post('/profile/internalUpdate')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .send({ name: 'x' })
      .expect(403);
  });

  it('refuses to boot with a REQUEST-scoped cookie adapter and no CSRF guard', async () => {
    await expect(
      boot({
        adapters: [RequestScopedCookieAuthAdapter],
        guards: [AuthServerGuard],
      }),
    ).rejects.toThrow(
      /RequestScopedCookieAuthAdapter authenticates with a cookie .*registers no global `CsrfGuard`/,
    );
  });

  it('refuses to boot when CsrfGuard runs after another auth guard but before AuthServerGuard', async () => {
    await expect(
      boot({
        adapters: [SessionCookieAuthAdapter],
        guards: [OtherAuthGuard, CsrfGuard, AuthServerGuard],
        routePolicy: { authGuards: [OtherAuthGuard] },
      }),
    ).rejects.toThrow(/`CsrfGuard` runs BEFORE the final `AuthServerGuard`/);
  });

  it('refuses to boot when the only CSRF guard is a custom, decorator-only one', async () => {
    await expect(
      boot({
        adapters: [SessionCookieAuthAdapter],
        guards: [AuthServerGuard, DecoratorOnlyCsrfGuard],
        routePolicy: { csrfGuards: [DecoratorOnlyCsrfGuard] },
      }),
    ).rejects.toThrow(/registers no global `CsrfGuard`/);
  });

  // The generated controller is a singleton: Nest never runs a transient
  // global guard for it, so a transient CsrfGuard protects nothing.
  it('refuses to boot when CsrfGuard is TRANSIENT (singleton controllers never run it)', async () => {
    await expect(
      boot({
        adapters: [SessionCookieAuthAdapter],
        guards: [AuthServerGuard, TransientCsrfGuard],
      }),
    ).rejects.toThrow(/registers no global `CsrfGuard`/);
  });

  it('accepts a protected write from an adapter subclass supplied via useClass', async () => {
    app = await boot({
      adapters: [],
      bootstraps: [
        bootstrapWith(SessionCookieAuthAdapter, {
          provide: SessionCookieAuthAdapter,
          useClass: SubclassedCookieAuthAdapter,
        }),
      ],
      controllers: [MethodProbeController],
    });

    await request(app.getHttpServer())
      .post('/probe')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .set('x-csrf-token', generateCsrfToken('sess-1', CSRF_SECRET))
      .expect(201);
  });

  // The configured class token (a bearer adapter) declares nothing; the
  // instance the factory supplies does. Boot and request both read the
  // resolved instance, so CSRF is required and an omitted source fails.
  it('reads the declaration from a factory-supplied adapter instance', async () => {
    const factoryBootstrap = () =>
      bootstrapWith(BearerAuthAdapter, {
        provide: BearerAuthAdapter,
        useFactory: () => new OmittingCookieAuthAdapter(),
      });

    await expect(
      boot({
        adapters: [],
        bootstraps: [factoryBootstrap()],
        guards: [AuthServerGuard],
      }),
    ).rejects.toThrow(
      /OmittingCookieAuthAdapter authenticates with a cookie .*registers no global `CsrfGuard`/,
    );

    app = await boot({
      adapters: [],
      bootstraps: [factoryBootstrap()],
      controllers: [MethodProbeController],
    });
    await request(app.getHttpServer())
      .post('/probe')
      .set('Cookie', `${SESSION_COOKIE_NAME}=sess-1`)
      .set('x-csrf-token', generateCsrfToken('sess-1', CSRF_SECRET))
      .expect(500);
  });

  // On a request-scoped controller Nest runs the transient AuthServerGuard
  // after every singleton guard — after CsrfGuard has already passed the
  // request with no recorded cookie.
  it('refuses to boot when a transient AuthServerGuard runs after CsrfGuard (request-scoped controller)', async () => {
    await expect(
      boot({
        adapters: [SessionCookieAuthAdapter],
        guards: [AuthServerGuard, CsrfGuard, TransientAuthServerGuard],
        controllers: [RequestScopedProbeController],
      }),
    ).rejects.toThrow(/`CsrfGuard` runs BEFORE the final `AuthServerGuard`/);
  });

  it('rejects cookie-authenticated writes when the guards are registered by hand', async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [MethodProbeController],
      providers: [
        SessionCookieAuthAdapter,
        {
          provide: AUTH_ADAPTERS_TOKEN,
          useFactory: (adapter: SessionCookieAuthAdapter) => [adapter],
          inject: [SessionCookieAuthAdapter],
        },
        { provide: APP_GUARD, useClass: AuthServerGuard },
        { provide: APP_GUARD, useClass: CsrfGuard },
        {
          provide: CSRF_GUARD_OPTIONS_TOKEN,
          useValue: {
            secret: CSRF_SECRET,
            sessionCookieName: SESSION_COOKIE_NAME,
          },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    const cookie = `${SESSION_COOKIE_NAME}=sess-1`;

    // No audit verified this wiring, so even a valid token is refused.
    await request(app.getHttpServer())
      .post('/probe')
      .set('Cookie', cookie)
      .set('x-csrf-token', generateCsrfToken('sess-1', CSRF_SECRET))
      .expect(500);
    await request(app.getHttpServer())
      .get('/probe')
      .set('Cookie', cookie)
      .expect(200);
  });
});
