import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { compileOperationParamsSchema } from './path-params';

const UUID = '11111111-1111-4111-8111-111111111111';

describe('compileOperationParamsSchema', () => {
  it('returns undefined for a route with no placeholders', () => {
    expect(compileOperationParamsSchema('ops', undefined, 'ping', 'l')).toBe(
      undefined,
    );
  });

  it('returns the base schema untouched when it names every placeholder', () => {
    const base = z.strictObject({ petId: z.uuid() });
    expect(compileOperationParamsSchema('pets/:petId', base, '', 'l')).toBe(
      base,
    );
  });

  it('adds undeclared base and operation placeholders as required strings', async () => {
    const schema = compileOperationParamsSchema(
      'orgs/:orgId/teams/:teamId',
      z.strictObject({ orgId: z.uuid() }),
      'members/:memberId',
      'l',
    );
    const result = await schema?.['~standard'].validate({
      orgId: UUID,
      teamId: 't',
      memberId: 'm',
    });
    expect(result).toEqual({
      value: { orgId: UUID, teamId: 't', memberId: 'm' },
    });
  });

  it('rejects a placeholder repeated on the resource and operation path', () => {
    expect(() =>
      compileOperationParamsSchema('posts/:id', undefined, 'notes/:id', 'l'),
    ).toThrow(/":id" appears on both/);
  });

  it('rejects an optional or defaulted base field', () => {
    for (const field of [z.string().optional(), z.string().default('x')]) {
      expect(() =>
        compileOperationParamsSchema(
          'posts/:postId',
          z.object({ postId: field }),
          'notes/:noteId',
          'l',
        ),
      ).toThrow(/params\.postId is optional/);
    }
  });

  it('rejects a base field that is not a base placeholder', () => {
    expect(() =>
      compileOperationParamsSchema(
        'posts/:postId',
        z.object({ noteId: z.string() }),
        'notes/:noteId',
        'l',
      ),
    ).toThrow(/params\.noteId is not a :param on path "posts\/:postId"/);
  });
});
