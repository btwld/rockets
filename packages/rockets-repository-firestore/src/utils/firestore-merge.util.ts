import { isFirestoreIncrementSentinel } from '../interfaces/firestore-write.interface';

/**
 * Merge semantics shared by every partial write (`set` with `merge: true`,
 * `update`): a non-empty plain map is descended into, anything else —
 * scalars, arrays, `Date`, SDK values, sentinels, and an EMPTY map — is a
 * leaf that replaces the field at its path. This mirrors the Admin SDK's
 * field mask, so a patch touching `profile.name` leaves `profile.bio` alone.
 */
function isMergeMap(value: unknown): value is Record<string, unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    isFirestoreIncrementSentinel(value)
  ) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Object.keys(value).length > 0
  );
}

/** Leaf field paths (as segments) written by a partial `patch`. */
export function firestorePatchFieldPaths(
  patch: Record<string, unknown>,
  prefix: readonly string[] = [],
): Array<{ readonly path: readonly string[]; readonly value: unknown }> {
  const leaves: Array<{
    readonly path: readonly string[];
    readonly value: unknown;
  }> = [];
  for (const [key, value] of Object.entries(patch)) {
    const path = [...prefix, key];
    if (isMergeMap(value)) {
      leaves.push(...firestorePatchFieldPaths(value, path));
    } else {
      leaves.push({ path, value });
    }
  }
  return leaves;
}

/**
 * Apply a partial `patch` onto `current` without mutating either. `leaf`
 * resolves each written leaf against the value it replaces (the in-memory
 * backend uses it to apply increments).
 */
export function mergeFirestorePatch(
  current: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
  leaf: (value: unknown, existing: unknown) => unknown = (value) => value,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    const existing = next[key];
    if (isMergeMap(value)) {
      next[key] = mergeFirestorePatch(
        isPlainRecord(existing) ? existing : undefined,
        value,
        leaf,
      );
    } else {
      next[key] = leaf(value, existing);
    }
  }
  return next;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
