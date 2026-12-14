import { describe, expect, it } from 'vitest';
import { withOpenApi } from '@concepta/nestjs-core';
import { z } from 'zod';

import { compileOperationParams, parsePathTemplate } from './path-params';

const UUID = '11111111-1111-4111-8111-111111111111';

function compile(
  basePath: string,
  base: z.ZodObject | undefined,
  operationPath: string,
) {
  const params = compileOperationParams(basePath, base, operationPath, 'l');
  if (params === undefined) throw new Error('expected generated params');
  return params;
}

const openApi = (
  schema: ReturnType<ReturnType<typeof compile>['schema']>,
): Record<string, unknown> =>
  schema['~standard'].jsonSchema.input({ target: 'openapi-3.0' });

describe('parsePathTemplate', () => {
  it.each([
    ['ops', []],
    ['posts/:postId/notes/:noteId', ['postId', 'noteId']],
    ['files/:fileId.:ext', ['fileId', 'ext']],
    ['range/:from-:to', ['from', 'to']],
    [':id-:id', ['id', 'id']],
    ['$:a$b', ['a$b']],
  ])('reads %s', (path, names) => {
    expect(parsePathTemplate(path)).toEqual(names);
  });

  it.each([
    'notes{/:noteId}',
    'files/*path',
    'menu/:café',
    'q/:"quoted"',
    'a/:1',
    'a/:b:c',
  ])('treats %s as outside the supported grammar', (path) => {
    expect(parsePathTemplate(path)).toBeUndefined();
  });
});

describe('compileOperationParams', () => {
  it('keeps the legacy slot for a route with no placeholders', () => {
    expect(compileOperationParams('ops', undefined, 'ping', 'l')).toBe(
      undefined,
    );
  });

  it('keeps the legacy slot for unsupported template syntax', () => {
    const base = z.strictObject({ postId: z.uuid() });
    expect(
      compileOperationParams('posts/:postId', base, 'notes{/:noteId}', 'l'),
    ).toBeUndefined();
    expect(
      compileOperationParams('menu/:café', undefined, '', 'l'),
    ).toBeUndefined();
  });

  it('rejects a placeholder repeated across or within paths', () => {
    expect(() =>
      compileOperationParams('posts/:id', undefined, 'notes/:id', 'l'),
    ).toThrow(/":id" appears more than once/);
    expect(() =>
      compileOperationParams('range/:id-:id', undefined, '', 'l'),
    ).toThrow(/":id" appears more than once/);
  });

  it('runs the base schema on its own keys only, once, async-first', async () => {
    let transforms = 0;
    let refines = 0;
    const base = z
      .strictObject({
        postId: z.string().transform(async (value) => {
          transforms += 1;
          return value.toUpperCase();
        }),
      })
      .refine(async (row) => {
        refines += 1;
        return Object.keys(row).length === 1;
      });
    const schema = compile('posts/:postId', base, 'notes/:noteId').schema(
      new Set(),
    );
    const result = await schema['~standard'].validate({
      postId: 'p',
      noteId: 'n',
    });
    expect(result).toEqual({ value: { postId: 'P', noteId: 'n' } });
    expect(transforms).toBe(1);
    expect(refines).toBe(1);
  });

  it('reports base and placeholder issues together', async () => {
    const schema = compile(
      'orgs/:orgId/teams/:teamId',
      z.strictObject({ orgId: z.uuid() }),
      'members/:memberId',
    ).schema(new Set());
    const result = await schema['~standard'].validate({ orgId: 'x' });
    expect(result.issues?.map((issue) => issue.path)).toEqual([
      ['orgId'],
      ['teamId'],
      ['memberId'],
    ]);
  });

  it('applies an explicit base catchall once to undeclared placeholders', async () => {
    let calls = 0;
    const base = z.object({ postId: z.uuid() }).catchall(
      z
        .string()
        .min(3)
        .transform((value) => {
          calls += 1;
          return value.toUpperCase();
        }),
    );
    const schema = compile('posts/:postId', base, 'tags/:tag').schema(
      new Set(),
    );
    await expect(
      schema['~standard'].validate({ postId: UUID, tag: 'abc' }),
    ).resolves.toEqual({ value: { postId: UUID, tag: 'ABC' } });
    expect(calls).toBe(1);
    const short = await schema['~standard'].validate({
      postId: UUID,
      tag: 'ab',
    });
    expect(short.issues?.map((issue) => issue.path)).toEqual([['tag']]);
  });

  it('keeps a refined unknown catchall instead of a plain string', async () => {
    const base = z
      .object({ postId: z.string() })
      .catchall(
        z
          .unknown()
          .refine((value) => typeof value === 'string' && value.length >= 3),
      );
    const schema = compile('posts/:postId', base, 'tags/:tag').schema(
      new Set(),
    );
    const short = await schema['~standard'].validate({ postId: 'p', tag: 'x' });
    expect(short.issues?.map((issue) => issue.path)).toEqual([['tag']]);
    await expect(
      schema['~standard'].validate({ postId: 'p', tag: 'xyz' }),
    ).resolves.toEqual({ value: { postId: 'p', tag: 'xyz' } });
  });

  it('describes a named field without dangling local references', () => {
    const params = compile(
      'notes/:id',
      z.strictObject({ id: withOpenApi(z.uuid(), 'NoteId') }),
      'pin',
    );
    const described = params.describe('id');
    expect(described).toMatchObject({ type: 'string', format: 'uuid' });
    expect(JSON.stringify(described)).not.toContain('$ref');
  });

  it('describes nothing for a recursive named field rather than a dangling $ref', () => {
    interface Tree {
      readonly children: readonly Tree[];
    }
    const tree: z.ZodType<Tree> = withOpenApi(
      z.object({
        get children() {
          return z.array(tree);
        },
      }),
      'Tree',
    );
    const params = compile('trees/:tree', z.object({ tree }), '');
    expect(params.describe('tree')).toBeUndefined();
  });

  it('accepts optional and defaulted base fields but documents them required', async () => {
    const schema = compile(
      'posts/:postId',
      z.object({ postId: z.string().default('main') }),
      'notes/:noteId',
    ).schema(new Set());
    await expect(
      schema['~standard'].validate({ postId: 'p', noteId: 'n' }),
    ).resolves.toEqual({ value: { postId: 'p', noteId: 'n' } });
    expect(openApi(schema).required).toEqual(['postId', 'noteId']);
  });

  it('leaves placeholders documented elsewhere out of the generated docs only', async () => {
    const params = compile(
      'posts/:postId',
      z.object({ postId: z.uuid() }),
      ':id/publish',
    );
    const schema = params.schema(new Set(['id']));
    expect(Object.keys(openApi(schema).properties ?? {})).toEqual(['postId']);
    const result = await schema['~standard'].validate({ postId: 'bad' });
    expect(result.issues?.map((issue) => issue.path)).toEqual([
      ['postId'],
      ['id'],
    ]);
    expect(params.describe('postId')).toMatchObject({
      type: 'string',
      format: 'uuid',
    });
  });
});
