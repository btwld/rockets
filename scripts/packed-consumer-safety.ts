import 'reflect-metadata';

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

@Injectable()
class TwoUserAuthAdapter implements AuthAdapterInterface {
  async authenticate(authRequest: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(authRequest);
    if (token === null) return { matched: false };
    if (token === 'u1' || token === 'u2') {
      return { matched: true, user: { id: token, sub: token } };
    }
    return { matched: true, error: new UnauthorizedException() };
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

function check(condition: boolean, message: string): void {
  if (!condition) throw new Error(`Packed safety check failed: ${message}`);
}

async function boot(
  core: () => ReturnType<typeof RocketsCoreModule.forRoot>,
  guards: Type<CanActivate>[],
): Promise<{ app: INestApplication; url: string }> {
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
  return { app, url: await app.getUrl() };
}

async function call(
  url: string,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: object,
): Promise<{ status: number; json: unknown }> {
  const response = await fetch(`${url}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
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

async function verifyAclGuardCannotBeSilentlyDisabled(): Promise<void> {
  const rules = new AccessControl();
  rules.grant('user').resource('note').readAny();

  let refusal: unknown;
  try {
    const { app } = await boot(
      aclCore({ settings: { rules }, appGuard: false, appFilter: false }),
      [AuthServerGuard],
    );
    await app.close();
  } catch (error) {
    refusal = error;
  }
  check(
    refusal instanceof Error &&
      /accessControl\.appGuard[\s\S]*routePolicy\.aclGuards/.test(
        refusal.message,
      ),
    `declared grants with appGuard: false and no replacement must fail the boot; got ${String(refusal)}`,
  );

  const { app, url } = await boot(
    aclCore(
      { settings: { rules }, appGuard: false, appFilter: false },
      { aclGuards: [ReplacementAclGuard] },
    ),
    [AuthServerGuard, ReplacementAclGuard],
  );
  try {
    const denied = await call(url, 'GET', '/acl-notes', {
      authorization: 'Bearer u1',
    });
    check(denied.status === 403, `replacement guard must deny; got ${denied.status}`);
    const allowed = await call(url, 'GET', '/acl-notes', {
      authorization: 'Bearer u1',
      'x-acl': 'allow',
    });
    check(allowed.status === 200, `replacement guard must allow; got ${allowed.status}`);
  } finally {
    await app.close();
  }
}

async function verifyFirestoreOwnerHooks(): Promise<void> {
  const { app, url } = await boot(
    () =>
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
      }),
    [AuthServerGuard],
  );
  const as = (token: string) => ({ authorization: `Bearer ${token}` });
  try {
    const mine = await call(url, 'POST', '/owned-notes', as('u1'), {
      body: 'mine',
      userId: 'u2',
    });
    check(mine.status === 201, `create must succeed; got ${mine.status}`);
    const mineBody = noteResponseSchema.parse(mine.json);
    check(mineBody.userId === 'u1', `create must stamp the actor; got ${mineBody.userId}`);

    const theirs = await call(url, 'POST', '/owned-notes', as('u2'), {
      body: 'theirs',
    });
    const theirsBody = noteResponseSchema.parse(theirs.json);
    check(theirsBody.userId === 'u2', 'second actor must own its note');

    const list = await call(url, 'GET', '/owned-notes', as('u1'));
    const ids = notePageSchema.parse(list.json).data.map((note) => note.id);
    check(
      ids.length === 1 && ids[0] === mineBody.id,
      `list must be scoped to the actor; got ${ids.join(', ')}`,
    );
    const foreignRead = await call(url, 'GET', `/owned-notes/${theirsBody.id}`, as('u1'));
    check(foreignRead.status === 404, `foreign read must 404; got ${foreignRead.status}`);

    const foreignUpdate = await call(
      url,
      'PATCH',
      `/owned-notes/${theirsBody.id}`,
      as('u1'),
      { body: 'stolen' },
    );
    check(foreignUpdate.status === 404, `foreign update must 404; got ${foreignUpdate.status}`);
    const unchanged = await call(url, 'GET', `/owned-notes/${theirsBody.id}`, as('u2'));
    check(
      noteResponseSchema.parse(unchanged.json).body === 'theirs',
      'foreign update must not change the row',
    );

    const updated = await call(url, 'PATCH', `/owned-notes/${mineBody.id}`, as('u1'), {
      body: 'updated',
      userId: 'u2',
    });
    const updatedBody = noteResponseSchema.parse(updated.json);
    check(
      updatedBody.body === 'updated' && updatedBody.userId === 'u1',
      `update must keep the actor stamp; got ${updatedBody.userId}`,
    );
  } finally {
    await app.close();
  }
}

async function main(): Promise<void> {
  await verifyAclGuardCannotBeSilentlyDisabled();
  await verifyFirestoreOwnerHooks();
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
