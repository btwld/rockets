import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import http from 'node:http';
import {
  CallHandler,
  ExecutionContext,
  Inject,
  Injectable,
  INestApplication,
  NestInterceptor,
  Scope,
  UnauthorizedException,
  UseInterceptors,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { Test } from '@nestjs/testing';
import { APP_GUARD, REQUEST } from '@nestjs/core';
import { z } from 'zod';
import request from 'supertest';

import type {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
} from '../domain/interfaces/auth-adapter.interface';
import { extractBearerToken } from '../infrastructure/auth/extract-bearer-token';
import { RocketsCoreModule } from '../rockets-core.module';
import { AuthServerGuard } from '../infrastructure/guards/auth-server.guard';
import { defineAuthAdapter } from '../infrastructure/auth/define-auth-adapter';
import { operationResource } from '../zod/zod-operation-resource';

@Injectable()
class SimpleAuthProvider implements AuthAdapterInterface {
  async authenticate(req: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(req);
    if (token === null) return { matched: false };
    if (token === 'ok') return { matched: true, user: { id: 'u1', sub: 'u1' } };
    return { matched: true, error: new UnauthorizedException() };
  }
}

/**
 * Set by handlers so a test can observe server-side effects that never
 * reach an HTTP response — the deadline / disconnect cases by definition
 * don't (either the client already gave up, or the response is 504).
 */
const observed: {
  cooperativeAborted: boolean;
  disconnectSignalAborted: boolean;
  handlerFinishedAt: number | undefined;
  routeSettledAt: number | undefined;
} = {
  cooperativeAborted: false,
  disconnectSignalAborted: false,
  handlerFinishedAt: undefined,
  routeSettledAt: undefined,
};

/**
 * Records when the ROUTE settles, as opposed to when the handler
 * finishes. `Transactional()`'s interceptor settles the transaction on
 * exactly this signal, so "the route settled before the handler
 * finished" IS "the transaction was committed or rolled back under a
 * handler that is still writing".
 */
@Injectable()
class SettleProbeInterceptor implements NestInterceptor {
  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    const mark = (): void => {
      observed.routeSettledAt ??= Date.now();
    };
    return next.handle().pipe(tap({ next: mark, error: mark, complete: mark }));
  }
}

interface Gate {
  readonly entered: Promise<void>;
  enter(): void;
  readonly released: Promise<void>;
  release(): void;
}

/**
 * A test-controlled hold point: the server side calls `enter()` and then
 * awaits `released`; the test awaits `entered`, asserts, then calls
 * `release()`. Never released by time — only by the test (or cleanup).
 */
function createGate(): Gate {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { entered, enter, released, release };
}

/** Fails instead of hanging when `promise` does not settle in time. */
function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${what} did not happen within ${ms}ms`)),
        ms,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Held by the request-scoped provider factory, the output refinement, and a handler. */
let providerGate = createGate();
let outputGate = createGate();
let handlerGate = createGate();
let handlerFinished = createGate();
/** How many times the held output refinement ran, and whether it rejects. */
let outputRuns = 0;
let outputRejects = false;
let heldRequest: http.IncomingMessage | undefined;
let handlerConstructed = createGate();
let handlerStarts = 0;

const HELD_DEP = 'HELD_DEP';

@Injectable()
class HeldDiHandler {
  constructor(@Inject(HELD_DEP) private readonly dep: string) {
    handlerConstructed.enter();
  }

  handle(): { ok: boolean } {
    handlerStarts += 1;
    return { ok: this.dep === 'held' };
  }
}

const heldOutput = z.object({ ok: z.boolean() }).refine(async () => {
  outputRuns += 1;
  outputGate.enter();
  await outputGate.released;
  if (outputRejects) throw new Error('boom-from-validator');
  return true;
});

const deadlineOps = operationResource({
  path: 'deadline-ops',
  public: true,
  operations: (op) => ({
    // Ignores ctx.signal entirely — proves the CLIENT still gets 504 even
    // when the handler is not cooperative.
    slowIgnoresSignal: op.read({
      path: 'slow-ignores-signal',
      deadlineMs: 30,
      output: z.object({ ok: z.boolean() }),
      handler: () =>
        new Promise<{ ok: boolean }>((resolve) =>
          setTimeout(() => resolve({ ok: true }), 500),
        ),
    }),
    // A generous deadline that never fires — the control case proving
    // deadlineMs doesn't wrongly reject an operation that finishes in time.
    fastWithGenerousDeadline: op.read({
      path: 'fast-with-generous-deadline',
      deadlineMs: 5000,
      output: z.object({ ok: z.boolean() }),
      handler: () => ({ ok: true }),
    }),
    // Races its own work against ctx.signal — proves a cooperative
    // handler can observe the SAME abort that produces the client's 504.
    slowRacesSignal: op.read({
      path: 'slow-races-signal',
      deadlineMs: 30,
      output: z.object({ ok: z.boolean() }),
      handler: (ctx) =>
        new Promise<{ ok: boolean }>((resolve, reject) => {
          const timer = setTimeout(() => resolve({ ok: true }), 500);
          ctx.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            observed.cooperativeAborted = true;
            reject(ctx.signal.reason);
          });
        }),
    }),
    // No deadline — a client disconnect is the only thing that can abort
    // this one. The handler waits long enough for the test to destroy the
    // socket, then reports whether it saw the abort.
    disconnectAware: op.read({
      path: 'disconnect-aware',
      output: z.object({ ok: z.boolean() }),
      handler: (ctx) =>
        new Promise<{ ok: boolean }>((resolve) => {
          ctx.signal.addEventListener('abort', () => {
            observed.disconnectSignalAborted = true;
          });
          setTimeout(() => resolve({ ok: true }), 300);
        }),
    }),
    // Class handler whose request-scoped dependency is held until the
    // test releases it, so the deadline can only be met by answering
    // while `moduleRef.resolve()` is still pending.
    heldDiDeadline: op.read({
      path: 'held-di-deadline',
      deadlineMs: 30,
      output: z.object({ ok: z.boolean() }),
      handler: HeldDiHandler,
    }),
    heldDiDisconnect: op.read({
      path: 'held-di-disconnect',
      output: z.object({ ok: z.boolean() }),
      handler: HeldDiHandler,
    }),
    // A fast handler whose output validation is held by the test.
    heldOutputDeadline: op.read({
      path: 'held-output-deadline',
      deadlineMs: 30,
      output: heldOutput,
      handler: () => ({ ok: true }),
    }),
    heldOutputControl: op.read({
      path: 'held-output-control',
      deadlineMs: 5000,
      output: heldOutput,
      handler: () => ({ ok: true }),
    }),
    // The handler itself is held past the deadline; once released, it
    // returns a value that must never reach output validation.
    heldHandlerDeadline: op.read({
      path: 'held-handler-deadline',
      deadlineMs: 30,
      output: heldOutput,
      handler: async () => {
        await handlerGate.released;
        handlerFinished.enter();
        return { ok: true };
      },
    }),
    // Starts immediately and rejects after the deadline already answered
    // 504 — nothing awaits it by then except the race's observer.
    rejectsAfterDeadline: op.read({
      path: 'rejects-after-deadline',
      deadlineMs: 10,
      output: z.object({ ok: z.boolean() }),
      handler: () =>
        new Promise<{ ok: boolean }>((_resolve, reject) => {
          setTimeout(() => reject(new Error('boom-from-handler')), 60);
        }),
    }),
    // A slow POST that carries a body: `close` on a request WITH a body
    // must not be mistaken for a disconnect (the socket stays open), so
    // this proves the real payload still comes back.
    slowEcho: op.write({
      path: 'slow-echo',
      input: z.object({ text: z.string() }),
      output: z.object({ text: z.string() }),
      handler: (ctx) =>
        new Promise<{ text: string }>((resolve) => {
          setTimeout(() => resolve({ text: ctx.input.text }), 120);
        }),
    }),
    // `transactional: true` with NO deadline (the two are rejected
    // together at definition time). A client disconnect must not settle
    // the response, because `Transactional()`'s interceptor would settle
    // the transaction underneath a handler that is still writing.
    // GET on purpose: `close` on a request that carried a body behaves
    // differently across adapters, and the seam under test here is the
    // transaction, not the transport.
    transactionalDisconnect: op.read({
      path: 'transactional-disconnect',
      transactional: true,
      decorators: [UseInterceptors(SettleProbeInterceptor)],
      output: z.object({ ok: z.boolean() }),
      handler: (ctx) =>
        new Promise<{ ok: boolean }>((resolve) => {
          ctx.signal.addEventListener('abort', () => {
            observed.disconnectSignalAborted = true;
          });
          setTimeout(() => {
            observed.handlerFinishedAt = Date.now();
            resolve({ ok: true });
          }, 200);
        }),
    }),
  }),
  providers: [
    HeldDiHandler,
    SettleProbeInterceptor,
    {
      provide: HELD_DEP,
      scope: Scope.REQUEST,
      inject: [REQUEST],
      useFactory: async (req: http.IncomingMessage) => {
        heldRequest = req;
        providerGate.enter();
        await providerGate.released;
        return 'held';
      },
    },
  ],
});

describe('operationResource deadline / disconnect signal (e2e, issue #78)', () => {
  let app: INestApplication;
  let baseUrl: string;

  // `createDeadlineGuard`'s abort promise can settle before `race()` is
  // ever called — while `routeHandler` is still awaiting a slow
  // `moduleRef.resolve()`. Left unhandled, that crashes the WHOLE
  // process on Node's default `--unhandled-rejections=throw`, not just
  // the one request. A vitest assertion failure would not show that;
  // only capturing the process-level event does.
  const unhandledRejections: unknown[] = [];
  const onUnhandledRejection = (reason: unknown): void => {
    unhandledRejections.push(reason);
  };

  beforeAll(async () => {
    process.on('unhandledRejection', onUnhandledRejection);
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(SimpleAuthProvider),
          providers: [SimpleAuthProvider],
          resources: [deadlineOps],
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    const server = await app.listen(0);
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('expected a network address');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    process.off('unhandledRejection', onUnhandledRejection);
    if (app) await app.close();
  });

  beforeEach(() => {
    providerGate = createGate();
    outputGate = createGate();
    handlerGate = createGate();
    handlerFinished = createGate();
    outputRuns = 0;
    outputRejects = false;
    handlerConstructed = createGate();
    heldRequest = undefined;
    handlerStarts = 0;
  });

  afterEach(async () => {
    // Never leave server work parked on a gate past its test.
    providerGate.release();
    outputGate.release();
    handlerGate.release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(unhandledRejections).toEqual([]);
  });

  it('resolves 504 when the handler outruns deadlineMs, ignoring the signal', async () => {
    const res = await request(app.getHttpServer())
      .get('/deadline-ops/slow-ignores-signal')
      .expect(504);

    expect(res.body.statusCode).toBe(504);
  });

  it('does not trip a generous deadline on a fast handler', async () => {
    const res = await request(app.getHttpServer())
      .get('/deadline-ops/fast-with-generous-deadline')
      .expect(200);

    expect(res.body).toEqual({ ok: true });
  });

  it('exposes ctx.signal so a cooperative handler observes the same abort', async () => {
    observed.cooperativeAborted = false;

    const res = await request(app.getHttpServer())
      .get('/deadline-ops/slow-races-signal')
      .expect(504);

    expect(res.body.statusCode).toBe(504);
    expect(observed.cooperativeAborted).toBe(true);
  });

  it('aborts ctx.signal on a client disconnect, with no deadline set', async () => {
    observed.disconnectSignalAborted = false;

    await new Promise<void>((resolve, reject) => {
      const req = http.get(`${baseUrl}/deadline-ops/disconnect-aware`, () => {
        // A response arriving means the disconnect never actually
        // happened before the handler resolved — the test's premise
        // failed, not the feature.
        reject(new Error('expected the connection to be destroyed first'));
      });
      req.on('error', () => {
        // Destroying our own request raises ECONNRESET locally — expected.
        resolve();
      });
      setTimeout(() => req.destroy(), 20);
    });

    // The server-side effect is the only observable outcome here — the
    // client already gave up, so there is no response to assert on.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(observed.disconnectSignalAborted).toBe(true);
  });

  it('answers 504 while request-scoped DI is still held, and never starts the handler once DI resolves', async () => {
    const response = request(app.getHttpServer())
      .get('/deadline-ops/held-di-deadline')
      .then((res) => res);
    await within(providerGate.entered, 1000, 'provider factory entry');

    const res = await within(response, 1000, '504 while DI is held');
    expect(res.status).toBe(504);
    expect(res.body.message).toBe('Request exceeded its deadline');

    providerGate.release();
    await within(handlerConstructed.entered, 1000, 'DI resolution');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(handlerStarts).toBe(0);
  });

  it('never starts the handler when the client disconnects while request-scoped DI is held', async () => {
    const closed = new Promise<void>((resolve, reject) => {
      const req = http.get(`${baseUrl}/deadline-ops/held-di-disconnect`, () => {
        reject(new Error('expected the connection to be destroyed first'));
      });
      req.on('error', () => resolve());
      void providerGate.entered.then(() => req.destroy());
    });
    await within(closed, 1000, 'client disconnect');
    const serverRequest = heldRequest;
    if (serverRequest === undefined) throw new Error('provider never ran');
    if (!serverRequest.destroyed) {
      await within(
        new Promise((resolve) => serverRequest.once('close', resolve)),
        1000,
        'server-side close',
      );
    }

    providerGate.release();
    await within(handlerConstructed.entered, 1000, 'DI resolution');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(handlerStarts).toBe(0);
  });

  it('answers 504 while output validation is still held', async () => {
    const response = request(app.getHttpServer())
      .get('/deadline-ops/held-output-deadline')
      .then((res) => res);
    await within(outputGate.entered, 1000, 'output validation entry');

    const res = await within(response, 1000, '504 while validation is held');
    expect(res.status).toBe(504);
  });

  it('handles a held output validator that rejects after the 504, running it once', async () => {
    outputRejects = true;
    const response = request(app.getHttpServer())
      .get('/deadline-ops/held-output-deadline')
      .then((res) => res);
    await within(outputGate.entered, 1000, 'output validation entry');

    const res = await within(response, 1000, '504 while validation is held');
    expect(res.status).toBe(504);

    outputGate.release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(outputRuns).toBe(1);
    expect(unhandledRejections).toEqual([]);
  });

  it('never starts output validation for a handler that finishes after its 504', async () => {
    const res = await within(
      request(app.getHttpServer())
        .get('/deadline-ops/held-handler-deadline')
        .then((r) => r),
      1000,
      '504 while the handler is held',
    );
    expect(res.status).toBe(504);

    handlerGate.release();
    await within(handlerFinished.entered, 1000, 'handler completion');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(outputRuns).toBe(0);
  });

  it('returns the validated output when held validation completes inside the deadline', async () => {
    const response = request(app.getHttpServer())
      .get('/deadline-ops/held-output-control')
      .then((res) => res);
    await within(outputGate.entered, 1000, 'output validation entry');
    outputGate.release();

    const res = await within(response, 1000, 'validated response');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it('does not leave an unhandled rejection when a started handler rejects after its deadline already fired', async () => {
    const res = await request(app.getHttpServer())
      .get('/deadline-ops/rejects-after-deadline')
      .expect(504);

    expect(res.body.statusCode).toBe(504);

    // The handler rejects at ~60ms, long after the 10ms deadline returned
    // the 504 above. Without an observer on the losing promise this is the
    // process-killing unhandled rejection.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(unhandledRejections).toEqual([]);
  });

  it('keeps the 504 body free of the controller name and the configured budget', async () => {
    const res = await request(app.getHttpServer())
      .get('/deadline-ops/slow-ignores-signal')
      .expect(504);

    const body = JSON.stringify(res.body);
    expect(res.body.message).toBe('Request exceeded its deadline');
    // A `public: true` operation answers anonymous callers, and the
    // filter passes an author-chosen 5xx body through unmasked — so the
    // body core authors must not name internals.
    expect(body).not.toContain('deadline-ops');
    expect(body).not.toContain('OperationResource_');
    expect(body).not.toContain('30ms');
  });

  it('returns the real payload of a slow POST that carries a body', async () => {
    const res = await request(app.getHttpServer())
      .post('/deadline-ops/slow-echo')
      .send({ text: 'hello' })
      .expect(200);

    // Guards the opposite direction of the disconnect handling: a request
    // WITH a body must never be read as a client that went away.
    expect(res.body).toEqual({ text: 'hello' });
  });

  it('runs a transactional operation to completion when the client disconnects', async () => {
    observed.disconnectSignalAborted = false;
    observed.handlerFinishedAt = undefined;
    observed.routeSettledAt = undefined;

    await new Promise<void>((resolve, reject) => {
      const req = http.get(
        `${baseUrl}/deadline-ops/transactional-disconnect`,
        () =>
          reject(new Error('expected the connection to be destroyed first')),
      );
      req.on('error', () => resolve());
      setTimeout(() => req.destroy(), 30);
    });

    await new Promise((resolve) => setTimeout(resolve, 300));

    // The signal still fires, so a cooperative handler can stop early…
    expect(observed.disconnectSignalAborted).toBe(true);
    // …but the route must NOT settle before the handler finishes.
    // `Transactional()`'s interceptor settles the transaction on exactly
    // that signal: settling early commits half a unit of work (or rolls
    // it back) while the handler is still writing, and strips the
    // TrxCtx overlay from everything it does afterwards.
    expect(observed.handlerFinishedAt).toBeTypeOf('number');
    expect(observed.routeSettledAt).toBeTypeOf('number');
    expect(observed.routeSettledAt ?? 0).toBeGreaterThanOrEqual(
      observed.handlerFinishedAt ?? 0,
    );
  });
});
