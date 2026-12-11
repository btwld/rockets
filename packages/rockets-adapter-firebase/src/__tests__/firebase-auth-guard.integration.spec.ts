import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  Controller,
  Get,
  INestApplication,
  Module,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import {
  AUTH_ADAPTERS_TOKEN,
  AuthServerGuard,
  CSRF_GUARD_OPTIONS_TOKEN,
  CsrfGuard,
  RocketsCoreModule,
  generateCsrfToken,
  type AuthorizedUser,
} from '@concepta/rockets-core';

import { FirebaseAuthAdapter } from '../adapters/firebase-auth.adapter';
import { FirebaseSessionCookieAdapter } from '../adapters/firebase-session-cookie.adapter';
import { defineFirebaseAuth } from '../integration/define-firebase-auth';
import { FirebaseDecodedTokenInterface } from '../interfaces/firebase-decoded-token.interface';
import {
  FirebaseSessionCookieVerifierInterface,
  FirebaseTokenVerifierInterface,
} from '../interfaces/firebase-token-verifier.interface';

class StubVerifier implements FirebaseTokenVerifierInterface {
  async verifyIdToken(token: string): Promise<FirebaseDecodedTokenInterface> {
    if (token === 'good') {
      return { uid: 'fb-user-1', sub: 'fb-user-1', email: 'u@example.com' };
    }
    throw Object.assign(new Error('bad token'), {
      code: 'authid-token-expired',
    });
  }
}

@Controller('probe')
class ProbeController {
  @Get('me')
  me(): { ok: true } {
    return { ok: true };
  }
}

@Module({
  controllers: [ProbeController],
})
class ProbeModule {}

describe('FirebaseAuthAdapter + AuthServerGuard (integration)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const bootstrap = defineFirebaseAuth({
      verifier: StubVerifier,
    });

    const moduleRef = await Test.createTestingModule({
      imports: [bootstrap.forRoot!(), ProbeModule],
      providers: [
        {
          provide: AUTH_ADAPTERS_TOKEN,
          useFactory: (adapter: FirebaseAuthAdapter) => [adapter],
          inject: [FirebaseAuthAdapter],
        },
        { provide: APP_GUARD, useClass: AuthServerGuard },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('rejects requests without a Bearer token with 401', async () => {
    await request(app.getHttpServer()).get('/probe/me').expect(401);
  });

  it('authenticates a valid Firebase ID token via the adapter chain', async () => {
    const response = await request(app.getHttpServer())
      .get('/probe/me')
      .set('Authorization', 'Bearer good')
      .expect(200);

    expect(response.body).toEqual({ ok: true });

    const adapter = app.get(FirebaseAuthAdapter);
    const result = await adapter.authenticate({
      headers: { authorization: 'Bearer good' },
      query: {},
      raw: {},
    });
    expect(result).toMatchObject({ matched: true });
    if ('user' in result) {
      const user: AuthorizedUser = result.user;
      expect(user.id).toBe('fb-user-1');
      expect(user.email).toBe('u@example.com');
    }
  });

  it('maps invalid tokens to 401 UnauthorizedException from the adapter', async () => {
    await request(app.getHttpServer())
      .get('/probe/me')
      .set('Authorization', 'Bearer bad')
      .expect(401);
  });

  it('surfaces UnauthorizedException instances from the guard path', async () => {
    const adapter = app.get(FirebaseAuthAdapter);
    const result = await adapter.authenticate({
      headers: { authorization: 'Bearer bad' },
      query: {},
      raw: {},
    });
    expect(result.matched).toBe(true);
    if ('error' in result) {
      expect(result.error).toBeInstanceOf(UnauthorizedException);
    }
  });
});

class StubSessionVerifier
  implements
    FirebaseTokenVerifierInterface,
    FirebaseSessionCookieVerifierInterface
{
  async verifyIdToken(): Promise<FirebaseDecodedTokenInterface> {
    throw Object.assign(new Error('bearer unused'), {
      code: 'auth/argument-error',
    });
  }

  async verifySessionCookie(
    cookie: string,
  ): Promise<FirebaseDecodedTokenInterface> {
    if (cookie === 'good-session') {
      return { uid: 'fb-user-2', sub: 'fb-user-2' };
    }
    throw Object.assign(new Error('bad cookie'), {
      code: 'auth/session-cookie-expired',
    });
  }

  async createSessionCookie(): Promise<string> {
    return 'good-session';
  }
}

@Controller('session-probe')
class SessionProbeController {
  @Get()
  read(): { ok: true } {
    return { ok: true };
  }

  @Post()
  write(): { ok: true } {
    return { ok: true };
  }
}

const CSRF_SECRET = 'firebase-csrf-secret-0123456789abcdef01234567';
const SESSION_COOKIE = '__session=good-session';
const csrfProviders = [
  { provide: APP_GUARD, useClass: AuthServerGuard },
  { provide: APP_GUARD, useClass: CsrfGuard },
  {
    provide: CSRF_GUARD_OPTIONS_TOKEN,
    useValue: { secret: CSRF_SECRET, sessionCookieName: '__session' },
  },
];

/**
 * `FirebaseSessionCookieAdapter` declares its cookie credential, so a
 * cookie-authenticated write is accepted only where the boot audit
 * verified `CsrfGuard` runs after `AuthServerGuard`.
 */
describe('FirebaseSessionCookieAdapter + CsrfGuard (integration)', () => {
  let app: INestApplication | undefined;

  afterAll(async () => {
    if (app) await app.close();
  });

  it('module registration: enforces CSRF bound to the session cookie', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: [
            defineFirebaseAuth({ verifier: StubSessionVerifier }),
            { adapter: FirebaseSessionCookieAdapter },
          ],
          global: true,
        }),
      ],
      controllers: [SessionProbeController],
      providers: csrfProviders,
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    const server = app.getHttpServer();

    await request(server)
      .post('/session-probe')
      .set('Cookie', SESSION_COOKIE)
      .expect(403);
    await request(server)
      .post('/session-probe')
      .set('Cookie', SESSION_COOKIE)
      .set('x-csrf-token', generateCsrfToken('good-session', CSRF_SECRET))
      .expect(201);
    await request(server)
      .get('/session-probe')
      .set('Cookie', SESSION_COOKIE)
      .expect(200);

    await app.close();
    app = undefined;
  });

  it('direct registration: no audit verified the wiring, so cookie writes fail closed', async () => {
    const bootstrap = defineFirebaseAuth({ verifier: StubSessionVerifier });
    const moduleRef = await Test.createTestingModule({
      imports: [bootstrap.forRoot!()],
      controllers: [SessionProbeController],
      providers: [
        {
          provide: AUTH_ADAPTERS_TOKEN,
          useFactory: (adapter: FirebaseSessionCookieAdapter) => [adapter],
          inject: [FirebaseSessionCookieAdapter],
        },
        ...csrfProviders,
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    const server = app.getHttpServer();

    await request(server)
      .post('/session-probe')
      .set('Cookie', SESSION_COOKIE)
      .set('x-csrf-token', generateCsrfToken('good-session', CSRF_SECRET))
      .expect(500);
    await request(server)
      .get('/session-probe')
      .set('Cookie', SESSION_COOKIE)
      .expect(200);
  });
});
