import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  INestApplication,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiParam } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { withOpenApi } from '@concepta/nestjs-core';
import { z } from 'zod';
import request from 'supertest';

import type {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
} from '../domain/interfaces/auth-adapter.interface';
import type { OperationContext } from '../domain/interfaces/operation-resource.interface';
import { extractBearerToken } from '../infrastructure/auth/extract-bearer-token';
import { defineAuthAdapter } from '../infrastructure/auth/define-auth-adapter';
import { AuthServerGuard } from '../infrastructure/guards/auth-server.guard';
import { RocketsCoreExceptionsFilter } from '../infrastructure/filters/exceptions.filter';
import {
  detailedErrorSerializer,
  ROCKETS_ERROR_SERIALIZER_TOKEN,
} from '../infrastructure/filters/error-serializer';
import { defineResource } from '../infrastructure/resource/define-resource';
import { RocketsCoreModule } from '../rockets-core.module';
import { SwaggerUiService } from '../common/swagger-ui/swagger-ui.service';
import { operationResource } from '../zod/zod-operation-resource';

/**
 * Path parameters of a generated operation route: the resource `params`
 * schema validates the BASE placeholders, the operation path adds its own,
 * and the route validates and documents every placeholder exactly once.
 */
@Injectable()
class SimpleAuthProvider implements AuthAdapterInterface {
  async authenticate(request: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(request);
    if (token === null) return { matched: false };
    return { matched: true, error: new UnauthorizedException() };
  }
}

const POST_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const ORG_ID = '33333333-3333-4333-8333-333333333333';

/** Calls per handler, plus parse counters for once-only transforms. */
const calls: Record<string, number> = {};
const hit = (name: string): void => {
  calls[name] = (calls[name] ?? 0) + 1;
};
const counted = (name: string) =>
  z.string().transform((value) => {
    hit(name);
    return value;
  });

const kanbanCards = defineResource({
  path: 'kanban-cards',
  operations: {
    edit: {
      method: 'POST',
      path: ':id/edit',
      public: true,
      output: z.object({ id: z.string() }),
      handler: (ctx) => {
        hit('kanban.edit');
        const id: string = ctx.params.id;
        return { id };
      },
    },
  },
});

@Injectable()
class PublishPostHandler {
  handle(ctx: OperationContext<unknown, { readonly id: string }>): {
    id: string;
    published: boolean;
  } {
    hit('posts.publish');
    return { id: ctx.params.id, published: true };
  }
}

const posts = operationResource({
  path: 'posts',
  public: true,
  operations: (op) => ({
    publish: op.write({
      path: ':id/publish',
      output: z.object({ id: z.string(), published: z.boolean() }),
      handler: PublishPostHandler,
    }),
    archive: op.write({
      path: ':id/archive',
      output: z.object({ id: z.string() }),
      decorators: [ApiParam({ name: 'id', description: 'Post ID' })],
      handler: (ctx) => {
        hit('posts.archive');
        return { id: ctx.params.id };
      },
    }),
    // Outside the supported template grammar: no generated params, the
    // raw values reach the handler exactly as before.
    drafts: op.read({
      path: 'drafts{/:draftId}',
      output: z.object({ draftId: z.string().nullable() }),
      handler: (ctx) => ({
        draftId: ctx.request.params['draftId'] ?? null,
      }),
    }),
    menu: op.read({
      path: 'menu/:café',
      output: z.object({ item: z.string().nullable() }),
      handler: (ctx) => ({ item: ctx.request.params['café'] ?? null }),
    }),
  }),
});

const postNotes = operationResource({
  path: 'posts/:postId',
  public: true,
  params: z.strictObject({
    postId: z.uuid().transform(async (value) => {
      hit('postId.parse');
      return value;
    }),
  }),
  operations: (op) => ({
    note: op.read({
      path: 'notes/:noteId',
      output: z.object({
        postId: z.string(),
        noteId: counted('note.output'),
      }),
      handler: (ctx) => {
        hit('posts.note');
        const postId: string = ctx.params.postId;
        const noteId: string = ctx.params.noteId;
        return { postId, noteId };
      },
    }),
  }),
});

const sessions = operationResource({
  path: 'sessions/:sessionId',
  public: true,
  // The refinement only accepts its OWN keys: it must never see a child
  // placeholder such as `:noteId`.
  params: z.strictObject({ sessionId: z.uuid() }).refine(async (row) => {
    hit('session.refine');
    return Object.keys(row).length === 1;
  }),
  operations: (op) => ({
    show: op.read({
      path: '',
      output: z.object({ sessionId: z.string() }),
      handler: (ctx) => {
        hit('sessions.show');
        return { sessionId: ctx.params.sessionId };
      },
    }),
    note: op.read({
      path: 'notes/:noteId',
      output: z.object({ sessionId: z.string(), noteId: z.string() }),
      handler: (ctx) => {
        hit('sessions.note');
        return { sessionId: ctx.params.sessionId, noteId: ctx.params.noteId };
      },
    }),
    slow: op.read({
      path: 'notes/:noteId/slow',
      deadlineMs: 50,
      output: z.object({ noteId: z.string() }),
      handler: async (ctx) => {
        hit('sessions.slow');
        await new Promise((resolve) => setTimeout(resolve, 500));
        return { noteId: ctx.params.noteId };
      },
    }),
  }),
});

const teamMembers = operationResource({
  path: 'orgs/:orgId/teams/:teamId',
  public: true,
  params: z.strictObject({
    orgId: z.uuid(),
    teamId: z.coerce.number().int(),
  }),
  operations: (op) => ({
    member: op.read({
      path: 'members/:memberId',
      output: z.object({
        orgId: z.string(),
        teamId: z.number(),
        memberId: z.string(),
      }),
      handler: (ctx) => {
        hit('teams.member');
        const teamId: number = ctx.params.teamId;
        return {
          orgId: ctx.params.orgId,
          teamId,
          memberId: ctx.params.memberId,
        };
      },
    }),
  }),
});

const tags = operationResource({
  path: 'tags/:tagId',
  public: true,
  params: z.object({ tagId: z.uuid() }).catchall(
    z
      .string()
      .min(3)
      .transform((value) => {
        hit('tag.catchall');
        return value.toUpperCase();
      }),
  ),
  operations: (op) => ({
    child: op.read({
      path: 'children/:child',
      output: z.object({ tagId: z.string(), child: z.string() }),
      handler: (ctx) => {
        hit('tags.child');
        return { tagId: ctx.params.tagId, child: ctx.params.child };
      },
    }),
  }),
});

const files = operationResource({
  path: 'files/:fileId.:ext',
  public: true,
  params: z.strictObject({
    fileId: z.coerce.number().int(),
    ext: z.enum(['txt', 'md']),
  }),
  operations: (op) => ({
    show: op.read({
      path: '',
      output: z.object({ fileId: z.number(), ext: z.string() }),
      handler: (ctx) => ({ fileId: ctx.params.fileId, ext: ctx.params.ext }),
    }),
  }),
});

const boards = operationResource({
  path: 'boards/:boardId',
  public: true,
  // Resource-level: swagger records it on every route method.
  decorators: [ApiParam({ name: 'boardId', description: 'Board ID' })],
  params: z.object({ boardId: z.string().min(2).default('main') }),
  operations: (op) => ({
    column: op.read({
      path: 'columns/:columnId',
      output: z.object({ boardId: z.string(), columnId: z.string() }),
      handler: (ctx) => ({
        boardId: ctx.params.boardId,
        columnId: ctx.params.columnId,
      }),
    }),
  }),
});

const notes = operationResource({
  path: 'notes/:id',
  public: true,
  params: z.strictObject({ id: withOpenApi(z.uuid(), 'NoteId') }),
  operations: (op) => ({
    pin: op.write({
      path: 'pin',
      output: z.object({ id: z.string() }),
      decorators: [ApiParam({ name: 'id', description: 'Note ID' })],
      handler: (ctx) => ({ id: ctx.params.id }),
    }),
  }),
});

const labels = operationResource({
  path: 'labels/:labelId',
  public: true,
  params: z.object({ labelId: z.string() }).catchall(
    z.unknown().refine((value) => {
      hit('label.catchall');
      return typeof value === 'string' && value.length >= 3;
    }),
  ),
  operations: (op) => ({
    child: op.read({
      path: 'children/:child',
      output: z.object({ child: z.string() }),
      handler: (ctx) => ({ child: ctx.params.child }),
    }),
  }),
});

const dollarSuffix = operationResource({
  path: 'dollar-suffix/:id$',
  public: true,
  params: z.object({ id$: z.string().min(2) }),
  operations: (op) => ({
    show: op.read({
      path: '',
      output: z.object({ id: z.string() }),
      handler: (ctx) => ({ id: ctx.params.id$ }),
    }),
  }),
});

const dollarPrefix = operationResource({
  path: 'dollar-prefix/:$id',
  public: true,
  params: z.object({ $id: z.string().min(2) }),
  operations: (op) => ({
    show: op.read({
      path: '',
      output: z.object({ id: z.string() }),
      handler: (ctx) => ({ id: ctx.params.$id }),
    }),
  }),
});

interface PathParameter {
  readonly name?: string;
  readonly in?: string;
  readonly required?: boolean;
  readonly description?: string;
  readonly schema?: {
    readonly type?: string;
    readonly format?: string;
    readonly minLength?: number;
  };
}

describe('operation path params (base + operation placeholders)', () => {
  let app: INestApplication;
  let paths: Record<
    string,
    Record<string, { parameters?: readonly PathParameter[] }>
  >;

  const pathParams = (route: string, method: string): PathParameter[] =>
    (paths[route]?.[method]?.parameters ?? []).filter((p) => p.in === 'path');

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(SimpleAuthProvider),
          providers: [SimpleAuthProvider],
          resources: [
            kanbanCards,
            posts,
            postNotes,
            sessions,
            teamMembers,
            tags,
            files,
            boards,
            notes,
            labels,
            dollarSuffix,
            dollarPrefix,
          ],
          global: true,
        }),
      ],
      providers: [
        { provide: APP_GUARD, useClass: AuthServerGuard },
        { provide: APP_FILTER, useClass: RocketsCoreExceptionsFilter },
        {
          provide: ROCKETS_ERROR_SERIALIZER_TOKEN,
          useValue: detailedErrorSerializer,
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    paths = app.get(SwaggerUiService).createDocument(app).paths as typeof paths;
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    for (const key of Object.keys(calls)) delete calls[key];
  });

  describe('runtime', () => {
    it('passes a schema-less placeholder to a defineResource function handler', async () => {
      await request(app.getHttpServer())
        .post('/kanban-cards/card-7/edit')
        .expect(200)
        .expect({ id: 'card-7' });
      expect(calls['kanban.edit']).toBe(1);
    });

    it('passes a schema-less placeholder to a provider class handler', async () => {
      await request(app.getHttpServer())
        .post('/posts/post-9/publish')
        .expect(200)
        .expect({ id: 'post-9', published: true });
      expect(calls['posts.publish']).toBe(1);
    });

    it('accepts a child placeholder under a strict base params schema', async () => {
      await request(app.getHttpServer())
        .get(`/posts/${POST_ID}/notes/note-1`)
        .expect(200)
        .expect({ postId: POST_ID, noteId: 'note-1' });
      expect(calls['posts.note']).toBe(1);
      // The base field transform and the output schema each run once.
      expect(calls['postId.parse']).toBe(1);
      expect(calls['note.output']).toBe(1);
    });

    it('rejects an invalid strict base value before the handler runs', async () => {
      const res = await request(app.getHttpServer())
        .get('/posts/not-a-uuid/notes/note-1')
        .expect(400);
      expect(res.body.details).toEqual([
        expect.objectContaining({ path: ['postId'] }),
      ]);
      expect(calls['posts.note']).toBeUndefined();
    });

    it('serves a base-only action under a strict base schema', async () => {
      await request(app.getHttpServer())
        .get(`/sessions/${SESSION_ID}`)
        .expect(200)
        .expect({ sessionId: SESSION_ID });
      expect(calls['session.refine']).toBe(1);
      await request(app.getHttpServer()).get('/sessions/nope').expect(400);
      expect(calls['sessions.show']).toBe(1);
    });

    it('serves a child action under a strict, refined base schema', async () => {
      await request(app.getHttpServer())
        .get(`/sessions/${SESSION_ID}/notes/n-2`)
        .expect(200)
        .expect({ sessionId: SESSION_ID, noteId: 'n-2' });
      // Object-level base checks still run, exactly once.
      expect(calls['session.refine']).toBe(1);
      await request(app.getHttpServer())
        .get('/sessions/nope/notes/n-2')
        .expect(400);
      expect(calls['sessions.note']).toBe(1);
    });

    it('keeps the operation deadline on a parameterised child route', async () => {
      await request(app.getHttpServer())
        .get(`/sessions/${SESSION_ID}/notes/n-3/slow`)
        .expect(504);
      expect(calls['sessions.slow']).toBe(1);
    });

    it('validates and coerces a nested base, then adds the child placeholder', async () => {
      await request(app.getHttpServer())
        .get(`/orgs/${ORG_ID}/teams/42/members/m-1`)
        .expect(200)
        .expect({ orgId: ORG_ID, teamId: 42, memberId: 'm-1' });
      const res = await request(app.getHttpServer())
        .get(`/orgs/${ORG_ID}/teams/4.5/members/m-1`)
        .expect(400);
      expect(res.body.details).toEqual([
        expect.objectContaining({ path: ['teamId'] }),
      ]);
      expect(calls['teams.member']).toBe(1);
    });

    it('applies an explicit base catchall once to the child placeholder', async () => {
      await request(app.getHttpServer())
        .get(`/tags/${ORG_ID}/children/abc`)
        .expect(200)
        .expect({ tagId: ORG_ID, child: 'ABC' });
      expect(calls['tag.catchall']).toBe(1);
      const res = await request(app.getHttpServer())
        .get(`/tags/${ORG_ID}/children/ab`)
        .expect(400);
      expect(res.body.details).toEqual([
        expect.objectContaining({ path: ['child'] }),
      ]);
      expect(calls['tags.child']).toBe(1);
    });

    it('reads two placeholders from one segment (`:fileId.:ext`)', async () => {
      await request(app.getHttpServer())
        .get('/files/7.md')
        .expect(200)
        .expect({ fileId: 7, ext: 'md' });
      await request(app.getHttpServer()).get('/files/7.exe').expect(400);
    });

    it('keeps the raw runtime of unsupported template syntax', async () => {
      await request(app.getHttpServer())
        .get('/posts/drafts')
        .expect(200)
        .expect({ draftId: null });
      await request(app.getHttpServer())
        .get('/posts/drafts/d-1')
        .expect(200)
        .expect({ draftId: 'd-1' });
      await request(app.getHttpServer())
        .get('/posts/menu/latte')
        .expect(200)
        .expect({ item: 'latte' });
    });

    it('accepts a defaulted base field and still validates it', async () => {
      await request(app.getHttpServer())
        .get('/boards/b1/columns/c1')
        .expect(200)
        .expect({ boardId: 'b1', columnId: 'c1' });
      await request(app.getHttpServer())
        .get('/boards/b/columns/c1')
        .expect(400);
    });

    it('keeps a refined unknown catchall as the child validator', async () => {
      await request(app.getHttpServer())
        .get('/labels/l-1/children/x')
        .expect(400);
      await request(app.getHttpServer())
        .get('/labels/l-1/children/xyz')
        .expect(200)
        .expect({ child: 'xyz' });
      expect(calls['label.catchall']).toBe(2);
    });

    it('accepts `$` in placeholder names with matching declared params', async () => {
      await request(app.getHttpServer())
        .get('/dollar-suffix/ab')
        .expect(200)
        .expect({ id: 'ab' });
      await request(app.getHttpServer()).get('/dollar-suffix/a').expect(400);
      await request(app.getHttpServer())
        .get('/dollar-prefix/cd')
        .expect(200)
        .expect({ id: 'cd' });
    });

    it('validates a placeholder documented by an explicit @ApiParam', async () => {
      await request(app.getHttpServer())
        .post('/posts/p-1/archive')
        .expect(200)
        .expect({ id: 'p-1' });
      expect(calls['posts.archive']).toBe(1);
    });
  });

  describe('OpenAPI', () => {
    const cases: ReadonlyArray<
      readonly [string, string, Record<string, PathParameter['schema']>]
    > = [
      ['/kanban-cards/{id}/edit', 'post', { id: { type: 'string' } }],
      ['/posts/{id}/publish', 'post', { id: { type: 'string' } }],
      [
        '/posts/{postId}/notes/{noteId}',
        'get',
        {
          postId: { type: 'string', format: 'uuid' },
          noteId: { type: 'string' },
        },
      ],
      [
        '/sessions/{sessionId}',
        'get',
        { sessionId: { type: 'string', format: 'uuid' } },
      ],
      [
        '/sessions/{sessionId}/notes/{noteId}',
        'get',
        {
          sessionId: { type: 'string', format: 'uuid' },
          noteId: { type: 'string' },
        },
      ],
      [
        '/tags/{tagId}/children/{child}',
        'get',
        {
          tagId: { type: 'string', format: 'uuid' },
          child: { type: 'string', minLength: 3 },
        },
      ],
      [
        '/files/{fileId}.{ext}',
        'get',
        { fileId: { type: 'integer' }, ext: { type: 'string' } },
      ],
      [
        '/boards/{boardId}/columns/{columnId}',
        'get',
        {
          boardId: { type: 'string', minLength: 2 },
          columnId: { type: 'string' },
        },
      ],
      [
        '/orgs/{orgId}/teams/{teamId}/members/{memberId}',
        'get',
        {
          orgId: { type: 'string', format: 'uuid' },
          teamId: { type: 'integer' },
          memberId: { type: 'string' },
        },
      ],
    ];

    it.each(cases)(
      'documents %s with one required path parameter per placeholder',
      (route, method, expected) => {
        const params = pathParams(route, method);
        expect(params.map((p) => p.name).sort()).toEqual(
          Object.keys(expected).sort(),
        );
        for (const param of params) {
          expect(param.required).toBe(true);
          expect(param.schema).toMatchObject(expected[param.name ?? ''] ?? {});
        }
      },
    );

    it('keeps one entry with the explicit @ApiParam description', () => {
      const params = pathParams('/posts/{id}/archive', 'post');
      expect(params).toEqual([
        expect.objectContaining({
          name: 'id',
          description: 'Post ID',
          required: true,
          schema: expect.objectContaining({ type: 'string' }),
        }),
      ]);
    });

    it('inlines a named field schema into an explicit @ApiParam entry', () => {
      const params = pathParams('/notes/{id}/pin', 'post');
      expect(params).toEqual([
        expect.objectContaining({
          name: 'id',
          description: 'Note ID',
          required: true,
          schema: expect.objectContaining({ type: 'string', format: 'uuid' }),
        }),
      ]);
      expect(JSON.stringify(params)).not.toContain('$ref');
    });

    it('keeps a resource-level @ApiParam description as the single entry', () => {
      const params = pathParams('/boards/{boardId}/columns/{columnId}', 'get');
      expect(params.map((p) => p.name).sort()).toEqual(['boardId', 'columnId']);
      expect(params.find((p) => p.name === 'boardId')).toMatchObject({
        description: 'Board ID',
        required: true,
        schema: { type: 'string', minLength: 2 },
      });
    });

    it('generates no path parameters for unsupported template syntax', () => {
      const routes = Object.keys(paths).filter(
        (route) => route.includes('drafts') || route.includes('menu'),
      );
      expect(routes.length).toBeGreaterThan(0);
      for (const route of routes) {
        expect(pathParams(route, 'get')).toEqual([]);
      }
    });
  });
});
