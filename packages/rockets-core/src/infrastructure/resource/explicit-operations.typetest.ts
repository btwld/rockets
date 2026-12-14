import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  defineEntity,
  defineOperationResource,
  defineResource,
  type OperationContext,
} from '../../index';
import { EntityHook, PassthroughEntityHookBase } from '../hooks/entity-hook';

const draft = z.strictObject({ title: z.string() });
const task = defineEntity(draft.shape);
const model = {
  name: 'Task',
  entity: task.extend({ ownerId: z.string(), revision: z.int() }),
  owner: 'ownerId',
  output: task,
} as const;
type TaskRow = z.output<typeof model.entity>;

@EntityHook()
@Injectable()
class TaskHook extends PassthroughEntityHookBase<TaskRow> {}

@EntityHook()
@Injectable()
class OtherHook extends PassthroughEntityHookBase<{
  id: string;
  size: number;
}> {}

const tasks = defineResource({
  ...model,
  operations: { list: true, create: { input: draft } },
  actions: (op) => ({
    preview: op.write({
      input: draft,
      output: draft,
      handler: ({ input, context }) => {
        // @ts-expect-error The owner is never part of this input.
        void input.ownerId;
        void context.supports;
        return { title: input.title };
      },
    }),
    grade: op.write({
      path: ':id/grade',
      input: draft,
      output: draft,
      hooks: [TaskHook],
      handler: ({ params, input }) => {
        const id: string = params.id;
        // @ts-expect-error Only :id is a path parameter.
        void params.board;
        return { title: id + input.title };
      },
    }),
  }),
});

const owner: z.ZodString = tasks.entity.shape.ownerId;
const key: string = tasks.key;
void owner;
void key;
void tasks.output.pick({ title: true });
// @ts-expect-error The public projection hides the owner.
void tasks.output.shape.ownerId;

defineResource({
  ...model,
  operations: { read: true },
  actions: (op) => ({
    other: op.read({
      output: draft,
      // @ts-expect-error Hooks are typed to the stored row.
      hooks: [OtherHook],
      handler: () => draft.parse({ title: 'x' }),
    }),
  }),
});

// @ts-expect-error The removed mixed form: custom routes belong in actions.
defineResource({
  ...model,
  operations: {
    list: true,
    preview: {
      method: 'POST',
      input: draft,
      output: draft,
      handler: () => ({ title: 'x' }),
    },
  },
});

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
  actions: (op) => ({
    list: op.read({
      output: board,
      handler: ({ params }) => ({ board: params.board }),
    }),
    edit: op.write({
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
    }),
  }),
});
// @ts-expect-error Standalone actions register no repository.
void boards.key;
void boards.authored.edit;

class WrongHandler {
  handle({ input }: OperationContext<{ title: string; extra: string }, {}>) {
    return { title: input.extra };
  }
}

@Injectable()
class GradeHandler {
  handle({
    input,
    params,
  }: OperationContext<z.output<typeof draft>, { id: string }>) {
    return { title: params.id + input.title };
  }
}
defineResource({
  ...model,
  operations: { read: true },
  actions: (op) => ({
    grade: op.write({
      path: ':id/grade',
      input: draft,
      output: draft,
      handler: GradeHandler,
    }),
  }),
});

// @ts-expect-error The owner must be a string column.
defineResource({ ...model, owner: 'revision', operations: { list: true } });
// @ts-expect-error A generated write requires a schema.
defineResource({ ...model, operations: { create: true } });
// @ts-expect-error Standalone groups have no generated operations.
defineResource({ path: 'docs', operations: { list: true } });
// @ts-expect-error A record enables at least one generated operation.
defineResource({
  ...model,
  operations: {},
  actions: (op) => ({
    ping: op.read({ output: draft, handler: () => ({ title: 'x' }) }),
  }),
});
defineResource({
  path: 'docs',
  actions: (op) => ({
    read: op.read({
      output: board,
      // @ts-expect-error The result must match this operation's output.
      handler: () => ({ board: 'elsewhere' }),
    }),
  }),
});
defineResource({
  path: 'docs',
  actions: (op) => ({
    post: op.write({
      input: draft,
      output: draft,
      // @ts-expect-error A class cannot require additional body fields.
      handler: WrongHandler,
    }),
  }),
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

// A mapped class types its actions and hooks the same way.
@EntityHook()
@Injectable()
class TaskEntityHook extends PassthroughEntityHookBase<TaskEntity> {}
defineResource({
  name: 'Mapped',
  entity: TaskEntity,
  owner: 'ownerId',
  output: task,
  path: 'mapped',
  operations: { read: true },
  actions: (op) => ({
    touch: op.write({
      path: ':id/touch',
      output: false,
      hooks: [TaskEntityHook],
      handler: ({ params }) => void params.id,
    }),
  }),
});

// The compiled descriptor erases input and params, so a typed class still
// fits the low-level form; only the builders check it strictly.
class TypedLowLevelHandler {
  handle({ input, params }: OperationContext<TaskRow, { id: string }>) {
    return { title: params.id + input.title };
  }
}
defineOperationResource({
  path: 'low',
  operations: {
    touch: {
      key: 'touch',
      method: 'POST',
      path: ':id',
      status: 200,
      output: false,
      handler: TypedLowLevelHandler,
    },
  },
});
