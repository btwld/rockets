# @concepta/rockets-core

[![NPM](https://img.shields.io/npm/v/@concepta/rockets-core)](https://www.npmjs.com/package/@concepta/rockets-core)
[![NestJS](https://img.shields.io/badge/NestJS-12-ea2845?logo=nestjs&logoColor=white)](https://nestjs.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

> Configuration-driven composition layer: one options object → planner →
> upstream `@concepta/nestjs-*` modules registered as Nest imports.

**Status:** pre-1.0 preview, published on the `alpha` dist-tag at
`0.1.0-alpha.4`. Pin the exact
version in an application you deploy: breaking changes land between alphas,
and the tag moves.

---

## 1. Introduction

`@concepta/rockets-core` is the **planner and wiring layer** — not the
repository/CRUD/hook motor. It solves: _“I already use Concepta motors, but I
still hand-wire Nest modules, entity lists, and auth guards on every new
service.”_ The motor is `@concepta/nestjs-repository`, `@concepta/nestjs-crud`,
and `@concepta/nestjs-core` (hook resolution) — core depends on the first two
directly, takes `@concepta/nestjs-core` as a peer dependency your app
installs, and re-exports the symbols apps need (`InjectDynamicRepository`,
`RepositoryInterface`, `AuthUser`, `SwaggerUiModule`, …; the former
`@concepta/rockets-common` package was merged into core). Core owns:

- An auth contract (`AuthAdapterInterface`) and a global guard that runs
  adapters in a chain.
- A resource planner (`buildAppRegistrationPlan`) that turns a list of feature
  bundles into Nest imports, dynamic repository registrations, and CRUD /
  operation controllers.
- Reusable repository hooks for owner scoping, audit, and path-scoped
  sub-resources.
- A typed actor overlay so handlers can read the authenticated user without
  parameter drilling.
- A zod-first layer at `@concepta/rockets-core/zod` (`zodResource`,
  `operationResource`, …) for schema-driven CRUD and typed non-CRUD HTTP.
- Opt-in, vendor-neutral Standard Schema DTOs for hand-written Nest
  controllers.

### When to use this package

- You want full control over composition (no `/me` route, no global guard
  defaults) and will write a thin server module yourself.
- You are building another package (an adapter, a presentation layer) that needs
  the same contracts as `@concepta/rockets` and `@concepta/rockets-auth`.

### When NOT to use this package

- You want an external-auth server with `/me` and a global guard out of the box
  → use `@concepta/rockets`.
- You want a complete built-in auth system (signup, login, OTP, admin) → use
  `@concepta/rockets-auth`.

`@concepta/rockets` re-exports a curated application-facing subset of core;
advanced context overlays, low-level CRUD compatibility types, Swagger module
registration, and hook-construction utilities remain core-only.
`@concepta/rockets-auth` is a sibling identity bundle rather than a core
facade. Depend on core directly when you use one of those lower-level seams.

---

## 2. Get Started

### Install

```bash
yarn add @concepta/rockets-core@alpha \
  @concepta/nestjs-core@8.0.0-alpha.12 \
  @concepta/rockets-repository-typeorm@alpha typeorm @nestjs/typeorm sqlite3 \
  @nestjs/common @nestjs/core @nestjs/cqrs @nestjs/swagger zod jsonwebtoken
```

### Minimal working example

A bare app with one auth adapter and one CRUD resource. No HTTP controller code
— the controller is generated from `defineResource`.

```typescript
// src/auth/jwt.adapter.ts
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { verify } from 'jsonwebtoken';
import {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
  extractBearerToken,
} from '@concepta/rockets-core';

/**
 * Read once, at load: an unset secret is a misconfigured deployment, and
 * failing here beats answering 401 to every request in production.
 */
function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`${name} is not set — the JWT adapter cannot verify tokens.`);
  }
  return value;
}

const jwtSecret = requireEnv('JWT_SECRET');

@Injectable()
export class JwtAdapter implements AuthAdapterInterface {
  async authenticate(request: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(request);
    if (token === null) return { matched: false };
    try {
      const payload = verify(token, jwtSecret) as {
        sub: string;
        email?: string;
      };
      return {
        matched: true,
        user: { id: payload.sub, sub: payload.sub, email: payload.email },
      };
    } catch {
      return { matched: true, error: new UnauthorizedException() };
    }
  }
}
```

```typescript
// src/pet.entity.ts
import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import type { PetTagEntity } from './pet-tag.entity';

@Entity('pet')
export class PetEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 100 })
  name!: string;

  @Column({ type: 'varchar', length: 100 })
  species!: string;

  // Relation property, not a column: `subResources` keys are constrained
  // to `keyof PetEntity`, and the join itself lives on the child.
  tags?: PetTagEntity[];
}
```

```typescript
// src/pet.schemas.ts
import { z } from 'zod';
import { withOpenApi } from '@concepta/rockets-core';

/**
 * Every wire shape is a NAMED zod schema — the id is the OpenAPI component
 * name. Without a create/update schema the generated route has no validation
 * pipe, and Rockets refuses to boot rather than serve an unvalidated body.
 */
export const petCreateSchema = withOpenApi(
  z.object({ name: z.string().max(100), species: z.string().max(100) }),
  'PetCreateDto',
);

export const petUpdateSchema = withOpenApi(
  z.object({
    name: z.string().max(100).optional(),
    species: z.string().max(100).optional(),
  }),
  'PetUpdateDto',
);

export const petResponseSchema = withOpenApi(
  z.object({ id: z.uuid(), name: z.string(), species: z.string() }),
  'PetResponseDto',
);
```

```typescript
// src/pet-tag.entity.ts
import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** The foreign key lives on the child; the parent declares no column. */
@Entity('pet_tag')
export class PetTagEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 50 })
  label!: string;

  @Column({ type: 'uuid' })
  petId!: string;
}
```

```typescript
// src/pet-tag.schemas.ts
import { z } from 'zod';
import { withOpenApi } from '@concepta/rockets-core';

// `petId` is absent from the create body on purpose — the framework stamps
// it from the URL.
export const petTagCreateSchema = withOpenApi(
  z.object({ label: z.string().max(50) }),
  'PetTagCreateDto',
);

export const petTagResponseSchema = withOpenApi(
  z.object({ id: z.uuid(), label: z.string(), petId: z.uuid() }),
  'PetTagResponseDto',
);
```

```typescript
// src/app.module.ts
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import {
  RocketsCoreModule,
  AuthServerGuard,
  defineAuthAdapter,
  defineResource,
  defineSubResource,
} from '@concepta/rockets-core';
import { JwtAdapter } from './auth/jwt.adapter';
import { PetEntity } from './pet.entity';
import { PetTagEntity } from './pet-tag.entity';
import {
  petCreateSchema,
  petResponseSchema,
  petUpdateSchema,
} from './pet.schemas';
import { petTagCreateSchema, petTagResponseSchema } from './pet-tag.schemas';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';

@Module({
  imports: [
    RocketsCoreModule.forRoot({
      auth: defineAuthAdapter(JwtAdapter),
      repository: defineTypeOrmRepository({
        type: 'sqlite',
        database: ':memory:',
        synchronize: true,
      }),
      resources: [
        defineResource({
          entity: PetEntity,
          dto: {
            create: petCreateSchema,
            update: petUpdateSchema,
            response: petResponseSchema,
          },
          // Nested CRUD at /pets/:petId/tags. The key must be a property
          // of the parent entity; the URL param and the FK filter both
          // come from `parentKey`.
          subResources: {
            tags: defineSubResource<PetTagEntity>({
              key: 'petTag',
              entity: PetTagEntity,
              parentKey: 'petId',
              segment: 'tags',
              // This pet has no owner column, so the ownership guard is
              // off. Leave it on (default `'userId'`) when the parent
              // carries an owner.
              owner: false,
              dto: { response: petTagResponseSchema },
              operations: {
                list: {},
                read: {},
                create: { input: petTagCreateSchema },
                delete: {},
              },
            }),
          },
        }),
      ],
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
})
export class AppModule {}
```

Set the secret the adapter verifies with before starting the app — an
unset `JWT_SECRET` fails the boot with that message, by design:

```bash
JWT_SECRET=dev-secret yarn start
```

### What just happened

- `defineAuthAdapter(JwtAdapter)` registered and exported the adapter; core
  exposes the ordered chain on `AUTH_ADAPTERS_TOKEN` for `AuthServerGuard`.
- `repository: defineTypeOrmRepository(...)` is the only place that mentions
  TypeORM. The planner collects entities from `resources[]` and registers them.
- `defineResource({ entity: PetEntity })` produced `GET/POST/PATCH/DELETE /pets`
  with validation and Swagger schema. No controller was written.

`defineTypeOrmRepository` is owned by
`@concepta/rockets-repository-typeorm`; core remains storage-agnostic.

---

## 3. How-to Guides

### Put generated routes and actions on one resource

Import `defineResource` and `defineEntity` from `@concepta/rockets-core` or
the `@concepta/rockets` facade. Add the exported `tasks` to the module’s
`resources` array with the same auth and repository setup as above.

```typescript
// src/tasks.resource.ts
import { Injectable, NotFoundException } from '@nestjs/common';
import {
  defineEntity,
  defineResource,
  InjectDynamicRepository,
  Where,
  type OperationContext,
  type RepositoryInterface,
} from '@concepta/rockets-core';
import { z } from 'zod';

const title = z.string().trim().min(1).max(140);
const status = z.enum(['todo', 'doing', 'done']);
const Task = defineEntity({ title, status });
const Row = Task.extend({ ownerId: z.string() });
type TaskRow = z.output<typeof Row>;
const draft = z.strictObject({ title, status: z.literal('todo').default('todo') });

@Injectable()
export class CompleteTask {
  constructor(
    @InjectDynamicRepository('task')
    private readonly tasks: RepositoryInterface<TaskRow>,
  ) {}

  async handle({ params, context }: OperationContext<unknown, { id: string }>) {
    // `ctx: context` applies the owner scope and the transaction.
    const task = await this.tasks.findOne({
      where: Where.eq<TaskRow>('id', params.id),
      ctx: context,
    });
    // The item lookup already answered 404; a row deleted since lands here.
    if (!task) throw new NotFoundException();
    return this.tasks.update(task, { status: 'done' }, { ctx: context });
  }
}

export const tasks = defineResource({
  name: 'Task',
  entity: Row,
  owner: 'ownerId',
  output: Task,
  operations: {
    list: true,
    read: true,
    create: { input: draft },
  },
  actions: (op) => ({
    preview: op.write({
      input: draft,
      output: Task.pick({ title: true, status: true }),
      handler: ({ input }) => input,
    }),
    complete: op.write({
      path: ':id/complete',
      transactional: true,
      output: Task,
      handler: CompleteTask,
    }),
  }),
});
```

This creates `GET /tasks`, `GET /tasks/:id`, `POST /tasks`,
`POST /tasks/preview` and `POST /tasks/:id/complete`. The preview
receives the parsed draft and returns it without a write. Only declared
routes exist. `operations` enables generated routes: `list`, `read` and
`delete` take `true`; `create` and `update` take `{ input }`. Any other
key throws; custom routes go in `actions`. Keep at least one generated
operation in a record resource.

- **Storage**. `defineEntity` adds a generated UUID `id` and returns a Zod
  object. A plain `z.object` with `id: f.pk()` works too. The planner asks
  the selected repository for its `entityCompiler` at assembly time.
  `defineTypeOrmRepository` supplies one automatically. A per-resource
  `repository` takes precedence. An existing mapped class can replace the
  Zod row directly and needs no compiler. Either way the row is registered
  once, and the actions bind to the same entity.
- **Ownership**. Set `owner` to a persisted string field. Generated routes
  stamp and filter by the authenticated user. Set `owner: false` explicitly
  for shared rows. They still require authentication by default.
- **Wire contract**. Generated writes require a strict object that omits
  `id` and the owner column. The explicit `output` lists public fields, so
  the stored `ownerId` above stays off the wire, even from a strict output.
  For a Zod row, app assembly rejects an input field or required
  output field that the row does not store. A mapped class is not checked
  because decorators cannot prove that a field is unmapped. To derive a
  field, make the output a `z.preprocess` that receives the stored row.
  Rockets names the OpenAPI components, including `TaskResponseDto`,
  `TaskResponseDtoPaginatedDto` and `TaskCreateInputDto`. The
  `RecordResource` result retains `tasks.key`, `tasks.entity` and
  `tasks.output`.
- **Actions**. `actions` receives the `op` builders of
  [`operationResource`](#add-typed-non-crud-endpoints-operationresource):
  `op.read` (GET), `op.write` (POST by default; `method` selects PUT or
  PATCH), `op.delete` and `op.sse`, with the same `status`, `acl`,
  `transactional`, `deadlineMs` and `decorators` options; `status` is an
  integer from 200 to 299. Input comes from
  the query for GET and DELETE and the body otherwise. The key is the
  default path; `path` overrides it, and its `:params` type `ctx.params`.
  A handler is a function, an injectable class with `handle`, or
  `{ useClass: Handler }`; classes resolve through Nest DI and may inject
  `REQUEST`. Use `providers` and `imports` for their dependencies.
  Resource `tags`, `decorators` and `acl` apply to both controllers. The
  planner rejects overlapping routes, including a GET action that could
  match `GET /tasks/:id`.

#### What an action gets from the record, and what it does not

| Guarantee | Item action (`:id` first) | Collection action |
| --- | --- | --- |
| Row lookup before the handler: missing or another user's row → `404`, owned record without a user → `401` | Yes | No |
| Owner hooks on repository calls made with `ctx: context` | Yes | Yes |
| Resource `acl`, `tags`, `decorators` | Yes | Yes |
| Hooks listed in the action's `hooks` | Yes | Yes |
| CRUD `hooks`, operation overrides or other CRUD options | No | No |

- The lookup runs in a guard, before the handler and before
  `transactional: true` opens its transaction. It checks that the row
  exists and, when the record is owned, that the signed-in user owns it.
  It does not lock the row, and it does not replay action hooks. A row
  changed between the check and the handler is the handler's to handle.
- `ctx.context` is the request's app context — the same value a CQRS
  handler receives as `query.context`. Repository calls on this record's
  entity that forward it are scoped by the owner on `find`, `findOne`,
  `findAndCount` and `count`, and stamped on `create`, `update`,
  `replace`, `upsert` and `createMany`. A call without it, a call on
  another entity's repository and work outside the request (a job, a
  queue consumer) are not scoped. Forward it everywhere
  ([§8a](../../CONFIGURATION.md#8a-ctx-and-transactions--the-seam-you-must-not-miss-issue-60)).
- `public: true` on an action of an owned record throws at definition
  time: with no signed-in user there is nothing to scope the rows to.
- `hooks` on an action adds entity hooks for that action only, checked
  at boot like CRUD hooks. A hook already in `providers` (such as
  `{ provide: Hook, useFactory }`) or exported by an `imports` module is
  used as is. Nothing else from the generated routes is copied to
  actions.
- An item action is one whose path starts with `:id`; the parameter is
  documented like the generated item routes.

For actions alone, supply a path and omit the record options. A path
schema validates and types the base parameters. This group registers no
entity and needs no repository; it is `operationResource` under the
`defineResource` name.

```typescript
// src/boards.resource.ts
import { defineResource } from '@concepta/rockets-core';
import { z } from 'zod';

const board = z.enum(['work', 'home']);
export const boards = defineResource({
  path: 'boards/:board',
  params: z.object({ board }),
  actions: (op) => ({
    columns: op.read({
      output: z.object({ board, columns: z.array(z.string()) }),
      handler: ({ params }) => ({ board: params.board, columns: ['todo', 'done'] }),
    }),
  }),
});
```

#### Migrating an existing resource

Existing class-plus-`dto` definitions keep their defaults and return
`CrudResource`. To opt in, set `name`, `owner` and `output`, remove `dto`
and list every route to retain. Keep the class form for custom CRUD
hooks, sub-resources and advanced CRUD options.

Custom routes moved from `operations` to `actions` before this form was
released. Rewrite each object literal with the matching builder; the
key, path, input, output and handler stay as they were:

```ts
// before
operations: { list: true, preview: { method: 'POST', input, output, handler } },
// after
operations: { list: true },
actions: (op) => ({ preview: op.write({ input, output, handler }) }),
```

`method: 'GET'` becomes `op.read`, `'DELETE'` becomes `op.delete`, and
`'POST'`, `'PUT'` or `'PATCH'` becomes `op.write` (POST is its default).
An endpoint-only `defineResource({ path, operations })` becomes
`defineResource({ path, actions })`. An item action on an owned record
now answers `404` for another user's row instead of running the handler;
drop any ownership check the handler did by hand, or keep it as a second
layer.

For a record, the repository key lowercases the first letter of `name`.
A `ProjectTask` record uses `projectTask` and defaults to
`/project-tasks` with either a Zod row or a mapped class. A Zod row
appends `s` for its table (`projectTasks`). A class keeps its explicit
table mapping. If the class derives a different key, use
`@InjectDynamicRepository('projectTask')` and bind custom hooks with
`@EntityHook({ entity, entityKey: 'projectTask' })`.

**Upgrading a mapped record.** Check any store that defaults its physical
name to the repository key. For example, Firestore previously used
`legacyItem` for a `Task` backed by `LegacyItemEntity`. It now uses
`task`. No documents move automatically. To keep the old key and
collection, use `name: 'LegacyItem'` and set `path` explicitly if needed.
This also changes the generated schema names. To keep `name: 'Task'`,
migrate the documents and check the target collection before switching.
Changing `path` alone has no effect on storage.

The existing `zodResource` default table is `projecttasks`. To preserve a
deployed table, use a class already mapped to it or keep `zodResource`.
Changing the HTTP path leaves the table unchanged. Schema relations
resolve within the same plan and repository. Use an explicit class
target for an existing mapped entity.

### Add a non-CRUD feature (controller + service + entity)

Use `defineModuleResource` when a feature needs its own Nest wiring or a
junction table without auto-generated CRUD.

```typescript
import { defineModuleResource } from '@concepta/rockets-core';

export const billingFeature = defineModuleResource({
  entities: [InvoiceEntity],
  controllers: [BillingController],
  providers: [BillingService],
  exports: [BillingService], // only what other bundles inject
});
```

`RocketsCoreModule` is global, so anything in `exports` is visible app-wide.
Export the minimum to avoid name collisions across bundles.

### Add typed non-CRUD endpoints (`operationResource`)

For RPC-style routes without a hand-written controller, use
`operationResource` from `@concepta/rockets-core/zod` (or
`defineOperationResource` on the main entry with named schemas):

```typescript
import { operationResource } from '@concepta/rockets-core/zod';
import { z } from 'zod';

export const ops = operationResource({
  path: 'ops',
  public: true,
  operations: (op) => ({
    ping: op.read({
      path: '',
      output: z.object({ ok: z.boolean() }),
      handler: () => ({ ok: true }),
    }),
    shout: op.write({
      input: z.object({ text: z.string().min(1) }),
      output: z.object({ text: z.string() }),
      handler: ({ input }) => ({ text: input.text.toUpperCase() }),
    }),
  }),
});
```

`output` is required (schema or `false`). Path defaults to the operation key.
Optional resource-level `params` validates `:path` params. Full rules:
[CONFIGURATION.md §6a](https://github.com/btwld/rockets/blob/main/CONFIGURATION.md#6a-operationresource--typed-non-crud-endpoints-issue-43--50).
Class handlers may be passed directly or as `{ useClass: Handler }`; explicit
resource providers for the same token take precedence over auto-registration.

With an `input` declared, the request payload must be a plain JSON object —
an array, a scalar, or a `Buffer` returns `400` rather than being narrowed to
`{}`. A missing body is still `{}`, so a `POST` with no payload against an
all-optional `input` stays legal.

Planner collision checks only cover Rockets-owned structured routes. For a
real adapter audit after global prefix/versioning/manual controllers are
registered, call `validateRegisteredRoutes(app)` after `app.init()`.

Every operation also carries `ctx.signal: AbortSignal` — pass it to
whatever does the actual waiting (a `fetch`, a query) and it fires when
`deadlineMs` elapses (`504 Gateway Timeout`) or the client disconnects.
See
[CONFIGURATION.md §6f](https://github.com/btwld/rockets/blob/main/CONFIGURATION.md#6f-request-deadline-and-disconnect-signal-issue-78).

### Stream Server-Sent Events (`op.sse`)

`op.sse()` is the same resource, same auth/`public`/`acl`, same query
validation as any other operation — the handler just returns an
`Observable<MessageEvent>` instead of a JSON value, and there is no
`output` to declare:

```typescript
import { operationResource } from '@concepta/rockets-core/zod';
import { interval, map } from 'rxjs';
import type { Observable } from 'rxjs';
import type { MessageEvent } from '@nestjs/common';

export const notifications = operationResource({
  path: 'notifications',
  operations: (op) => ({
    stream: op.sse({
      handler: (): Observable<MessageEvent> =>
        // Every stream needs a teardown path. `interval` unsubscribes
        // its timer when the client disconnects; a hand-built
        // `new Observable(...)` must RETURN an unsubscribe function, or
        // the subscription outlives the connection.
        interval(1000).pipe(map((n) => ({ data: { tick: n } }))),
    }),
  }),
});
```

Guards, ACL and input validation run BEFORE the stream opens — a
rejected request looks like a normal JSON error response. The route is
GET-only and that is enforced at definition time, and a mid-stream
failure is masked the same way a 5xx JSON body is. Full rules (plus the
teardown-carrying long-form example, and why HTTP Range is a separate
follow-up): [CONFIGURATION.md
§6c](https://github.com/btwld/rockets/blob/main/CONFIGURATION.md#6c-opsse--server-sent-events-issue-52-v1).

Two more patterns build on `operationResource` without changing it:
background jobs (`JobDispatchServiceInterface` — dedupe, lease, at-least-once
delivery, a `202` + job id op with a worker claiming separately) and
idempotent writes / inbound webhooks (`IdempotencyStoreInterface` +
`createWebhookSignatureVerifier` / `verifyWebhookSignature`, the latter
reading `req.rawBody` off Nest's own `rawBody: true` app option). Scope the
idempotency key by the authenticated principal — the header value is
client-chosen, so a raw key leaks one user's stored response to another.
The store de-duplicates sequential retries; it is at-least-once, not
exactly-once, under a concurrent burst. Both:
[CONFIGURATION.md §6d/§6e](https://github.com/btwld/rockets/blob/main/CONFIGURATION.md#6d-background-job-dispatch-issue-53).

### Scope rows to the authenticated user

`OwnerStampHook` writes `userId` on create/update and rejects spoofing.
`OwnerScopeHook` filters list/read/update/delete by `userId`. Both default to a
`userId` column; pass a second argument to override.

```typescript
import { OwnerStampHook, OwnerScopeHook } from '@concepta/rockets-core';

defineResource({
  entity: PetEntity,
  hooks: [OwnerStampHook.for(PetEntity), OwnerScopeHook.for(PetEntity)],
});
```

The hooks run at the repository layer, so direct (non-HTTP) calls are scoped
too.

### Scope rows to a multi-tenant set (`TenantScopeHook`)

`OwnerScopeHook` compares a column to `actor.id` — one owner, one id.
`TenantScopeHook` is for the wider case: an actor who belongs to a
RESOLVED SET of tenants (a `resolve(actor)` callback you supply, e.g. a
shelter-membership lookup) and, critically, is **fail-closed**: no actor,
or a `resolve` that returns `[]`, both produce zero rows — never an
unfiltered query. It complements `acl` (issue #51): `acl` decides which
ACTIONS an actor may perform, this decides which ROWS.

```typescript
import { TenantScopeHook, TenantStampHook } from '@concepta/rockets-core';

const shelterScope = {
  tenantKey: 'shelterId' as const,
  resolve: (actor) => shelterIdsFor(actor), // [] when the actor owns none
};

defineResource({
  entity: PetEntity,
  hooks: [
    TenantScopeHook.for(PetEntity, shelterScope),
    TenantStampHook.for(PetEntity, shelterScope),
  ],
});
```

A row outside the resolved set 404s (not 403) — the query excludes it
entirely, so confirming it exists is never on the table.

**Wire both hooks.** `TenantScopeHook` rewrites `where` clauses only, so on
its own it does not stop a `POST`/`PATCH` writing another tenant's id into
the tenant column — a `PATCH` can move the actor's own row out of their
tenant. `TenantStampHook` enforces the same resolved set on every write channel —
`beforeCreate`, `beforeUpdate`, `beforeReplace`, `beforeUpsert` and
`beforeCreateMany` — rejecting (never silently rewriting) a value outside
it. `OwnerStampHook` does **not** cover this: it stamps `actor.id`,
which is not a tenant id.

**What the hook reaches.** `beforeFindAndCount`, `beforeFindOne`,
`beforeFind` and `beforeCount` — so `repository.find({ ctx })` and
`repository.count({ ctx })` are filtered like the generated list route,
**as long as the `ctx` you forward belongs to this entity's own
pipeline**: the context a hook on this entity receives, or the one a
custom handler for this entity is handed. Two calls are not reached, both
by design: one that omits `ctx` (every hook is disabled), and one made on
ANOTHER entity's repository from inside this hook — the hook list travels
with the context, so the other entity's hooks are not in it.

**There is a third, and it is the one that surprises people: hooks are an
HTTP-request control.** The hook list is attached by an interceptor that
reads `@UseHooks` off the controller handling the request. A cron job, a
queue consumer, a CLI command or anything that opens its own
`TransactionScope.run({}, …)` forwards a perfectly valid `ctx` that simply
carries no hooks — so it reads and writes unscoped and unstamped, with
nothing to see in a diff. Background work that touches a scoped entity has
to apply the filter itself, or go through the same handler the HTTP route
uses.

**What it does not check: foreign keys.** A scope hook filters the rows of
the entity it is bound to. It does not look at an id your body carries to
another entity. A `POST /appointments` with `{ "petId": "<someone
else's>" }` is an appointment the caller owns, pointing at a pet they do
not — the owner hooks see nothing wrong, because the appointment row IS
theirs. Validate the reference where you accept it, inside the same
transaction as the write so it cannot change in between:

```ts
const pet = await this.petRepo.findOne({
  where: Where.and(Where.eq('id', dto.petId), Where.eq('userId', actor.id)),
  ctx: context,
});
if (!pet) throw new NotFoundException(`Pet ${dto.petId} not found`);
```

`examples/sample-server`'s `AppointmentCreateHandler` is the worked
version. A sub-resource (`/pets/:petId/appointments`) does not need this —
there the FK comes from the URL and `PathScopeGuard` verifies the parent
is visible to the caller before the handler runs.

**Register the exceptions filter.** `TenantStampHook` rejects an
out-of-scope write with a `401`/`403`/`400`; without
`RocketsCoreExceptionsFilter` (an `APP_FILTER` provider or
`app.useGlobalFilters`) those rejections reach the client as `500`.

Full rules:
[CONFIGURATION.md §5b](https://github.com/btwld/rockets/blob/main/CONFIGURATION.md#5b-tenantscopehook--fail-closed-tenant-row-scoping-issue-69).

### Functional entity hooks (`defineHook`)

For validation, normalization, or uniqueness checks without a Nest `@Injectable`
class, use `defineHook`. It returns a hook token you pass in `hooks:` like the
built-ins:

```typescript
import { defineHook } from '@concepta/rockets-core';
import { PetEntity } from './pet.entity';

export const PetNameNormalizeHook = defineHook(PetEntity, {
  beforeCreate: (payload) => ({ ...payload, name: payload.name.trim() }),
  beforeUpdate: (payload) => ({ ...payload, name: payload.name.trim() }),
});
```

Lifecycle callbacks receive `(payload | options, ctx, tools)` where `tools.repo`
is the entity repository and `tools.actor` is the authenticated user. For
cross-service logic, author a class hook with `@EntityHook` instead.

#### What a hook's return value does

On the row-shaped lifecycles — `beforeCreate` / `afterCreate`, `beforeUpdate` /
`afterUpdate`, `beforeReplace` / `afterReplace`, `beforeUpsert` /
`afterUpsert`, `beforeDelete` / `afterDelete`, `beforeSoftDelete` /
`afterSoftDelete`, `beforeRestore` / `afterRestore` — the fields you return are
applied onto the row, and fields you leave out keep their incoming value. Both
styles below do the same thing, in a `defineHook` callback and in an
`@EntityHook` class alike:

```typescript
// return a new object — the returned fields win
beforeCreate: (payload) => ({ ...payload, name: payload.name.trim() }),

// or mutate in place
beforeCreate: (payload) => {
  payload.name = payload.name.trim();
  return payload;
},
```

The hook is the server's rule and the payload is client input, so the hook wins
on every field it names — that is what lets a hook sanitise a value the client
supplied. Returning a partial object is safe; it cannot drop a column. Note
that because the merge only _applies_ fields, a hook cannot remove one by
returning an object without it — `delete payload.secret` in place is how you
drop a column.

The option-shaped lifecycles (`beforeFind`, `beforeFindOne`,
`beforeFindAndCount`, `beforeCount`), plus `afterFindOne`, `afterFindAndCount`
and `afterCount`, use the returned value **as-is** with no merge — return the
whole options object or the whole result.

##### List channels cannot shrink a list

`afterFind` and `afterCreateMany` (and `beforeCreateMany`) are merged **by
position**, and the longer of the two lists wins. Returning fewer rows than you
received does not remove any — it duplicates:

```text
repository returned: [A, B, C]
hook returned:       [A, C]
what callers get:    [A, C, C]
```

Scope a list by adding the condition in `beforeFind` / `beforeFindAndCount`
(which is what `OwnerScopeHook` and `TenantScopeHook` do), never by filtering
afterwards. The generated CRUD list route reads through `findAndCount`, whose
`afterFindAndCount` channel replaces the whole `{ data, total }` result and is
therefore free of this limit.

### Mix two persistence adapters

The default adapter goes in `repository:`. Override per entity inside
`defineModuleResource` with a `RepositoryBootstrap` (same pattern as TypeORM):

```typescript
import { defineModuleResource } from '@concepta/rockets-core';
import { defineFirestoreRepository } from '@concepta/rockets-repository-firestore';

const firestoreRepository = defineFirestoreRepository();

defineModuleResource({
  entities: [
    {
      entity: AnalyticsEventEntity,
      repository: firestoreRepository,
      collection: 'analytics_events',
    },
  ],
});
```

The default bootstrap owns SQL entities; Firestore override entities get their
own `forRoot` / `forFeature` cycle. See
[sample-code-review](https://github.com/btwld/rockets/tree/main/examples/sample-code-review).

**Boot order (mixed store):** for each distinct `RepositoryBootstrap` in the
plan, core imports `bootstrap.forRoot(entities)` first, then one
`RepositoryModule.forFeature(entry)` import per adapter group. SQL connection
and Firestore Admin validation therefore run before repository tokens
materialise.

### Inject a dynamic repository

Pass the class when its derived key matches the registration
(`PetEntity` → `'pet'`). For a different record key or a namespaced
registration, pass the registered string instead.

```typescript
import { type PlainLiteralObject } from '@nestjs/common';
import {
  InjectDynamicRepository,
  RepositoryInterface,
  Where,
} from '@concepta/rockets-core';

@Injectable()
export class PetService {
  constructor(
    @InjectDynamicRepository(PetEntity)
    private readonly pets: RepositoryInterface<PetEntity>,
  ) {}

  // `ctx` is `PlainLiteralObject` — what the repository's `ctx` option
  // accepts. A `RocketsCrudContext` from a hook or a CQRS handler
  // satisfies it; so does the context `TransactionScope.run` hands back.
  byOwner(ownerId: string, ctx: PlainLiteralObject) {
    return this.pets.find({
      where: Where.eq<PetEntity>('userId', ownerId),
      // Always forward `ctx`. See below — omitting it is silent.
      ctx,
    });
  }
}
```

#### Always pass `ctx`

A repository call that omits `ctx` runs with **all entity hooks
disabled** and **outside the surrounding operation's transaction**.
Neither is a type error and neither shows up in a passing test — it is
the defect class behind issue #45.

Take the context from wherever you are: a hook's second argument (typed
`EntityHookContext`), `query.context` in a CQRS handler, or the `txCtx`
`TransactionScope.run` hands its callback. All three satisfy the
repository's `ctx?: PlainLiteralObject`. Never spread it into a new
object — it is an `AppContextHost` Proxy and spreading strips the overlay
accessors. `CONFIGURATION.md` §8a has the full seam, including what
`run()` does and does not guarantee, the nested-scope boundary, and an
audit `grep`.

### Read the authenticated user inside a handler

CRUD-generated controllers do not expose method signatures you can decorate. Use
`getActor(context)` inside command/query handlers.

```typescript
import { CommandHandler } from '@nestjs/cqrs';
import { getActor } from '@concepta/rockets-core';

@CommandHandler(CrudCreateCommand)
export class PetCreateHandler {
  execute(cmd: CrudCreateCommand) {
    const actor = getActor(cmd.context);
    // actor.id, actor.email, actor.userRoles
  }
}
```

### Mark a route as public

The global `AuthServerGuard` skips routes tagged with `@AuthPublic`.

```typescript
import { Controller, Get } from '@nestjs/common';
import { AuthPublic } from '@concepta/rockets-core';

@Controller('health')
export class HealthController {
  @Get()
  @AuthPublic()
  ok() {
    return { status: 'ok' };
  }
}
```

### Session-cookie routes and CSRF (issue #58)

`AuthPublic` (above) and `AuthSession` are the other two legs of a
ternary route policy: `public` (no auth), `internal` (the default — no
decorator, whatever adapter matches), `session` (`AuthSession()` —
cookie-authenticated AND CSRF-protected on state-changing requests).

```typescript
import { AuthSession, CsrfGuard, CSRF_GUARD_OPTIONS_TOKEN } from '@concepta/rockets-core';

@Controller('profile')
export class ProfileController {
  @Post()
  @AuthSession()
  update(@Body() dto: UpdateProfileDto) { … }
}

// app.module.ts
providers: [
  { provide: APP_GUARD, useClass: AuthServerGuard },
  { provide: APP_GUARD, useClass: CsrfGuard },
  {
    provide: CSRF_GUARD_OPTIONS_TOKEN,
    useValue: { secret: process.env.CSRF_SECRET!, sessionCookieName: '__session' },
  },
],
```

Register `CsrfGuard` AFTER `AuthServerGuard`. It checks every
state-changing request that a cookie authenticated — on any route — and
every write to an `AuthSession()` route, verifying the token against the
cookie that actually authenticated the request. It no-ops on everything
else: a bearer-only app sees no behavior change, and neither does a
bearer request carrying an unrelated cookie.

A custom cookie adapter participates by declaring
`static readonly usesCookieCredential = true` on its class and returning
`{ matched: true, user, cookie: { name, value } }` (or `cookie: null`
when another credential authenticated). That protection is mandatory:
with such an adapter in the `auth` chain, the boot fails unless the
built-in `CsrfGuard` runs globally after `AuthServerGuard`.
`routePolicy.requireCsrf` is the separate, opt-in audit of
`@AuthSession()` routes.

Two things to know before shipping it:

- **`secret` is validated at boot**: non-empty and at least 32
  characters (`MIN_CSRF_SECRET_LENGTH`). The `process.env.CSRF_SECRET!`
  above throws at startup if that variable is unset, which is the point
  — it used to reach production and fail on the first protected write.
- **`@AuthSession()` enforces nothing on its own.** The decorator is
  metadata; `CsrfGuard` is what reads it. To have the boot verify a CSRF
  guard actually exists for your session routes, declare
  `routePolicy: { requireCsrf: true }`.

Full pattern (cookie minting, token generation, the double-submit
design, `requireCsrf`):
[CONFIGURATION.md §7c](https://github.com/btwld/rockets/blob/main/CONFIGURATION.md#7c-session-cookie-auth-csrf-and-the-ternary-route-policy-issue-58).

### Free-form JSON columns

A settings blob, a flexible profile or a widget config has no fixed
shape. Declare it as what it is — a record — and tell the entity
compiler which column type stores it:

```typescript
const petSchema = baseEntity({
  name: f.string({ max: 100 }),
  profile: z
    .record(z.string(), z.unknown())
    .optional()
    .register(rocketsFieldMeta, { db: { column: { type: 'json' } }, dto: { response: true } }),
});
```

The request schema accepts any keys under `profile`, the row stores
them verbatim, and the response schema emits them because the field
opted in (`dto: { response: true }`). Nothing strips the blob on the
way in or out — the schema is the whole contract.

### Customise the error envelope

`RocketsCoreExceptionsFilter` replies with
`{ statusCode, errorCode, message, timestamp }`. To ship a different
shape, provide a serializer instead of forking the filter — the fork is
what used to cost apps the `context.originalError` unwrap chain, and
without that chain every hook `409` becomes a `500`.

```typescript
import {
  RocketsCoreExceptionsFilter,
  defaultErrorSerializer,
  type RocketsErrorContext,
  type RocketsErrorSerializerInterface,
} from '@concepta/rockets-core';

class TraceEnvelope implements RocketsErrorSerializerInterface {
  serialize(context: RocketsErrorContext) {
    // Extend the default rather than restating its keys.
    return { ...defaultErrorSerializer.serialize(context), traceId };
  }
}

app.useGlobalFilters(
  new RocketsCoreExceptionsFilter(httpAdapterHost, new TraceEnvelope()),
);
```

Registering the filter through Nest instead? Provide the token:

```typescript
providers: [
  { provide: APP_FILTER, useClass: RocketsCoreExceptionsFilter },
  { provide: ROCKETS_ERROR_SERIALIZER_TOKEN, useClass: TraceEnvelope },
]
```

The serializer decides the **body only**. The status code, the domain
exception → 4xx mapping and the unwrap chain stay in the filter, because
those are the parts apps kept getting wrong. `RocketsErrorContext` also
carries `originalException` — the exception as thrown, before unwrapping,
for correlation IDs and structured logs. Need more than the body? The
unwrap helpers are `protected`, so a subclass can reuse them.

Validation `400`s produced by Rockets carry structured `details` on the
serializer context — `path` as an ARRAY of segments (numeric for array
indexes), `message` verbatim, one entry per unrecognized strict key.
Every route produces them the same way: the per-route Standard Schema
pipe runs with `rocketsSchemaValidation`, whose exception factory
attaches the issues. Details ride the exception under a
symbol, never inside the response payload, so an app without the
Rockets filter sees the exact Nest body it always did. The default
envelope is unchanged; opt in with the exported
`detailedErrorSerializer`, or read `context.details` in your own.
`context.request` carries the request in the same typed shape operation
handlers receive (`headers` / `params` / `query` / `raw`) — treat `raw`
like `OperationRequest.raw`: an escape hatch, never something to
`JSON.stringify` (circular on Express). `headers` includes whatever the
client sent — `authorization` and `cookie` too — so never log or echo
the whole context from a serializer; read the specific fields you need.
Reach, stated plainly: this flows through `RocketsCoreExceptionsFilter`,
and reach is per APP, not per package — nothing is inherited by
composition. Every app registers the filter itself, whether by
`app.useGlobalFilters(...)` or an `APP_FILTER` provider, importing it
from `@concepta/rockets-core` or as `ExceptionsFilter` from
`@concepta/rockets`. Do that and the seam is yours, on core, server and
`@concepta/rockets-auth` alike; skip it and no Rockets package supplies
one for you.

Three helpers are exported for app code. `attachErrorDetails(exception,
details)` puts findings on YOUR exception (a hook rejecting a write, a
guard) so they flow to the serializer like Rockets' own — it no-ops on
an empty list and on a frozen exception, and never touches the response
payload. `readErrorDetails(exception)` is the validated read — a carried list
with ANY malformed entry is dropped as a whole, not partially laundered
into the typed contract. `standardSchemaIssuesToDetails(issues)`
converts Standard Schema issues into detail entries — the one to reach
for when supplying your own `exceptionFactory`. Opting the default body
in is one provider:

```typescript
{ provide: ROCKETS_ERROR_SERIALIZER_TOKEN, useValue: detailedErrorSerializer }
```

### Hand-written routes

Hand-written controllers run on the same engine as generated CRUD: Nest
12's native Standard Schema pipe per route, a named zod schema per body,
schema serialization for the response.

```typescript
import {
  Body, Controller, Post, SerializeOptions, StandardSchemaSerializerInterceptor,
  StandardSchemaValidationPipe, UseInterceptors, UsePipes,
} from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
import { rocketsSchemaValidation, withOpenApi } from '@concepta/rockets-core';
import { z } from 'zod';

const signupSchema = withOpenApi(
  z.object({ email: z.email(), password: z.string().min(8) }),
  'SignupDto',
);
const signupResponseSchema = withOpenApi(
  z.object({ id: z.uuid(), email: z.email() }),
  'SignupResponseDto',
);

@Controller('auth')
@UsePipes(new StandardSchemaValidationPipe(rocketsSchemaValidation))
@UseInterceptors(StandardSchemaSerializerInterceptor)
export class AuthController {
  @Post('signup')
  @SerializeOptions({ schema: signupResponseSchema })
  @ApiResponse({ status: 201, standardSchema: signupResponseSchema })
  signup(@Body({ schema: signupSchema }) body: z.output<typeof signupSchema>) {
    // ...
  }
}
```

The body parameter is typed with `z.output<typeof schema>` — never a
class — and `@Body({ schema })` is what both validates and documents it.
`rocketsSchemaValidation` makes the `400` carry structured `details`
like every other Rockets route. Never register a **global**
`StandardSchemaValidationPipe`: Rockets routes carry their own, a global
one would validate every body twice, and core refuses to boot with one.
Prefer `operationResource` for a JSON endpoint the generators can
express; hand-written routes are for surfaces they cannot produce yet
(streaming, file routes — #52, #86).

### Zod-first resources (`@concepta/rockets-core/zod`)

The zod-first resource layer ships as the subpath export
`@concepta/rockets-core/zod` (`zodResource`, `zodSubResource`,
`operationResource`, `bindZodResources`, the `f.*` field helpers,
`defineZodUserMetadata`, `rocketsFieldMeta`, `rocketsEntityMeta`). `zod` is a
dependency of core: every resource contract — `defineResource` DTOs
included — is a named zod schema. Use this subpath for automatic
projections derived from field metadata.

Entity generation is delegated to a `SchemaEntityCompiler`. The TypeORM
implementation lives at `@concepta/rockets-repository-typeorm/zod`. The
explicit `defineResource` form above uses the repository’s compiler.
For `zodResource` and `zodSubResource`, bind it once at startup.

```typescript
import { bindZodResources } from '@concepta/rockets-core/zod';
import { typeOrmZodEntityCompiler } from '@concepta/rockets-repository-typeorm/zod';

bindZodResources(typeOrmZodEntityCompiler);
```

See `examples/sample-server/src/zod-bindings.ts` for the canonical wiring.

#### Wire vs persistence typing

- **`WireRow<S>`** — what a client receives: the schema output after
  JSON encoding (`JsonEncoded<z.output<S>>`, so `Date` → ISO string).
  Use in client contracts and response assertions.
- **`SchemaPersistenceRow<S>`** — the row itself (`z.output<S>`:
  `Date` for `f.date()` / audit columns). Use in hooks, handlers,
  `@InjectDynamicRepository`.
- Generated entity classes are typed as
  `Type<SchemaPersistenceRow<S>>`, not the wire shape.

#### Field helpers (`f.*`)

| Helper | Use for |
|--------|---------|
| `f.pk()` | UUID primary key |
| `f.createdAt()` / `f.updatedAt()` / `f.deletedAt()` | Audit columns (`z.date()`) |
| `f.date()` | Writable datetime — ISO string in, `Date` in the row, `string/date-time` in OpenAPI. Also accepts a numeric timestamp or a `Date` (documented trade-off); `null`, booleans and anything else are a `400`, never the epoch |
| `f.version()` | Optimistic lock — see [If-Match](#if-match-optimistic-concurrency) |
| `f.owner()` | Owner stamp column |
| `f.fk(target, opts)` | FK + `manyToOne` / `oneToOne` |
| `f.hasMany(elementSchema, opts)` | `@OneToMany` inverse — **never** `z.array(z.unknown())` |
| `f.string` / `f.int` / `f.bool` / `f.enum` | Scalars |
| `f.compute(schema, fn)` | Response-only computed fields |

Eager `compileEntity` in `*.schema.ts` is only for import-cycle breaks
(`@EntityHook`, inverse `@OneToMany`). Default: let
`zodResource({ schema })` compile.

#### `If-Match` (optimistic concurrency)

An entity carrying `f.version()` gets a version column, and every
generated mutating route (`PATCH`, `PUT`, `DELETE`, `restore`) accepts an
optional `If-Match` header naming the version the client last read:

```http
PATCH /pets/2f1c…
If-Match: "3"
```

The version travels to the repository as `expectedVersion`, so a client
that read version 3 is refused with `409 Conflict`
(`OPTIMISTIC_LOCK_CONFLICT`) when someone else already wrote version 4 —
instead of silently overwriting it. `*` matches any version. A header
that is neither is a `400`, never a silently ignored precondition. Omit
the header and the route behaves exactly as before.

**The OpenAPI parameter is emitted on every mutating route, whether or
not the resource has a version column** — and on a resource WITHOUT
`f.version()` sending `If-Match` is a hard `400` ("has no version column;
If-Match cannot be honored"), not an ignored precondition. Treat the
documented parameter as available only where the schema declares
`f.version()`.

To make the header mandatory instead of optional, set `requireVersion` on
the operation:

```ts
operations: {
  update: { requireVersion: true },
}
```

A request with no `If-Match` is then `428 Precondition Required`
(`CRUD_PRECONDITION_REQUIRED`) rather than a blind write. `If-Match: *`
does not satisfy it — it names no version. Only `update`, `replace`,
`delete` and `restore` read a precondition; declaring `requireVersion` on
any other operation fails at definition time.

The generated OpenAPI still marks the header `required: false` even here
(upstream hardcodes it) — the `428` response is the only signal, so a
generated client must be told to send it. And `requireVersion` on a
schema without `f.version()` is a route nobody can call (428 without the
header, 400 with it); that combination is not caught at definition time.

#### Per-operation `input` / `output`

Each CRUD operation can override the request body and the response
projection with its own schema, exactly as the class path does with DTO
classes. Omit them and the operation keeps the schema-derived projection.

```ts
zodResource({
  name: 'Article',
  schema: articleSchema,
  operations: {
    // A thinner card projection for the collection route.
    list: { output: z.object({ id: z.uuid(), title: z.string() }) },
    read: true,
    // `slug` is derived server-side, so it is not part of this body.
    create: { input: z.object({ title: z.string(), body: z.string() }) },
  },
});
```

Rules worth knowing:

- An override **replaces** the projection; it is not merged with it. A
  field hidden by `dto: { response: false }` is exposed again if the
  override declares it — the same explicit opt-in the class path has.
- Generated components are named `<Name><Op>InputDto` /
  `<Name><Op>OutputDto`, and a `list` override gets a matching paginated
  wrapper automatically.
- `input` is rejected on operations with no request body, and `output`
  is rejected on `delete` / `restore` unless `returnDeleted` /
  `returnRestored` makes the route answer with a body. Both fail at
  definition time rather than being dropped silently on the wire.
  `returnDeleted` applies to a **hard** delete too — upstream sets the
  status from that flag alone, so `delete: { returnDeleted: true }` with
  an `output` is a valid shape without `soft: true`.
- `strictInput: true` rejects unknown **top-level** body keys with `400`
  (naming the keys) instead of silently stripping them (issue #79). It
  applies to whichever input schema is in effect — the derived
  projection or an `input` override. Nested objects still strip: zod's
  `.strict()` does not recurse. Server-owned fields the projection
  excludes (`id`, timestamps, `version`, owner columns) are _rejected_
  under strict, so a client cannot echo a fetched row back into
  `replace` — an owner-column spoof gets named instead of silently
  overwritten. The request-body component gains
  `additionalProperties: false` natively. On an override,
  `input: z.object({...}).strict()` is the equivalent spelling. Opt-in
  per operation — stripping stays the default. Only valid on
  `create` / `update` / `replace`.

#### Capability matrix (meta → layers)

| Meta flag | Entity compiler | DTO projection | E2E reference |
|-----------|-----------------|----------------|---------------|
| `db.pk` | `@PrimaryGeneratedColumn('uuid')` | update id | tag, pet |
| `db.createdAt` / `updatedAt` / `deletedAt` | audit decorators | create/update omit | auditableEntity |
| `db.unique` / `db.index` | column / class decorators | — | pet `uniqueRef` |
| `db.column` | raw TypeORM override | — | `zod-full-coverage` decimal/json |
| `rocketsEntityMeta.unique` / `indexes` | composite constraints | — | pet-tag, full-coverage |
| `relation.manyToOne` | FK + `@JoinColumn` | expose nested | zod-library author/book |
| `relation.hasMany` | `@OneToMany`, no column | expose array | full-coverage, pet |
| `relation.shape` | — | classic entity expose | pet vaccinations |
| `dto.create/update/response` | — | projection | zod-library |
| `compute` | skipped (no column) | response only | pet `tags` |
| `owner` | — | OwnerStampHook | pet |

Unsupported without `db.column`: arbitrary zod types (record, union, …).
Many-to-many: junction sub-resource + two FKs — no `@ManyToMany`.

#### Response exposure is opt-in (secrets are explicit)

The response DTO mirrors the project's classic idiom — class-level
`@Exclude()` + per-field `@Expose()` — derived from the schema:

| You write | On the wire? |
|---|---|
| `name: f.string()` | yes — every `f.*` helper registers `response: true` |
| `id: f.pk()`, `f.createdAt()`, … | yes — base-entity columns expose by default |
| `legacy: z.string()` (raw zod, no meta) | **no** — forgetting to annotate fails closed |
| `passwordHash: f.string({ dto: { response: false } })` | **never** — this is the `@Exclude()` equivalent, and it is mandatory for secrets |
| `userId: f.owner()` | yes — an opaque owner reference, like GitHub's `owner.id` or Stripe's `customer`; the UI needs a stable key to group by author |
| `userId: f.owner({ dto: { response: false } })` | **no** — opt out where the owner id has no business on the wire (typically `ownerScope: false` resources whose rows are visible to non-owners) |

There is deliberately **no name-based heuristic**: a column named
`apiKey` or `passwordHash` written with an `f.*` helper IS exposed until
you opt it out. Audit tip: `grep -rn "response: false" src/` lists every
hidden column in one command.

`f.compute` fields are response-only and are additionally stripped at
runtime to their declared shape — hidden or undeclared keys of embedded
rows never serialize.

#### Custom row scoping (group / dealer / tenant) — opt-in, never default

Owner scoping (`f.owner()` → rows filtered by `actor.id`) is the only
scoping the framework wires automatically. Anything richer — "dealer
users see every row of _their_ dealer", tenant columns, shared-access
rules — is deliberately **opt-in, written by the consumer**. The
pieces:

1. **Carry the group id on the actor.** Map it from the authenticated
   user with `actor.metadata` in the module options; what it returns
   becomes `Actor.metadata` (the designated free-form bag), typically
   from a token claim your auth adapter already put on the user:

   ```ts
   RocketsCoreModule.forRoot({
     // ...
     actor: { metadata: (user) => ({ dealerId: user.claims?.dealerId }) },
   });
   ```

   `RocketsModule.forRoot` accepts the same `actor` option. It fills the
   actor on HTTP requests only; a background job or CLI entry point that
   defines its own actor sets `metadata` there.
2. **Write a scope hook** (~20 lines). `ownerScope: false` turns the
   per-user filter off; your hook takes its place:

   ```ts
   @EntityHook({ entity: UserEntity })
   @Injectable()
   export class DealerScopeHook extends PassthroughEntityHookBase<PlainLiteralObject> {
     override async beforeFindAndCount(options, ctx?) {
       const dealerId = getActor(ctx)?.metadata?.dealerId;
       return withAndWhere(options, Where.eq('dealerId', dealerId));
     }
     // beforeFindOne likewise — read/update/delete route through it.
   }

   zodResource({
     name: 'User',
     schema: userSchema,      // declares the dealerId column
     ownerScope: false,       // off: per-user; on duty: per-dealer
     hooks: [DealerScopeHook],
   });
   ```

   Working references, both shipped in `examples/sample-server`:
   `reminder-owner-scope.hook.ts` (indirect ownership through a parent
   row) and `pet-owner-or-shared.hook.ts` (owner OR share-grant).
3. **Admin sees everything via a separate surface**, not a bypass:
   `/admin/users` behind an `AdminGuard`, backed by a service that
   injects the repository directly (no scope hook). See
   `examples/sample-server/src/admin/`. Hooks never learn about roles —
   the actor they receive is narrowed to `{ id, type, metadata }` on
   purpose, so authorization stays in guards.

A declarative version of this recipe (scope policies + ACL-possession
bypass) is under discussion:
<https://github.com/btwld/rockets/discussions/32>.

### Add role-based access control (opt-in `accessControl`)

ACL is opt-in. Pass the `accessControl` option (type
`RocketsAccessControlConfig`, exported from `@concepta/rockets-core`) and core
registers the upstream `AccessControlModule` from
`@concepta/nestjs-access-control` — including the guard and any `CanAccess`
query services. When the option is omitted, no ACL module, guard, or provider
is registered at all. Route decorators and interfaces are imported directly
from `@concepta/nestjs-access-control`:

```typescript
import { AccessControlReadOne } from '@concepta/nestjs-access-control';

RocketsCoreModule.forRoot({
  // ...auth, repository, resources
  accessControl: {
    service: new AcService(), // AccessControlServiceInterface
    settings: { rules: acRules },
    // optional: appGuard, appFilter, imports, queryServices (CanAccess)
  },
});

@Controller('pets')
class PetController {
  @Get(':id') @AccessControlReadOne('pet') read() {
    /* ... */
  }
}
```

Declarative `acl` grants require a global authorization guard. Setting
`accessControl.appGuard: false` therefore fails planning when a generated
resource produces grant metadata. Explicitly ungranted `acl: false`
operations remain valid. A separately registered replacement `APP_GUARD` is
supported: list its class in `routePolicy.aclGuards`. Planning accepts that
declaration, then the bootstrap audit verifies that a matching global guard
actually reaches the routes. A custom guard instance passed directly as
`accessControl.appGuard` is recognised automatically.

### Assert what every route enforces (`routePolicy`)

Declare what must be true of every HTTP route the application ends up
with. The check runs at bootstrap, so it covers **every** discovered
controller — generated CRUD, operation resources, module resources,
hand-built configs, and controllers owned by other packages such as
the `/me` controller (`buildMeController` in `@concepta/rockets`) or the
`rockets-server-auth` routes.

```typescript
RocketsCoreModule.forRoot({
  // ...
  accessControl: { settings: { rules: acRules } },
  routePolicy: {
    requireAuth: true,
    requireAcl: true,
    allow: ['GET /health'],
  },
});
```

A violation stops the boot and names every offending route at once:

```text
Rockets route policy rejected 2 routes:
  - [requireAcl] GET /invoices/summary: InvoiceController.summary carries no
    AccessControlGrant. Upstream returns true for a route with no grant
    metadata, so this route is authenticated but open. ...
```

| Rule | Default | Fails when |
| --- | --- | --- |
| `requireAuthGuard` | **on** | the app registers no guard recognised as authentication. Opt out with `{ requireAuthGuard: false }` |
| `requireAclGuard` | **on when grant metadata exists** | a route carries `AccessControlGrant`, but no recognised global authorization guard reads it |
| `requireAuth` | off | a route is `AuthPublic` |
| `requireAcl` | off | an authenticated route carries no `AccessControlGrant` |
| `requireAclQuery` | off | a granted route names no `CanAccess` service, so `own` possession widens to every row — declare it only once every resource's `acl` names a `query` service |

"Recognised" is deliberate: `AuthServerGuard` and upstream
`AccessControlGuard` count automatically for their respective boundaries.
Other authentication guards belong in `routePolicy.authGuards`; separately
registered authorization guards belong in `routePolicy.aclGuards`. The audit
refuses to infer capabilities from the mere presence of a global guard — a
throttler authorizes and authenticates nothing, while an authentication guard
does not enforce grant metadata merely because it is global.

Exemptions are explicit — `allow` takes route ids, `allowControllers`
takes classes (matched by identity, so a same-named class from another
package is not exempted with it) — because an exemption that silently
widens as routes are added is the failure this whole check exists to
remove. Two properties keep the list honest: an `allow` entry exempts
its route from EVERY declared rule, not just the one it was added for;
and, while at least one rule is declared, an entry matching no
discovered route fails the boot as `staleAllow`, so the list cannot rot
where it matters.

**Why bootstrap and not plan time.** `buildAppRegistrationPlan` already
rejects route collisions and ungranted operations, but it only sees what
it generates and it runs before controllers are built, so a hand-written
`AccessControlGrant` inside a bundle's `decorators: []` is invisible to
it. This closes that gap, and its own documentation says so.

**Reporting without enforcing extra rules.** `RouteAuditService` is always
registered and injectable. Omitting `routePolicy` still asserts
`requireAuthGuard` — an app with no recognised authentication guard fails
to boot. The rest of the rules stay opt-in. `audit()` still gives you the
full table for a CI artifact, and the always-on checks still run: a
`@Body/@Query/@Param({ schema })` parameter
that no `StandardSchemaValidationPipe` reaches fails the boot as
`requireSchemaPipe` (Nest installs no pipe for `schema`; the parameter
would be documented and unvalidated — exempt a route validated some other
way through `allowUnvalidatedSchema`, not `allow`), and a hand-written
`@SerializeOptions({ schema })` with an open object anywhere in it fails
as `requireClosedResponse`.

```typescript
const { routes, globalGuards, authGuards, aclGuards } =
  app.get(RouteAuditService).audit();
```

`authGuards` — not `globalGuards` — is what decides `guarded`; `aclGuards`
records which global guards can enforce grant metadata.

Route ids are `METHOD /controller/handler` paths. Global prefix and Nest
versioning are applied by the HTTP adapter after this runs, so ids stay
stable against those settings rather than matching the wire path. A
controller or handler declared with an array of paths produces one row
per combination.

Apps composed through `@concepta/rockets` pass the same option as
`RocketsModule.forRoot({ routePolicy })`. The `AuthServerGuard` that
module registers is recognised automatically, and an auth bootstrap that
swaps the global guard (`defineRocketsAuth` installs upstream
`JwtGuard`) contributes its guard class through the same composition —
no `authGuards` declaration needed for either. `authGuards` remains for
guards nothing declares: a hand-registered `APP_GUARD` class of your
own.

`allow` entries are staleness-checked only while at least one rule is
declared; a recognition-only policy polices nothing. Routes removed
conditionally (`disableController`) live in the same options object as
the policy — keep the two consistent per environment.

### Export a stable OpenAPI contract

**Core registers the module, not the UI.** Nothing is served until the app
calls `SwaggerUiService.setup(app)` in `main.ts`. The default path is `api`
(override with the `SWAGGER_UI_PATH` environment variable or
`swagger.settings.path`), so docs live at `/api` unless you say otherwise.

`SwaggerUiService.createDocument(app)` returns the exact OpenAPI document
`SwaggerUiService.setup(app)` mounts — `setup()` calls it internally, so the
two cannot drift. Use it to pin the wire contract as a committed artifact:

```typescript
const document = app.get(SwaggerUiService).createDocument(app);

// Per-call document options (e.g. `extraModels`) override the configured
// `settings.documentOptions`:
const document = app.get(SwaggerUiService).createDocument(app);
```

Do not rebuild the document from `builder().build()` by hand: only
`createDocument` installs the Rockets schema converter that turns every
named schema into a `$ref` (`components/schemas/<id>`). An app that
post-processes its document would pin something it never serves. Wrap
the real steps once in a `createOpenApiDocument(app)` helper and call it
from both `main.ts` and the contract spec.

Both example apps ship the reference version — an e2e spec that regenerates
or diffs `contract.json` against that document on every CI samples run.
`examples/sample-server` covers zod CRUD resources, zod sub-resources and
`operationResource` ops; `examples/sample-server-auth` covers the class-based
`defineResource` + built-in auth surface. See `CONFIGURATION.md` §6b for the
full pattern and the regeneration workflow.

### Rate-limit a route

`@RateLimit()` marks one route; `RateLimitGuard` enforces it. A route
without the decorator is never touched by the guard.

```typescript
import { APP_GUARD } from '@nestjs/core';
import {
  RateLimit,
  RateLimitGuard,
  RATE_LIMIT_STORE_TOKEN,
  InMemoryRateLimitStore,
} from '@concepta/rockets-core';

@Controller('reports')
class ReportsController {
  @Get()
  @RateLimit({ limit: 10, windowMs: 60_000 })
  list() {
    /* … */
  }
}

@Module({
  providers: [
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: RATE_LIMIT_STORE_TOKEN, useClass: InMemoryRateLimitStore },
  ],
})
class AppModule {}
```

`InMemoryRateLimitStore` is the reference adapter — correct for tests
and single-process apps, not for more than one instance (each process
would track its own count). A real multi-instance deployment needs a
shared backend behind `RateLimitStoreInterface`; see `CONFIGURATION.md`
§7c for a dynamic-repository store that never loses a concurrent
attempt, why the obvious read-increment-write counter row does, and the
limits of that shape — it needs a backend with monotonic generated ids,
its `COUNT` is O(rows in the window), and a route facing real hostile
volume wants Redis rather than your primary database. On over-limit the
guard rejects with `429` and `Retry-After`; on a store failure it fails
**closed** (`503`), never lets the request through unlimited.

Two things to get right when registering it:

- **Guard order.** Nest short-circuits on the first global guard that
  rejects, so a guard registered before `RateLimitGuard` hides traffic
  from it — an unauthenticated request to a protected route is rejected
  by the auth guard and consumes zero rate-limit budget. Register
  `RateLimitGuard` first if you want it to count every request. Public
  routes (login, signup, recovery), the usual target, are unaffected
  either way.
- **`request.ip` behind a proxy.** The default key is
  `ip:METHOD:route`. An app behind a reverse proxy must set
  `app.set('trust proxy', ['loopback', 'linklocal', 'uniquelocal'])`
  (or whatever matches its topology) in the host bootstrap, or all
  callers collapse into the proxy's single IP bucket. Rockets does not
  enable it automatically — trusting unverified forwarding headers lets
  clients spoof their address and evade the limit.

---

## 4. Reference

### Upstream engine

| Motor (`@concepta/nestjs-*`)                     | Import path                                    | What core does with it                                                                            |
| ------------------------------------------------ | ---------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `repository`                                     | `@concepta/rockets-core` (re-export)            | `buildAppRegistrationPlan` calls `repository.forRoot(entities)` and `forFeature` per resource row |
| `crud`                                           | `@concepta/rockets-core` (re-export)            | Each `defineResource` becomes a `CrudModule.forFeature` import                                    |
| `core`, `authentication`                         | `@concepta/rockets-core` (re-export)            | `CoreModule.forRoot` (hook resolution) in `createCoreImports`; swagger UI is core's own module    |
| `access-control`                                 | `@concepta/nestjs-access-control` (direct)     | Opt-in: the `accessControl` option registers `AccessControlModule`; omitted → no ACL wiring       |

Core **does not** fork upstream behaviour — it only expands `resources[]`,
`userMetadata`, and `auth` integrations into the module graph those packages
expect.

### `RocketsCoreModule.forRoot(options)`

| Option         | Type                                                 | Required  | Description                                                                                                                                                                                                                          |
| -------------- | ---------------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `auth`         | `AuthBootstrap` or array                             | optional† | Auth wiring from `defineFirebaseAuth()`, `defineRocketsAuth()`, or app-local helpers. Each entry supplies an `adapter` and optional `forRoot()`. `identity`/`contributes` are resolved only by `@concepta/rockets` (`createServer` / `RocketsModule`) — core rejects bootstraps that still carry them; pass `userMetadata`/`repository`/`resources` explicitly here instead. |
| `repository`   | `RepositoryModuleInterface` or `RepositoryBootstrap` | optional  | Default persistence adapter. A bootstrap owns both `forRoot(entities)` and `forFeature(entities)`.                                                                                                                                   |
| `userMetadata` | `RocketsUserMetadataConfig`                          | optional  | Entity + DTOs for the metadata table joined to external users.                                                                                                                                                                       |
| `resources`    | `ReadonlyArray<ResourceInput>`                       | optional  | Mix of `defineResource`, `defineModuleResource`, and manual `RocketsResourceConfig`.                                                                                                                                                 |
| `handlers`     | `{ upsertUserMetadata?, getUserMetadata? }`          | optional  | Override default metadata CQRS handlers.                                                                                                                                                                                             |
| `accessControl` | `RocketsAccessControlConfig`                        | optional  | Opt-in ACL: `{ service, settings: { rules }, appGuard?, appFilter?, imports?, queryServices? }` forwarded to upstream `AccessControlModule.forRoot`. Omitted → no ACL wiring.                                                        |
| `providers`    | `Provider[]`                                         | optional  | Extra providers registered on the module.                                                                                                                                                                                            |
| `global`       | `boolean` (default `true`)                           | optional  | Module is global — exports visible app-wide.                                                                                                                                                                                         |
| `swagger`      | `SwaggerUiOptionsInterface`                          | optional  | Swagger UI customization (`settings`, `documentBuilder`). Core always registers Swagger UI; this only tunes it.                                                                                                                      |

† `auth` is required at the presentation layer (e.g. `@concepta/rockets` always
needs an auth source). Core itself boots without it for tests.

### `AuthAdapterInterface`

```typescript
interface AuthAdapterInterface {
  authenticate(request: AuthRequest): Promise<AuthAttemptResult>;
}

type AuthAttemptResult =
  | { matched: false } // not this adapter's credential
  | { matched: true; user: AuthorizedUser } // recognised and validated
  | { matched: true; error: HttpException }; // recognised but rejected

interface AuthorizedUser {
  id: string;
  sub: string;
  email?: string;
  userRoles?: { role: { name: string } }[]; // shape required for RBAC
  claims?: Record<string, unknown>;
}
```

The guard iterates adapters in order. `{ matched: false }` → try next.
`{ matched: true; user }` → stop, attach user. `{ matched: true; error }` →
stop, throw.

### Helpers

| Symbol                                                  | Purpose                                                                |
| ------------------------------------------------------- | ---------------------------------------------------------------------- |
| `defineEntity(fields)`                                  | Extensible Zod row with a generated UUID primary key.                  |
| `defineResource(input)`                                 | Explicit CRUD and actions, standalone actions or class-based CRUD.     |
| `defineModuleResource(input)`                           | Non-CRUD bundle: entities + Nest module slice.                         |
| `defineSubResource(input)`                              | Nested resource (e.g. `/pets/:petId/tags`) with path-scope guard.      |
| `defineOperationResource(input)`                        | Typed non-CRUD endpoints with a generated controller (issue #43).      |
| `operationResource` + `op.read`/`op.write`/`op.delete`  | Zod-first builders for `defineOperationResource` (issue #50).          |
| `relation(target, prop, opts?)`                         | Type-safe cross-resource relation.                                     |
| `extractBearerToken(request)`                           | RFC 7235 Bearer parser for adapter implementations.                    |
| `getActor(ctx)`                                         | Read authenticated user from a CRUD context.                           |
| `getCrudContext(ctx)`                                   | Read the full CRUD context (request, params, …).                       |
| `OwnerStampHook.for(Entity, column?)`                   | Stamp `userId` on create/update.                                       |
| `defineHook(Entity, fns)`                               | Functional entity hook (lifecycle fns + `tools.repo` / `tools.actor`). |
| `OwnerScopeHook.for(Entity, column?)`                   | Filter list/read/update/delete by `userId`.                            |
| `AfterCreateReloadHook.for(Entity)`                     | Reload an entity after create (for eager relations).                   |
| `PathScopeHook.for(Entity, paramName, fkColumn)`        | Filter sub-resource by parent URL param.                               |
| `PathScopeGuard.for(paramName, parentKey, ownerColumn)` | Verify actor owns the parent.                                          |
| `AuthServerGuard`                                       | Bearer-token / multi-adapter guard. Opt-in via `APP_GUARD`.            |
| `@AuthPublic()`                                         | Decorator to skip the global guard on a route.                         |
| `AUTH_ADAPTERS_TOKEN`                                   | Inject the configured adapter chain.                                   |
| `@AuthSession()`                                        | Marks a route session-cookie authenticated + CSRF-protected (#58).     |
| `CsrfGuard`                                             | CSRF on cookie-authenticated + `@AuthSession()` writes (#58).          |
| `generateCsrfToken` / `verifyCsrfToken`                 | Signed double-submit CSRF token mint/verify (#58).                     |
| `parseCookies(header)` / `extractCookie(request, name)` | Parse the raw `Cookie` header; duplicates are first-wins (#58).        |

---

## Working examples

| Example                                                                    | Shows                                                                  |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [`examples/sample-server`](https://github.com/btwld/rockets/tree/main/examples/sample-server)                     | Classic and zod resources, hooks, sub-resources, operation resources.  |
| [`examples/sample-server-auth`](https://github.com/btwld/rockets/tree/main/examples/sample-server-auth)           | The same core under the built-in auth package, with access control.    |
| [`examples/sample-code-review`](https://github.com/btwld/rockets/tree/main/examples/sample-code-review)           | Full stack: API plus a web client generated from the schemas.          |

---

## Contributing to this package

Start with the
[root checklist](https://github.com/btwld/rockets/blob/main/README.md#final-review-checklist),
then verify the core
specific rules:

- Keep core policy-free. `OwnerScopeHook` scopes to an owner; `PathScopeGuard`
  verifies parent ownership. Role bypasses belong in app/auth policy code.
- Keep zod storage adapter-agnostic. Zod metadata describes schema intent;
  concrete entity generation stays behind `SchemaEntityCompiler`.
- Keep `zodResource({ owner })` as owner-column stamping/metadata only. Add
  read scoping explicitly with `OwnerScopeHook` or a custom hook.
- Register persistence through `repository` + `resources[]`; do not add
  feature-local `TypeOrmModule.forFeature()`.
- When changing public exports, confirm the symbol is real runtime surface and
  documented here.
- Run `yarn build`, `yarn typecheck:spec`, `yarn test`, `yarn test:e2e`, and
  `yarn lint:all` from the
  repository root.

---

## License

BSD-3-Clause
