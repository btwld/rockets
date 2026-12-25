import 'reflect-metadata';

import { randomUUID } from 'node:crypto';
import { request, type IncomingMessage } from 'node:http';
import { text } from 'node:stream/consumers';

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  INestApplication,
  Injectable,
  Module,
  Provider,
  Type,
  UnauthorizedException,
} from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import {
  AuthServerGuard,
  OwnerScopeHook,
  OwnerStampHook,
  RocketsCoreModule,
  defineAuthAdapter,
  defineResource,
  extractBearerToken,
  withOpenApi,
  type AuthAdapterInterface,
  type AuthAttemptResult,
  type AuthRequest,
  type RocketsCoreOptionsExtrasInterface,
} from '@concepta/rockets-core';
import {
  InMemoryFirestoreBackend,
  defineFirestoreEntity,
  defineFirestoreRepository,
} from '@concepta/rockets-repository-firestore';
import { AccessControl } from 'accesscontrol';
import { z } from 'zod';

// Mirrors rockets-core-resource-acl.e2e-spec.ts and firestore-hooks.e2e-spec.ts
// against the INSTALLED packages: both fixes must survive packing.

class SafetyNoteEntity {
  id!: string;
  body!: string;
  userId!: string;
}

defineFirestoreEntity(SafetyNoteEntity, {
  columns: ['id', 'body', 'userId'],
});

const noteResponseSchema = withOpenApi(
  z.object({ id: z.uuid(), body: z.string(), userId: z.string() }),
  'SafetyNoteResponseDto',
);
const noteCreateSchema = withOpenApi(
  z.object({ body: z.string(), userId: z.string().optional() }),
  'SafetyNoteCreateDto',
);
const noteUpdateSchema = withOpenApi(
  z.object({ body: z.string().optional(), userId: z.string().optional() }),
  'SafetyNoteUpdateDto',
);
const notePageSchema = z.object({ data: z.array(noteResponseSchema) });

interface SafetyActor {
  readonly label: string;
  readonly token: string;
  readonly id: string;
}

// Opaque credentials and subjects generated per run. The token is never the
// subject id, so the stamp checks prove the authenticated id is written.
function syntheticActor(label: string): SafetyActor {
  return { label, token: randomUUID(), id: randomUUID() };
}

const firstActor = syntheticActor('first actor');
const secondActor = syntheticActor('second actor');
const actorsByToken = new Map(
  [firstActor, secondActor].map((actor) => [actor.token, actor] as const),
);
const actorsById = new Map(
  [firstActor, secondActor].map((actor) => [actor.id, actor] as const),
);

/** Names a subject id in a failure message. */
function describeSubject(id: string): string {
  return actorsById.get(id)?.label ?? id;
}

@Injectable()
class TwoUserAuthAdapter implements AuthAdapterInterface {
  async authenticate(authRequest: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(authRequest);
    if (!token) return { matched: false };
    const actor = actorsByToken.get(token);
    if (actor === undefined) {
      return { matched: true, error: new UnauthorizedException() };
    }
    return { matched: true, user: { id: actor.id, sub: actor.id } };
  }
}

/** The app's own authorization guard, standing in for `AccessControlGuard`. */
@Injectable()
class ReplacementAclGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | undefined> }>();
    if (request.headers['x-acl'] !== 'allow') throw new ForbiddenException();
    return true;
  }
}

// Every assertion is recorded rather than thrown, and every case runs, so
// one failing fix cannot hide whether the other shipped.
const failures: string[] = [];

function check(condition: boolean, message: string): boolean {
  if (!condition) failures.push(message);
  return condition;
}

async function runCase(name: string, body: () => Promise<void>): Promise<void> {
  try {
    await body();
  } catch (error) {
    failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function boot(
  core: () => ReturnType<typeof RocketsCoreModule.forRoot>,
  guards: Type<CanActivate>[],
): Promise<{ app: INestApplication; url: URL }> {
  const providers: Provider[] = guards.map((useClass) => ({
    provide: APP_GUARD,
    useClass,
  }));
  // Planning runs inside `forRoot`, so the module is built here, where a
  // refused configuration is caught as a boot failure.
  @Module({ imports: [core()], providers })
  class SafetyAppModule {}

  const app = await NestFactory.create(SafetyAppModule, {
    abortOnError: false,
    logger: false,
  });
  await app.listen(0, '127.0.0.1');
  return { app, url: new URL(await app.getUrl()) };
}

async function call(
  { port }: URL,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: object,
): Promise<{ status: number; json: unknown }> {
  // Only the listening port varies. Keep credentials on loopback and never follow redirects.
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: { 'content-type': 'application/json', ...headers },
      },
      resolve,
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const payload = await text(response);
  if (response.statusCode === undefined) throw new Error('Missing HTTP status');
  return { status: response.statusCode, json: payload ? JSON.parse(payload) : null };
}

function aclCore(
  accessControl: RocketsCoreOptionsExtrasInterface['accessControl'],
  routePolicy?: RocketsCoreOptionsExtrasInterface['routePolicy'],
) {
  return () =>
    RocketsCoreModule.forRoot({
      auth: defineAuthAdapter(TwoUserAuthAdapter),
      providers: [TwoUserAuthAdapter],
      repository: defineFirestoreRepository({
        backend: new InMemoryFirestoreBackend(),
      }),
      resources: [
        defineResource<SafetyNoteEntity>({
          entity: SafetyNoteEntity,
          path: 'acl-notes',
          acl: { resource: 'note' },
          operations: { list: { output: noteResponseSchema } },
        }),
      ],
      accessControl,
      routePolicy,
      global: true,
    });
}

/** Boots the app and returns the boot error, or `undefined` if it booted. */
async function bootFailure(
  core: () => ReturnType<typeof RocketsCoreModule.forRoot>,
  guards: Type<CanActivate>[],
): Promise<unknown> {
  try {
    const { app } = await boot(core, guards);
    await app.close();
    return undefined;
  } catch (error) {
    return error;
  }
}

function errorMatches(error: unknown, pattern: RegExp): boolean {
  return error instanceof Error && pattern.test(error.message);
}

const aclRules = new AccessControl();
aclRules.grant('user').resource('note').readAny();
const aclGuardDisabled = {
  settings: { rules: aclRules },
  appGuard: false,
  appFilter: false,
} as const;
// Held in a variable, not written inline, so this file also compiles against
// releases whose `RoutePolicy` predates `aclGuards` and reaches the runtime
// assertions there instead of stopping at an excess-property error.
const replacementPolicy = {
  authGuards: [AuthServerGuard],
  aclGuards: [ReplacementAclGuard],
};

async function verifyAclDisabledWithoutReplacementFailsBoot(): Promise<void> {
  const refusal = await bootFailure(aclCore(aclGuardDisabled), [AuthServerGuard]);
  check(
    errorMatches(refusal, /accessControl\.appGuard[\s\S]*routePolicy\.aclGuards/),
    `ACL: declared grants with appGuard: false and no replacement must fail the boot; got ${String(refusal)}`,
  );
}

async function verifyAclListedReplacementMustBeRegistered(): Promise<void> {
  const refusal = await bootFailure(
    aclCore(aclGuardDisabled, replacementPolicy),
    [AuthServerGuard],
  );
  check(
    errorMatches(refusal, /no recognised GLOBAL authorization guard/),
    `ACL: a replacement listed in routePolicy.aclGuards but not registered must fail the boot; got ${String(refusal)}`,
  );
}

async function verifyAclRegisteredReplacementEnforces(): Promise<void> {
  const { app, url } = await boot(
    aclCore(aclGuardDisabled, replacementPolicy),
    [AuthServerGuard, ReplacementAclGuard],
  );
  try {
    const denied = await call(url, 'GET', '/acl-notes', as(firstActor));
    check(denied.status === 403, `ACL: replacement guard must deny; got ${denied.status}`);
    const allowed = await call(url, 'GET', '/acl-notes', {
      ...as(firstActor),
      'x-acl': 'allow',
    });
    check(allowed.status === 200, `ACL: replacement guard must allow; got ${allowed.status}`);
  } finally {
    await app.close();
  }
}

function ownedNotesCore() {
  return () =>
    RocketsCoreModule.forRoot({
      auth: defineAuthAdapter(TwoUserAuthAdapter),
      providers: [TwoUserAuthAdapter],
      repository: defineFirestoreRepository({
        backend: new InMemoryFirestoreBackend(),
      }),
      resources: [
        defineResource<SafetyNoteEntity>({
          entity: SafetyNoteEntity,
          path: 'owned-notes',
          hooks: [
            OwnerStampHook.for(SafetyNoteEntity),
            OwnerScopeHook.for(SafetyNoteEntity),
          ],
          operations: {
            list: { output: noteResponseSchema },
            read: { output: noteResponseSchema },
            create: { input: noteCreateSchema, output: noteResponseSchema },
            update: { input: noteUpdateSchema, output: noteResponseSchema },
          },
        }),
      ],
      global: true,
    });
}

const as = (actor: SafetyActor) => ({
  authorization: `Bearer ${actor.token}`,
});

function note(
  response: { status: number; json: unknown },
  status: number,
  label: string,
): z.output<typeof noteResponseSchema> | undefined {
  if (!check(response.status === status, `${label} must answer ${status}; got ${response.status}`)) {
    return undefined;
  }
  return noteResponseSchema.parse(response.json);
}

// A write can return a locally constructed response. Read the same row back
// as both actors to verify what was stored and who can actually read it.
async function verifyStoredNote(
  url: URL,
  id: string,
  expectedBody: string,
  operation: 'POST' | 'PATCH',
): Promise<void> {
  const path = `/owned-notes/${id}`;
  const label = `Firestore stamp after ${operation}`;
  const stored = note(
    await call(url, 'GET', path, as(firstActor)),
    200,
    `${label}: owner read`,
  );
  if (stored !== undefined) {
    check(stored.id === id, `${label}: owner read returned a different row`);
    check(
      stored.userId === firstActor.id,
      `${label}: expected the first actor as owner, got ${describeSubject(stored.userId)}`,
    );
    check(
      stored.body === expectedBody,
      `${label}: expected "${expectedBody}", got "${stored.body}"`,
    );
  }
  const foreign = await call(url, 'GET', path, as(secondActor));
  check(foreign.status === 404, `${label}: second actor must get 404, got ${foreign.status}`);
}

async function verifyFirestoreOwnerStamp(): Promise<void> {
  const { app, url } = await boot(ownedNotesCore(), [AuthServerGuard]);
  try {
    const created = note(
      await call(url, 'POST', '/owned-notes', as(firstActor), { body: 'mine', userId: secondActor.id }),
      201,
      'Firestore stamp: create',
    );
    if (created !== undefined) {
      check(created.body === 'mine', 'Firestore stamp: create returned an unexpected body');
      check(
        created.userId === firstActor.id,
        `Firestore stamp: create must stamp the actor over a body userId; got ${describeSubject(created.userId)}`,
      );
      await verifyStoredNote(url, created.id, 'mine', 'POST');
    }

    // Its own row, created already owned by the first actor, so this check
    // does not depend on the create stamp above.
    const own = note(
      await call(url, 'POST', '/owned-notes', as(firstActor), { body: 'own', userId: firstActor.id }),
      201,
      'Firestore stamp: create own row',
    );
    if (own === undefined) return;
    const updated = note(
      await call(url, 'PATCH', `/owned-notes/${own.id}`, as(firstActor), {
        body: 'updated',
        userId: secondActor.id,
      }),
      200,
      'Firestore stamp: update own row',
    );
    if (updated !== undefined) {
      check(updated.id === own.id, 'Firestore stamp: update returned a different row');
      check(updated.body === 'updated', 'Firestore stamp: update returned an unexpected body');
      check(
        updated.userId === firstActor.id,
        `Firestore stamp: update must keep the actor stamp over a body userId; got ${describeSubject(updated.userId)}`,
      );
      await verifyStoredNote(url, own.id, 'updated', 'PATCH');
    }
  } finally {
    await app.close();
  }
}

async function verifyFirestoreOwnerScope(): Promise<void> {
  const { app, url } = await boot(ownedNotesCore(), [AuthServerGuard]);
  try {
    // Rows written with their correct owner, so a missing stamp cannot mask
    // a scoping failure.
    const mine = note(
      await call(url, 'POST', '/owned-notes', as(firstActor), { body: 'mine', userId: firstActor.id }),
      201,
      'Firestore scope: create first actor row',
    );
    const theirs = note(
      await call(url, 'POST', '/owned-notes', as(secondActor), { body: 'theirs', userId: secondActor.id }),
      201,
      'Firestore scope: create second actor row',
    );
    if (mine === undefined || theirs === undefined) return;

    const list = await call(url, 'GET', '/owned-notes', as(firstActor));
    if (check(list.status === 200, `Firestore scope: list must answer 200; got ${list.status}`)) {
      const ids = notePageSchema.parse(list.json).data.map((row) => row.id);
      check(
        ids.length === 1 && ids[0] === mine.id,
        `Firestore scope: list must return only the actor's rows; got ${ids.length} rows`,
      );
    }

    const foreignRead = await call(url, 'GET', `/owned-notes/${theirs.id}`, as(firstActor));
    check(
      foreignRead.status === 404,
      `Firestore scope: reading another actor's row must 404; got ${foreignRead.status}`,
    );

    const foreignUpdate = await call(url, 'PATCH', `/owned-notes/${theirs.id}`, as(firstActor), {
      body: 'stolen',
    });
    check(
      foreignUpdate.status === 404,
      `Firestore scope: updating another actor's row must 404; got ${foreignUpdate.status}`,
    );
    const unchanged = note(
      await call(url, 'GET', `/owned-notes/${theirs.id}`, as(secondActor)),
      200,
      'Firestore scope: owner read',
    );
    if (unchanged !== undefined) {
      check(
        unchanged.body === 'theirs',
        `Firestore scope: a foreign update must not change the row; got "${unchanged.body}"`,
      );
    }
  } finally {
    await app.close();
  }
}

async function main(): Promise<void> {
  await runCase('ACL disabled without replacement', verifyAclDisabledWithoutReplacementFailsBoot);
  await runCase('ACL listed replacement not registered', verifyAclListedReplacementMustBeRegistered);
  await runCase('ACL registered replacement', verifyAclRegisteredReplacementEnforces);
  await runCase('Firestore owner stamp', verifyFirestoreOwnerStamp);
  await runCase('Firestore owner scope', verifyFirestoreOwnerScope);
  if (failures.length > 0) {
    console.error(
      `Packed safety checks failed (${failures.length}):\n${failures
        .map((failure) => `  - ${failure}`)
        .join('\n')}`,
    );
    process.exitCode = 1;
    return;
  }
  console.log('Packed safety checks passed: ACL guard opt-out, Firestore owner stamp and scope.');
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
