/**
 * Compile-only checks for operationResource authoring (#50).
 * Run: `yarn workspace @concepta/rockets-core test:typetests`.
 */
import { z } from 'zod';

import { operationResource } from './zod-operation-resource';
import type { PathParams } from './zod-operation-resource';
import type { OperationContext } from '../domain/interfaces/operation-resource.interface';

type AssertEqual<T, U> = (<V>() => V extends T ? 1 : 2) extends <
  V,
>() => V extends U ? 1 : 2
  ? true
  : false;

type ExpectTrue<T extends true> = T;

type _PetsParams = ExpectTrue<
  AssertEqual<PathParams<'pets/:petId'>, { petId: string }>
>;
type _NestedParams = ExpectTrue<
  AssertEqual<
    PathParams<'orgs/:orgId/pets/:petId'>,
    { orgId: string; petId: string }
  >
>;
type _NoParams = ExpectTrue<AssertEqual<PathParams<'ops'>, {}>>;
type _WidenedParams = ExpectTrue<
  AssertEqual<PathParams<string>, Record<string, string>>
>;

export const typedTransfer = operationResource({
  path: 'pets/:petId',
  params: z.object({ petId: z.string().uuid() }),
  operations: (op) => ({
    transfer: op.write({
      input: z.object({ newOwnerId: z.string() }),
      output: z.object({ id: z.string() }),
      handler: (ctx) => {
        const petId: string = ctx.params.petId;
        const owner: string = ctx.input.newOwnerId;
        // @ts-expect-error — unknown path param
        const missing: string = ctx.params.missing;
        void petId;
        void owner;
        void missing;
        return { id: ctx.params.petId };
      },
    }),
  }),
});

type AuthoredHandler = (typeof typedTransfer.authored.transfer)['handler'];
type AuthoredFn = Extract<AuthoredHandler, (ctx: never) => unknown>;
type AuthoredCtx = Parameters<AuthoredFn>[0];
type _AuthoredInput = ExpectTrue<
  AssertEqual<AuthoredCtx['input'], { newOwnerId: string }>
>;
type _AuthoredParams = ExpectTrue<
  AssertEqual<AuthoredCtx['params'], Readonly<{ petId: string }>>
>;

operationResource({
  path: 'x',
  operations: (op) => ({
    bad: op.read({
      // @ts-expect-error — read builder only accepts GET
      method: 'POST',
      output: z.object({ ok: z.boolean() }),
      handler: () => ({ ok: true }),
    }),
  }),
});

operationResource({
  path: 'y',
  operations: (op) => ({
    bad: op.write({
      // @ts-expect-error — write builder rejects DELETE
      method: 'DELETE',
      output: false,
      handler: () => undefined,
    }),
  }),
});

operationResource({
  path: 'z',
  operations: (op) => ({
    // @ts-expect-error — output is required (schema or false)
    missing: op.read({
      handler: () => ({ ok: true }),
    }),
  }),
});

void typedTransfer;

// --- Base `params` schema + operation-path placeholders -------------------

type CtxParams<H> = Parameters<
  Extract<H, (ctx: never) => unknown>
>[0]['params'];

// Strict base: the base field keeps its schema output, the child
// placeholder is a required string.
export const strictBaseChild = operationResource({
  path: 'posts/:postId',
  params: z.strictObject({ postId: z.uuid() }),
  operations: (op) => ({
    note: op.read({
      path: 'notes/:noteId',
      output: false,
      handler: (ctx) => {
        // @ts-expect-error — undeclared placeholder
        void ctx.params.missing;
        return undefined;
      },
    }),
  }),
});
type _StrictBaseChild = ExpectTrue<
  AssertEqual<
    { [K in keyof StrictChildParams]: StrictChildParams[K] },
    { readonly postId: string; readonly noteId: string }
  >
>;
type StrictChildParams = CtxParams<
  (typeof strictBaseChild.authored.note)['handler']
>;

// Coerced / transformed base: the OUTPUT type reaches the handler.
export const coercedBase = operationResource({
  path: 'orgs/:orgId/teams/:teamId',
  params: z.strictObject({
    teamId: z.coerce.number().int(),
    orgId: z.uuid().brand<'OrgId'>(),
  }),
  operations: (op) => ({
    member: op.read({
      path: 'members/:memberId',
      output: false,
      handler: (ctx) => {
        const teamId: number = ctx.params.teamId;
        const orgId: string & z.$brand<'OrgId'> = ctx.params.orgId;
        const memberId: string = ctx.params.memberId;
        // @ts-expect-error — coerced to number, not a string any more
        const asString: string = ctx.params.teamId;
        void teamId;
        void orgId;
        void memberId;
        void asString;
        return undefined;
      },
    }),
  }),
});

// Loose / catchall base: its index signature must not swallow the child
// placeholder (it used to type `noteId` as `unknown`).
export const looseBase = operationResource({
  path: 'posts/:postId',
  params: z.looseObject({ postId: z.uuid() }),
  operations: (op) => ({
    note: op.read({
      path: 'notes/:noteId',
      output: false,
      handler: (ctx) => {
        const noteId: string = ctx.params.noteId;
        const postId: string = ctx.params.postId;
        void noteId;
        void postId;
        return undefined;
      },
    }),
  }),
});
type LooseChildParams = CtxParams<(typeof looseBase.authored.note)['handler']>;
type _LooseBaseChild = ExpectTrue<
  AssertEqual<
    { [K in keyof LooseChildParams]: LooseChildParams[K] },
    { readonly postId: string; readonly noteId: string }
  >
>;

// No schema at all: every placeholder is a required string.
export const noSchema = operationResource({
  path: 'posts',
  operations: (op) => ({
    publish: op.write({
      path: ':id/publish',
      output: false,
      handler: (ctx) => {
        const id: string = ctx.params.id;
        // @ts-expect-error — not a placeholder of this route
        void ctx.params.postId;
        void id;
        return undefined;
      },
    }),
  }),
});

// Provider class handlers are checked against the same params map.
class PublishHandler {
  handle(ctx: OperationContext<unknown, { readonly id: string }>): void {
    void ctx.params.id;
  }
}
class WrongParamHandler {
  handle(ctx: OperationContext<unknown, { readonly id: number }>): void {
    void ctx.params.id;
  }
}
class TypedNoteHandler {
  handle(
    ctx: OperationContext<
      unknown,
      { readonly postId: string; readonly noteId: string }
    >,
  ): void {
    void ctx.params.noteId;
  }
}

operationResource({
  path: 'posts',
  operations: (op) => ({
    publish: op.write({
      path: ':id/publish',
      output: false,
      handler: PublishHandler,
    }),
    viaUseClass: op.write({
      path: ':id/again',
      output: false,
      handler: { useClass: PublishHandler },
    }),
    wrong: op.write({
      path: ':id/wrong',
      output: false,
      // @ts-expect-error — the route's `id` is a string
      handler: WrongParamHandler,
    }),
  }),
});

operationResource({
  path: 'posts/:postId',
  params: z.strictObject({ postId: z.uuid() }),
  operations: (op) => ({
    note: op.read({
      path: 'notes/:noteId',
      output: false,
      handler: TypedNoteHandler,
    }),
  }),
});

// Suffix placeholders: both names are keys, and declared keys keep their
// schema output (no phantom `fileId.:ext`).
type _SuffixParams = ExpectTrue<
  AssertEqual<PathParams<'files/:fileId.:ext'>, { fileId: string; ext: string }>
>;
operationResource({
  path: 'files/:fileId.:ext',
  params: z.strictObject({ fileId: z.coerce.number(), ext: z.string() }),
  operations: (op) => ({
    show: op.read({
      path: '',
      output: false,
      handler: (ctx) => {
        const fileId: number = ctx.params.fileId;
        const ext: string = ctx.params.ext;
        // @ts-expect-error — no phantom key from the suffix
        void ctx.params['fileId.:ext'];
        void fileId;
        void ext;
        return undefined;
      },
    }),
  }),
});

// `$` is a name character, as in path-to-regexp.
type _DollarSuffix = ExpectTrue<
  AssertEqual<PathParams<'posts/:id$'>, { id$: string }>
>;
type _DollarPrefix = ExpectTrue<
  AssertEqual<PathParams<'posts/:$id'>, { $id: string }>
>;

// Unsupported template syntax types no generated params (runtime keeps
// the raw values on `ctx.request.params`).
type _OptionalGroup = ExpectTrue<
  AssertEqual<PathParams<'notes{/:noteId}'>, {}>
>;
type _Wildcard = ExpectTrue<AssertEqual<PathParams<'files/*path'>, {}>>;
type _NonAscii = ExpectTrue<AssertEqual<PathParams<'menu/:café'>, {}>>;

// An explicit catchall types undeclared placeholders with its output.
operationResource({
  path: 'posts/:postId',
  params: z.object({ postId: z.uuid() }).catchall(z.coerce.number()),
  operations: (op) => ({
    page: op.read({
      path: 'pages/:page',
      output: false,
      handler: (ctx) => {
        const page: number = ctx.params.page;
        const postId: string = ctx.params.postId;
        void page;
        void postId;
        return undefined;
      },
    }),
  }),
});

// Optional / defaulted base fields stay accepted (documented as required).
operationResource({
  path: 'posts/:postId',
  params: z.object({ postId: z.string().default('x') }),
  operations: (op) => ({
    note: op.read({
      path: 'notes/:noteId',
      output: false,
      handler: (ctx) => {
        const postId: string = ctx.params.postId;
        const noteId: string = ctx.params.noteId;
        void postId;
        void noteId;
        return undefined;
      },
    }),
  }),
});
