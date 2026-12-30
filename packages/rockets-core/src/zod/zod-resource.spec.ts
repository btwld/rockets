import { describe, it, expect } from 'vitest';
import type { PlainLiteralObject, Type } from '@nestjs/common';
import { z } from 'zod';
import type { SchemaEntityCompiler } from '../common';
import { OwnerScopeHook, OwnerStampHook } from '../index';
import { f } from './fields';
import { zodResource, zodSubResource } from './zod-resource';

/**
 * HIGH CWE-863: an owner-annotated schema must scope reads as well as
 * stamp writes. `zodResource` wires `OwnerScopeHook` alongside
 * `OwnerStampHook` unless the resource opts out via `ownerScope: false`.
 */
describe('zodResource owner-scope auto-wire (HIGH CWE-863)', () => {
  const compiler: SchemaEntityCompiler = {
    compileEntity: (_schema, options) => {
      class GeneratedEntity {}
      Object.defineProperty(GeneratedEntity, 'name', { value: options.name });
      return GeneratedEntity as Type<PlainLiteralObject>;
    },
  };

  const isStamp = (hook: Type): boolean =>
    hook.prototype instanceof OwnerStampHook;
  const isScope = (hook: Type): boolean =>
    hook.prototype instanceof OwnerScopeHook;

  const ownerSchema = z.object({
    id: f.pk(),
    userId: f.owner(),
    name: f.string(),
  });

  it('auto-wires OwnerScopeHook when f.owner() is present (opt-out, not opt-in)', () => {
    const resource = zodResource({
      name: 'Pet',
      schema: ownerSchema,
      entityCompiler: compiler,
      operations: ['list', 'create'],
    });

    const hooks = (resource.core.providers ?? []).filter(
      (p): p is Type => typeof p === 'function',
    );

    expect(hooks.some(isStamp)).toBe(true);
    expect(hooks.some(isScope)).toBe(true);
  });

  it('omits OwnerScopeHook when ownerScope is explicitly false', () => {
    const resource = zodResource({
      name: 'Pet',
      schema: ownerSchema,
      entityCompiler: compiler,
      operations: ['list', 'create'],
      ownerScope: false,
    });

    const hooks = (resource.core.providers ?? []).filter(
      (p): p is Type => typeof p === 'function',
    );

    expect(hooks.some(isStamp)).toBe(true);
    expect(hooks.some(isScope)).toBe(false);
  });
});

/**
 * Per-operation `input` / `output` (issue #57). The behavioural half is
 * pinned by `rockets-core-zod-operation-io.e2e-spec.ts`; these cover the
 * boot-time rejections, which exist so an override core cannot honour
 * fails loudly instead of being dropped on the wire.
 */
describe('zodResource per-operation input/output validation', () => {
  const compiler: SchemaEntityCompiler = {
    compileEntity: (_schema, options) => {
      class GeneratedEntity {}
      Object.defineProperty(GeneratedEntity, 'name', { value: options.name });
      return GeneratedEntity as Type<PlainLiteralObject>;
    },
  };

  const schema = z.object({
    id: f.pk(),
    name: f.string(),
    dateDeleted: f.deletedAt(),
  });

  const build =
    (operations: Parameters<typeof zodResource>[0]['operations']) => () =>
      zodResource({
        name: 'Pet',
        schema,
        entityCompiler: compiler,
        operations,
      });

  it('accepts input on create and output on read', () => {
    expect(
      build({
        read: { output: z.object({ id: z.uuid() }) },
        create: { input: z.object({ name: z.string() }) },
      }),
    ).not.toThrow();
  });

  it('rejects input on an operation with no request body', () => {
    expect(
      build({ list: { input: z.object({ name: z.string() }) } }),
    ).toThrowError(/has no request body/);
  });

  it('rejects input on read even though read has a path param', () => {
    expect(
      build({ read: { input: z.object({ name: z.string() }) } }),
    ).toThrowError(/Only create\/update\/replace/);
  });

  it('rejects output on a delete that answers 204', () => {
    expect(
      build({
        read: true,
        delete: { soft: true, output: z.object({ id: z.uuid() }) },
      }),
    ).toThrowError(/returnDeleted/);
  });

  it('accepts output on a soft delete that returns the deleted row', () => {
    expect(
      build({
        read: true,
        delete: {
          soft: true,
          returnDeleted: true,
          output: z.object({ id: z.uuid() }),
        },
      }),
    ).not.toThrow();
  });

  // Upstream `CrudDelete` sets `HttpStatus.OK` from `returnDeleted`
  // alone and the adapter returns the removed row on a hard delete too
  // (`crud-delete.decorator.js`, `crud.adapter.js`) — requiring
  // `soft: true` here would reject a config that works.
  it('accepts output on a HARD delete that returns the deleted row', () => {
    expect(
      build({
        read: true,
        delete: {
          returnDeleted: true,
          output: z.object({ id: z.uuid() }),
        },
      }),
    ).not.toThrow();
  });

  it('rejects output on a restore that answers 204', () => {
    expect(
      build({
        read: true,
        delete: { soft: true },
        restore: { output: z.object({ id: z.uuid() }) },
      }),
    ).toThrowError(/returnRestored/);
  });
});

/**
 * A derived write body is rebuilt from the schema's fields, so an
 * object-level `.refine` / `.superRefine` / `.check` on the resource
 * schema never reaches it (zod itself refuses `.omit()` / `.partial()`
 * on such a schema). The resource must declare each write body instead.
 */
describe('zodResource object-level checks need explicit write inputs', () => {
  const compiler: SchemaEntityCompiler = {
    compileEntity: (_schema, options) => {
      class GeneratedEntity {}
      Object.defineProperty(GeneratedEntity, 'name', { value: options.name });
      return GeneratedEntity as Type<PlainLiteralObject>;
    },
  };

  const endAfterStart = (v: { start: number; end: number }): boolean =>
    v.end > v.start;
  const booking = z
    .object({ id: f.pk(), start: f.int(), end: f.int() })
    .refine(endAfterStart, { path: ['end'] });
  const write = z
    .object({ start: f.int(), end: f.int() })
    .refine(endAfterStart, { path: ['end'] });

  const build =
    (operations: Parameters<typeof zodResource>[0]['operations']) => () =>
      zodResource({
        name: 'Booking',
        schema: booking,
        entityCompiler: compiler,
        operations,
      });

  it('rejects a derived create body', () => {
    expect(build(['list', 'create'])).toThrowError(
      '[zodResource] "Booking" schema has object-level checks ' +
        '(.refine / .superRefine / .check) that a derived request body ' +
        'would drop. Declare operations.<op>.input (or disable the ' +
        'operation) for: create.',
    );
  });

  it('names every derived write in the default operations', () => {
    expect(build(undefined)).toThrowError(/for: create, update\.$/);
  });

  it('names only the writes still left to derive', () => {
    expect(
      build({ create: { input: write }, update: true, replace: true }),
    ).toThrowError(/for: update, replace\.$/);
  });

  it('treats a null input from JavaScript as a derived write', () => {
    expect(
      // @ts-expect-error JavaScript callers can pass null instead of a schema.
      build({ create: { input: null } }),
    ).toThrowError(/"Booking" schema has object-level checks.*for: create\.$/);
  });

  it('accepts explicit inputs for every enabled write', () => {
    expect(
      build({
        list: true,
        read: true,
        create: { input: write, strictInput: true },
        update: { input: z.object({ end: f.int() }) },
        replace: { input: write },
      }),
    ).not.toThrow();
  });

  it('accepts a refined schema on read-only routes', () => {
    expect(build(['list', 'read', 'delete'])).not.toThrow();
  });

  it('accepts an unrefined schema with derived writes', () => {
    expect(() =>
      zodResource({
        name: 'Plain',
        schema: z.object({ id: f.pk(), start: f.int(), end: f.int() }),
        entityCompiler: compiler,
      }),
    ).not.toThrow();
  });

  it('applies to zodSubResource', () => {
    expect(() =>
      zodSubResource({
        name: 'Slot',
        schema: z
          .object({
            id: f.pk(),
            bookingId: f.string(),
            start: f.int(),
            end: f.int(),
          })
          .superRefine((v, ctx) => {
            if (v.end <= v.start)
              ctx.addIssue({ code: 'custom', message: 'end' });
          }),
        entityCompiler: compiler,
        parentKey: 'bookingId',
        segment: 'slots',
        operations: ['list', 'create'],
      }),
    ).toThrowError(/"Slot" schema has object-level checks.*for: create\.$/);
  });
});
