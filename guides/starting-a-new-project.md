# Guide: starting a new project

Build a private Tasks API from an empty directory. Alice and Bob each
create a task and see only their own. You need no database server or
identity provider.

## 1. Install the dependencies

Use Node **22.22.0** and npm **10.9.4** for this walkthrough. Create an
empty directory and save this file as `package.json` inside it.

```json package.json
{
  "name": "tasks-api",
  "version": "0.0.0",
  "private": true,
  "scripts": {
    "build": "tsc -p tsconfig.json"
  },
  "dependencies": {
    "@concepta/nestjs-core": "8.0.0-alpha.12",
    "@concepta/nestjs-repository": "8.0.0-alpha.12",
    "@concepta/rockets-core": "0.1.0-alpha.3",
    "@concepta/rockets-repository-typeorm": "0.1.0-alpha.3",
    "@nestjs/common": "12.0.1",
    "@nestjs/config": "12.1.1",
    "@nestjs/core": "12.0.1",
    "@nestjs/cqrs": "12.0.0",
    "@nestjs/platform-express": "12.0.1",
    "@nestjs/swagger": "12.0.1",
    "@nestjs/typeorm": "12.0.1",
    "reflect-metadata": "0.2.2",
    "rxjs": "7.8.2",
    "sqlite3": "5.1.7",
    "typeorm": "0.3.31",
    "zod": "4.4.3"
  },
  "devDependencies": {
    "@types/node": "22.19.19",
    "typescript": "5.9.3"
  }
}
```

```bash
npm install
mkdir src
```

Keep the generated `package-lock.json`. These versions keep Nest and
Concepta on the same releases as Rockets. Two copies of Nest can give
the app and its modules different injection tokens. Nest loads
`@nestjs/platform-express` at startup even though no source file imports
it. The SQLite driver needs a native build toolchain if a prebuilt
binary is unavailable.

Save this as `tsconfig.json`. The decorator settings let Nest read
class metadata. NodeNext resolves the packages' exports.

```json tsconfig.json
{
  "compilerOptions": {
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "target": "ES2022",
    "strict": true,
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "outDir": "dist",
    "rootDir": "src",
    "types": ["node"]
  },
  "include": ["src/**/*"]
}
```

## 2. Describe a task

Save each TypeScript block at the path on its first line. The entity
defines what SQLite stores. Only the server can set `id` and `userId`.

```typescript
// src/task.ts
import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { z } from 'zod';
import { withOpenApi } from '@concepta/rockets-core';

@Entity('task')
export class TaskEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar', length: 200 }) title!: string;
  @Column({ type: 'boolean', default: false }) done!: boolean;
  @Column({ type: 'varchar' }) userId!: string;
}

const input = z.object({
  title: z.string().trim().min(1).max(200),
  done: z.boolean().optional(),
});

export const taskSchemas = {
  create: withOpenApi(input, 'TaskCreateDto'),
  update: withOpenApi(input.partial(), 'TaskUpdateDto'),
  response: withOpenApi(
    z.object({
      id: z.uuid(),
      title: z.string(),
      done: z.boolean(),
      userId: z.string(),
    }),
    'TaskResponseDto',
  ),
};
```

The create schema requires a title. The update schema accepts just
`done`. Wrapping each finished schema with `withOpenApi` gives it a
name in the API documentation.

## 3. Give Alice and Bob local identities

This adapter accepts two random bearer tokens for a local session. In a
deployed app, replace it with an [identity provider](jwks-oidc-adapter.md).

```typescript
// src/local-auth.ts
import { Injectable, UnauthorizedException } from '@nestjs/common';
import {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
  extractBearerToken,
} from '@concepta/rockets-core';

const { ALICE_TOKEN, BOB_TOKEN } = process.env;
if (!ALICE_TOKEN || !BOB_TOKEN || ALICE_TOKEN === BOB_TOKEN) {
  throw new Error('Set two distinct local tokens as shown in step 5.');
}
const users = new Map([
  [ALICE_TOKEN, 'alice'],
  [BOB_TOKEN, 'bob'],
]);

@Injectable()
export class LocalAuth implements AuthAdapterInterface {
  async authenticate(request: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(request);
    if (token === null) return { matched: false };
    const id = users.get(token);
    if (id) return { matched: true, user: { id, sub: id } };
    return { matched: true, error: new UnauthorizedException() };
  }
}
```

## 4. Register the resource

The guard requires a user on every task route. `OwnerStampHook` sets
`userId` from that user, and `OwnerScopeHook` restricts queries to their
rows. In-memory SQLite starts empty each time. Use migrations for a
database you keep.

```typescript
// src/app.module.ts
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import {
  AuthServerGuard,
  OwnerScopeHook,
  OwnerStampHook,
  RocketsCoreModule,
  defineAuthAdapter,
  defineResource,
} from '@concepta/rockets-core';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';
import { LocalAuth } from './local-auth';
import { TaskEntity, taskSchemas } from './task';

@Module({
  imports: [
    RocketsCoreModule.forRoot({
      auth: defineAuthAdapter(LocalAuth),
      repository: defineTypeOrmRepository({
        type: 'sqlite',
        database: ':memory:',
        synchronize: true,
      }),
      resources: [
        defineResource({
          entity: TaskEntity,
          dto: taskSchemas,
          hooks: [OwnerStampHook.for(TaskEntity), OwnerScopeHook.for(TaskEntity)],
        }),
      ],
    }),
  ],
  providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
})
export class AppModule {}
```

```typescript
// src/main.ts
import { NestFactory } from '@nestjs/core';
import { SwaggerUiService } from '@concepta/rockets-core';
import { AppModule } from './app.module';

export async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const docs = app.get(SwaggerUiService);
  docs.builder()
    .setTitle('Tasks API')
    .setDescription('Manage your own tasks.')
    .addBearerAuth()
    .addSecurityRequirements('bearer');
  docs.setup(app);
  await app.listen(Number(process.env.PORT || 3000), '127.0.0.1');
  console.log(`Tasks API listening on ${await app.getUrl()}`);
  return app;
}

if (require.main === module) void bootstrap();
```

## 5. Start the app and try both users

Use one Bash terminal with curl 7.82 or newer (for `--json`). These
commands keep both tokens in memory and start the app on loopback.

```bash
npm run build
alice=$(node -p 'crypto.randomUUID()')
bob=$(node -p 'crypto.randomUUID()')
ALICE_TOKEN="$alice" BOB_TOKEN="$bob" node dist/main.js &
server=$!
```

When the terminal prints `Tasks API listening on http://127.0.0.1:3000`, open
[Swagger UI](http://127.0.0.1:3000/api) or the
[OpenAPI document](http://127.0.0.1:3000/api-json).
In the same terminal, create a task as Alice. Save its generated id.

```bash
tasks=http://127.0.0.1:3000/tasks
as_alice() { curl -sS -H "Authorization: Bearer $alice" "$@"; }
as_bob() { curl -sS -H "Authorization: Bearer $bob" "$@"; }
curl -i "$tasks"                                # 401
as_alice -i --json '{}' "$tasks"                # 400
task=$(as_alice --json '{"title":"Write the first test","userId":"bob"}' "$tasks")
echo "$task"
id=$(node -p 'JSON.parse(process.argv[1]).id' "$task")
```

Expect a 201 response with `"userId":"alice"` and `"done":false`.
The server ignores the supplied owner. Bob cannot see the task even
if he knows its id.

```bash
as_alice -i "$tasks/$id"                        # 200
as_bob -i "$tasks"                              # 200, no rows
as_bob -i "$tasks/$id"                          # 404
```

Now create a task as Bob. Compare the two lists. Each should contain
exactly one task, with the same id and owner as that user's create
response.

```bash
as_bob -i --json '{"title":"Review the first test"}' "$tasks"  # 201
as_alice -i "$tasks"                            # only Alice's task
as_bob -i "$tasks"                              # only Bob's task
```

Finish and delete Alice's task, then stop the server.

```bash
as_alice -i -X PATCH --json '{"done":true}' "$tasks/$id"  # 200
as_alice -i -X DELETE "$tasks/$id"               # 204
as_alice -i "$tasks/$id"                        # 404
kill "$server"
unset alice bob
```

## 6. Next steps

| Next | Where |
| --- | --- |
| Tokens from your own provider | [JWKS / OIDC adapter](jwks-oidc-adapter.md) |
| Built-in signup, login, recovery, OTP | [`@concepta/rockets-auth`](https://www.npmjs.com/package/@concepta/rockets-auth) |
| Rows scoped per tenant | [Multi-tenant end to end](multi-tenant.md) |
| Admin sees everything, same route | [Unrestricted admin access](admin-unrestricted-access.md) |
| Database-enforced isolation | [Row-level security](row-level-security.md) |
| Every option, in reference form | [CONFIGURATION.md](https://github.com/btwld/rockets/blob/main/CONFIGURATION.md) |

From the Rockets repository, `yarn docs:check` tests the examples with
the workspace packages. `yarn docs:first-run` installs this guide in an
empty directory with npm and starts `node dist/main.js` on a free loopback
port. Both checks send the same 13 requests, including a check that each
user sees exactly their own task.
