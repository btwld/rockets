import { z } from 'zod';
import {
  defineEntity,
  defineResource,
  type OperationContext,
} from '../../index';

const draft = z.strictObject({ title: z.string() });
const task = defineEntity(draft.shape);
const model = {
  name: 'Task',
  entity: task.extend({ ownerId: z.string(), revision: z.int() }),
  owner: 'ownerId',
  output: task,
} as const;
const tasks = defineResource({
  ...model,
  operations: {
    list: true,
    create: { input: draft },
    preview: {
      method: 'POST',
      input: draft,
      output: draft,
      handler: ({ input }) => {
        // @ts-expect-error The owner is never part of this input.
        void input.ownerId;
        return { title: input.title };
      },
    },
  },
});

const owner: z.ZodString = tasks.entity.shape.ownerId;
const key: string = tasks.key;
void owner;
void key;
void tasks.output.pick({ title: true });
// @ts-expect-error The public projection hides the owner.
void tasks.output.shape.ownerId;

const projected = defineResource({
  ...model,
  output: z.preprocess((row) => row, task),
  operations: { read: true },
});
void projected.output.out.shape.title;
const pipe = task.pipe(task);
// @ts-expect-error An ordinary object pipe is not a record projection.
defineResource({ ...model, output: pipe, operations: { read: true } });

const board = z.object({ board: z.enum(['home', 'work']) });
const boards = defineResource({
  path: 'boards/:board',
  params: board,
  operations: {
    list: {
      method: 'GET',
      output: board,
      handler: ({ params }) => ({ board: params.board }),
    },
    edit: {
      method: 'PATCH',
      path: ':id',
      input: draft,
      output: draft,
      handler: ({ params, input }) => {
        // @ts-expect-error The second operation has its own input.
        void input.board;
        // @ts-expect-error Unknown path parameter.
        void params.name;
        const place: 'work' | 'home' = params.board;
        return { title: place + params.id + input.title };
      },
    },
  },
});
// @ts-expect-error Standalone actions register no repository.
void boards.key;

class WrongHandler {
  handle({ input }: OperationContext<{ title: string; extra: string }, {}>) {
    return { title: input.extra };
  }
}

// @ts-expect-error The owner must be a string column.
defineResource({ ...model, owner: 'revision', operations: { list: true } });
// @ts-expect-error A generated write requires a schema.
defineResource({ ...model, operations: { create: true } });
// @ts-expect-error Standalone groups have no generated operations.
defineResource({ path: 'docs', operations: { list: true } });
// @ts-expect-error An owned resource must enable a generated operation.
defineResource({
  ...model,
  operations: {
    ping: { method: 'GET', output: draft, handler: () => ({ title: 'x' }) },
  },
});
// @ts-expect-error The result must match this operation's output.
defineResource({
  path: 'docs',
  operations: {
    read: {
      method: 'GET',
      output: board,
      handler: () => ({ board: 'elsewhere' }),
    },
  },
});
// @ts-expect-error A class cannot require additional body fields.
defineResource({
  path: 'docs',
  operations: {
    post: {
      method: 'POST',
      input: draft,
      output: draft,
      handler: WrongHandler,
    },
  },
});
// @ts-expect-error The id is supplied by defineEntity.
defineEntity({ id: z.string() });

class TaskEntity {
  id!: string;
  ownerId!: string;
  title!: string;
}

const wrongColumn = {
  ...model,
  entity: TaskEntity,
  owner: 'missing',
  operations: { create: { input: draft } },
} as const;
// @ts-expect-error A variable with output cannot fall back to class CRUD.
defineResource(wrongColumn);

// Update and delete can require an If-Match version.
defineResource({
  ...model,
  operations: {
    update: { input: draft, requireVersion: true },
    delete: { requireVersion: true },
  },
});
defineResource({ ...model, operations: { delete: { requireVersion: false } } });
// @ts-expect-error Only update and delete read If-Match.
defineResource({ ...model, operations: { read: { requireVersion: true } } });
// @ts-expect-error A create has no version to check.
defineResource({
  ...model,
  operations: { create: { input: draft, requireVersion: true } },
});
// @ts-expect-error requireVersion is a boolean.
defineResource({ ...model, operations: { delete: { requireVersion: 'yes' } } });
// A shared variable skips excess property checks; create still refuses it.
const versionedCreate = { input: draft, requireVersion: true } as const;
// @ts-expect-error A create has no version to check.
defineResource({ ...model, operations: { create: versionedCreate } });
