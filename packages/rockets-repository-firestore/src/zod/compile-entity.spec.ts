import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  f,
  getRegisteredEntity,
  rocketsEntityMeta,
} from '@concepta/rockets-core/zod';
import { z } from 'zod';

import { buildFirestoreEntityMetadata } from '../repository/firestore-entity-metadata';
import {
  defineFirestoreEntity,
  getFirestoreEntityColumns,
} from '../repository/firestore-entity-columns';
import { compileEntity, firestoreZodEntityCompiler } from './compile-entity';

const options = { name: 'MemoEntity', table: 'memos' };

describe('firestoreZodEntityCompiler', () => {
  it('records the stored fields, soft-delete date and collection', () => {
    const schema = z.object({
      id: f.pk(),
      title: f.string(),
      status: f.string({ default: 'draft' }),
      ownerId: f.fk(() => z.object({ id: f.pk() })),
      summary: f.compute(z.string(), (row) => String(row.title)),
      dateDeleted: f.deletedAt(),
    });
    const Entity = compileEntity(schema, options);

    expect(Entity.name).toBe('MemoEntity');
    expect(getRegisteredEntity(schema)).toBe(Entity);
    const shape = getFirestoreEntityColumns(Entity);
    expect(shape).toEqual({
      columns: ['id', 'title', 'status', 'ownerId', 'dateDeleted'],
      softDeleteField: 'dateDeleted',
      collection: 'memos',
      defaults: { status: 'draft' },
    });
    expect(
      buildFirestoreEntityMetadata(Entity, 'memos', shape, 'memory/test')
        .columns,
    ).toEqual([
      { name: 'id', isPrimary: true, isRemoveDate: false, isVersion: false },
      {
        name: 'title',
        isPrimary: false,
        isRemoveDate: false,
        isVersion: false,
      },
      {
        name: 'status',
        isPrimary: false,
        isRemoveDate: false,
        isVersion: false,
      },
      {
        name: 'ownerId',
        isPrimary: false,
        isRemoveDate: false,
        isVersion: false,
      },
      {
        name: 'dateDeleted',
        isPrimary: false,
        isRemoveDate: true,
        isVersion: false,
      },
    ]);
  });

  it('computes a function default on each read, not when compiled', () => {
    let calls = 0;
    const schema = z.object({
      id: f.pk(),
      stamp: z.number().default(() => ++calls),
    });
    const shape = getFirestoreEntityColumns(compileEntity(schema, options));
    const first = shape.defaults?.stamp;
    expect(shape.defaults?.stamp).toBe(Number(first) + 1);
  });

  it.each([
    ['a version column', { version: f.version() }, 'keeps no version counter'],
    ['a created timestamp', { at: f.createdAt() }, 'stamps none'],
    ['an updated timestamp', { at: f.updatedAt() }, 'stamps none'],
    ['a unique field', { code: f.string({ unique: true }) }, 'cannot enforce'],
    [
      'an exposed relation',
      { ownerId: f.fk(() => z.object({ id: f.pk() }), { expose: true }) },
      'Firestore cannot join',
    ],
    [
      'a joined relation',
      { ownerId: f.fk(() => z.object({ id: f.pk() }), { include: 'default' }) },
      'Firestore cannot join',
    ],
    [
      'a relation with onDelete',
      {
        ownerId: f.fk(() => z.object({ id: f.pk() }), { onDelete: 'CASCADE' }),
      },
      'enforces no foreign keys',
    ],
    [
      'two soft-delete fields',
      { a: f.deletedAt(), b: f.deletedAt() },
      'more than one soft-delete field',
    ],
    [
      'a hasMany relation',
      { items: f.hasMany(z.object({ id: f.pk() }), { mappedBy: 'memoId' }) },
      'hasMany',
    ],
  ])('rejects %s', (_label, shape, message) => {
    expect(() =>
      compileEntity(z.object({ id: f.pk(), ...shape }), options),
    ).toThrow(message);
  });

  it('rejects a unique constraint declared on the schema', () => {
    const schema = z
      .object({ id: f.pk(), code: f.string() })
      .register(rocketsEntityMeta, { unique: [['code']] });
    expect(() => compileEntity(schema, options)).toThrow('unique constraints');
  });

  it('rejects a primary key that is not id', () => {
    expect(() => compileEntity(z.object({ code: f.pk() }), options)).toThrow(
      'document\'s key is its "id" field',
    );
  });

  it('rejects a schema that is not a zod object', () => {
    expect(() =>
      firestoreZodEntityCompiler.compileEntity(z.string(), options),
    ).toThrow('not a zod object');
  });
});

describe('Firestore entity columns', () => {
  it('warns about a former soft-delete name left without softDeleteField', () => {
    class LegacyEntity {
      id!: string;
      dateRemoved!: Date | null;
    }
    const warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
    try {
      const columns = ['id', 'dateRemoved'];
      buildFirestoreEntityMetadata(
        LegacyEntity,
        'legacy',
        { columns },
        'project/db',
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('"LegacyEntity" stores "dateRemoved"'),
        'FirestoreRepository',
      );

      warn.mockClear();
      buildFirestoreEntityMetadata(
        LegacyEntity,
        'legacy',
        { columns, softDeleteField: 'dateRemoved' },
        'project/db',
      );
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('fails for a class that declares none, naming both fixes', () => {
    class BareEntity {
      id!: string;
    }
    expect(() => getFirestoreEntityColumns(BareEntity)).toThrow(
      /defineFirestoreEntity\(BareEntity[\s\S]*firestoreZodEntityCompiler/,
    );
  });

  it('adds the id document key and checks the soft-delete field', () => {
    class NoteEntity {
      id!: string;
      title!: string;
    }
    defineFirestoreEntity(NoteEntity, { columns: ['title'] });
    expect(getFirestoreEntityColumns(NoteEntity).columns).toEqual([
      'id',
      'title',
    ]);

    class TrashEntity {
      id!: string;
      dateRemoved!: Date | null;
    }
    expect(() =>
      defineFirestoreEntity(TrashEntity, {
        columns: ['id'],
        softDeleteField: 'dateRemoved',
      }),
    ).toThrow('is not one of its columns');
  });
});
