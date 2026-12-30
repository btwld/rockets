import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { readFieldMetaDeep, unwrapField } from './field-meta';

describe('unwrapField default value', () => {
  it('calls a default function only when read and keeps the first value', () => {
    let calls = 0;
    const field = z.array(z.string()).default(() => {
      calls += 1;
      return [];
    });
    readFieldMetaDeep(field);
    const unwrapped = unwrapField(field, 'tags');
    expect(unwrapped.hasDefault).toBe(true);
    expect(calls).toBe(0);
    const first = unwrapped.defaultValue;
    expect(unwrapped.defaultValue).toBe(first);
    expect(calls).toBe(1);
  });

  it('keeps an undefined default and reports a field without one', () => {
    let calls = 0;
    const unwrapped = unwrapField(
      z.unknown().default(() => {
        calls += 1;
        return undefined;
      }),
      'note',
    );
    expect([unwrapped.defaultValue, unwrapped.defaultValue]).toEqual([
      undefined,
      undefined,
    ]);
    expect(calls).toBe(1);
    const plain = unwrapField(z.string(), 'title');
    expect([plain.hasDefault, plain.defaultValue]).toEqual([false, undefined]);
  });
});
