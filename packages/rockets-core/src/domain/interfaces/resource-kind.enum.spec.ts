import { describe, it, expect } from 'vitest';
import { ResourceKind } from './resource-kind.enum';

describe('ResourceKind enum', () => {
  it('exposes the discriminator values', () => {
    expect(ResourceKind.Record).toBe('record');
    expect(ResourceKind.Crud).toBe('crud');
    expect(ResourceKind.Module).toBe('module');
    expect(ResourceKind.Sub).toBe('sub');
    expect(ResourceKind.Operation).toBe('operation');
  });

  it('values are pairwise distinct', () => {
    const values = [
      ResourceKind.Record,
      ResourceKind.Crud,
      ResourceKind.Module,
      ResourceKind.Sub,
      ResourceKind.Operation,
    ];
    expect(new Set(values).size).toBe(values.length);
  });
});
