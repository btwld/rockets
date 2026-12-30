import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TypeOrmRepositoryModule } from '@concepta/rockets-repository-typeorm';
import { Injectable } from '@nestjs/common';
import { defineEntity } from '../../../zod/base-entity';
import { EntityHook, PassthroughEntityHookBase } from '../../hooks/entity-hook';
import { buildAppRegistrationPlan } from '../planner/build-app-registration-plan';
import { defineResource } from './index';

const draft = z.strictObject({ title: z.string() });
const Task = defineEntity(draft.shape);
const model = {
  name: 'Task',
  entity: Task.extend({ ownerId: z.string() }),
  owner: 'ownerId',
  output: Task,
} as const;

// The shape a builder returns, written by hand.
const handWritten = {
  method: 'POST' as const,
  path: undefined,
  status: undefined,
  summary: undefined,
  public: undefined,
  acl: undefined,
  transactional: undefined,
  deadlineMs: undefined,
  input: undefined,
  output: draft,
  handler: () => ({ title: 'x' }),
  decorators: undefined,
};

class SharedEntity {
  id!: string;
  title!: string;
}

describe('defineResource actions', () => {
  it('accepts only generated keys in a record operations object', () => {
    expect(() =>
      // @ts-expect-error Custom routes belong in actions.
      defineResource({
        ...model,
        operations: {
          list: true,
          preview: { method: 'POST', output: draft, handler: () => draft },
        },
      }),
    ).toThrow(
      'Task.operations.preview is not a generated operation. Use list, read, create, update or delete, and declare custom routes in actions',
    );
    for (const reserved of ['replace', 'restore', 'softDelete']) {
      expect(() =>
        defineResource({
          ...model,
          operations: { list: true, [reserved]: true },
        }),
      ).toThrow(`Task.operations.${reserved} is not a generated operation.`);
    }
  });

  it('requires actions to be a builder callback that returns built actions', () => {
    expect(() =>
      defineResource({
        ...model,
        operations: { list: true },
        actions: {
          // @ts-expect-error The object form was removed.
          preview: handWritten,
        },
      }),
    ).toThrow('Task.actions must be a function: (op) => ({ ... }).');
    expect(() =>
      defineResource({
        ...model,
        operations: { list: true },
        actions: () => ({}),
      }),
    ).toThrow('Task.actions must return at least one action.');
    expect(() =>
      defineResource({
        ...model,
        operations: { list: true },
        // A hand-written descriptor, not a builder result.
        actions: () => ({
          preview: { ...handWritten, builder: 'write' as const },
        }),
      }),
    ).toThrow(
      'Task.actions.preview must be built with op.read, op.write, op.delete or op.sse.',
    );
  });

  it('rejects a public action on an owned record and allows one on shared rows', () => {
    expect(() =>
      defineResource({
        ...model,
        operations: { list: true },
        actions: (op) => ({
          ping: op.read({
            path: 'ping/now',
            public: true,
            output: draft,
            handler: () => ({ title: 'x' }),
          }),
        }),
      }),
    ).toThrow(
      'Task.actions.ping cannot be public: rows are owned by "ownerId" and only a signed-in user can be scoped to them.',
    );
    const shared = defineResource({
      name: 'Shared',
      entity: SharedEntity,
      owner: false,
      output: Task,
      operations: { read: true },
      actions: (op) => ({
        ping: op.read({
          path: 'ping/now',
          public: true,
          output: draft,
          handler: () => ({ title: 'x' }),
        }),
      }),
    });
    expect(Object.keys(shared.actions?.operations ?? {})).toEqual(['ping']);
  });

  it('keeps wiring options tied to an action and endpoints to actions', () => {
    expect(() =>
      defineResource({ ...model, operations: { list: true }, providers: [] }),
    ).toThrow('Custom operation wiring requires a custom operation.');
    expect(() =>
      // @ts-expect-error Endpoint routes are actions.
      defineResource({ path: 'docs', operations: { list: true } }),
    ).toThrow(
      'defineResource: operations lists generated record CRUD. Declare endpoint routes in actions',
    );
    expect(() =>
      // @ts-expect-error A class-based definition has no actions.
      defineResource({ entity: SharedEntity, actions: () => ({}) }),
    ).toThrow('A record resource requires an explicit output.');
  });

  it('keys a mapped class by the record name and keeps an explicit path', () => {
    const named = {
      name: 'Task',
      entity: SharedEntity,
      owner: false,
      output: Task,
      operations: { read: true },
    } as const;
    expect(defineResource(named)).toMatchObject({
      key: 'task',
      crud: { path: 'tasks' },
    });
    expect(defineResource({ ...named, path: 'legacy' })).toMatchObject({
      key: 'task',
      crud: { path: 'legacy' },
    });
  });

  it('binds owned records even when the class has no usable key', () => {
    class OwnedRow extends SharedEntity {
      ownerId!: string;
    }
    for (const entity of [
      class Entity extends OwnedRow {},
      class extends OwnedRow {},
    ]) {
      const record = defineResource({
        ...model,
        entity,
        operations: { read: true },
      });
      const plan = buildAppRegistrationPlan({
        resources: [record],
        repository: TypeOrmRepositoryModule,
      });
      expect(
        plan.entityRegistrations.flatMap((group) => group.entities),
      ).toMatchObject([{ key: 'task', entity }]);
    }
  });

  it('builds the actions controller at assembly and registers one row', () => {
    const resource = defineResource({
      name: 'Shared',
      entity: SharedEntity,
      owner: false,
      output: Task,
      operations: { read: true },
      actions: (op) => ({
        flip: op.write({
          path: ':id/flip',
          output: false,
          handler: () => undefined,
        }),
      }),
    });
    expect(resource.actions?.operations.flip.method).toBe('POST');
    const plan = buildAppRegistrationPlan({
      resources: [resource],
      repository: TypeOrmRepositoryModule,
    });
    expect(
      plan.entityRegistrations.flatMap(({ entities }) =>
        entities.map(({ entity }) => entity),
      ),
    ).toEqual([SharedEntity]);
    expect(plan.nestModules).toHaveLength(1);
  });

  it('checks action hooks against the registry like CRUD hooks', () => {
    class OtherEntity {
      id!: string;
      title!: string;
    }
    @EntityHook({ entity: OtherEntity })
    @Injectable()
    class OtherHook extends PassthroughEntityHookBase<OtherEntity> {}
    const resource = defineResource({
      name: 'Shared',
      entity: SharedEntity,
      owner: false,
      output: Task,
      operations: { read: true },
      actions: (op) => ({
        flip: op.write({
          path: ':id/flip',
          output: false,
          hooks: [OtherHook],
          handler: () => undefined,
        }),
      }),
    });
    expect(() =>
      buildAppRegistrationPlan({
        resources: [resource],
        repository: TypeOrmRepositoryModule,
      }),
    ).toThrow(
      /hook `OtherHook` is bound to entity `OtherEntity`, which is not registered/,
    );
  });

  it('rejects a non-2xx action status in both forms', () => {
    for (const status of [1000, 199, 302, 404, 200.5]) {
      expect(() =>
        defineResource({
          path: 'docs',
          actions: (op) => ({
            ping: op.write({ status, output: false, handler: () => undefined }),
          }),
        }),
      ).toThrow(
        `operationResource "docs": operation "ping" sets status ${status}. A success status is an integer from 200 to 299.`,
      );
      const record = defineResource({
        name: 'Shared',
        entity: SharedEntity,
        owner: false,
        output: Task,
        operations: { read: true },
        actions: (op) => ({
          ping: op.write({ status, output: false, handler: () => undefined }),
        }),
      });
      expect(() =>
        buildAppRegistrationPlan({
          resources: [record],
          repository: TypeOrmRepositoryModule,
        }),
      ).toThrow(`operation "ping" sets status ${status}.`);
    }
  });
});
