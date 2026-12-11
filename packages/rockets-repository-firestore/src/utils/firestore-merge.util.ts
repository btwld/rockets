import { isFirestoreIncrementSentinel } from '../interfaces/firestore-write.interface';

/** One field written by an update-semantics patch. */
export interface FirestoreUpdateLeaf {
  readonly path: readonly string[];
  readonly value: unknown;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function collectLeaves(
  path: readonly string[],
  value: unknown,
  leaves: FirestoreUpdateLeaf[],
): void {
  if (
    isPlainRecord(value) &&
    !isFirestoreIncrementSentinel(value) &&
    Object.keys(value).length > 0
  ) {
    for (const [key, child] of Object.entries(value)) {
      if (child !== undefined) {
        collectLeaves([...path, key], child, leaves);
      }
    }
    return;
  }
  leaves.push({ path, value });
}

/**
 * The fields an update-semantics write (a preconditioned merge `set`)
 * touches. A top-level key is a dotted field path, as in Admin `update()`
 * (`'stats.n'` is `n` inside `stats`). A non-empty plain map is descended
 * into, so `{ profile: { bio } }` leaves `profile.name` alone; its keys are
 * literal segments. An `undefined` value is an omitted field and writes
 * nothing — a map whose every value is omitted writes nothing either — while
 * an explicitly EMPTY map is a leaf that replaces the field. Scalars, arrays,
 * `Date`, SDK values and increment sentinels are leaves.
 */
export function firestoreUpdateLeaves(
  patch: Record<string, unknown>,
): FirestoreUpdateLeaf[] {
  const leaves: FirestoreUpdateLeaf[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      collectLeaves(key.split('.'), value, leaves);
    }
  }
  return leaves;
}

/** Resolve an increment sentinel against the value it replaces. */
export function resolveFirestoreIncrement(
  value: unknown,
  existing: unknown,
): unknown {
  return isFirestoreIncrementSentinel(value)
    ? (typeof existing === 'number' ? existing : 0) + value.__firestoreIncrement
    : value;
}

/**
 * Apply `leaves` onto `current` without mutating it or any map inside it.
 * Each leaf replaces the value at its path (creating intermediate maps, or
 * replacing a non-map in the way, as Firestore does); increments are
 * resolved against the value they replace.
 */
export function applyFirestoreUpdateLeaves(
  current: Record<string, unknown> | undefined,
  leaves: readonly FirestoreUpdateLeaf[],
): Record<string, unknown> {
  const root: Record<string, unknown> = { ...current };
  for (const { path, value } of leaves) {
    let node = root;
    for (const segment of path.slice(0, -1)) {
      const child = node[segment];
      const copy: Record<string, unknown> = isPlainRecord(child)
        ? { ...child }
        : {};
      node[segment] = copy;
      node = copy;
    }
    const last = path[path.length - 1];
    node[last] = resolveFirestoreIncrement(value, node[last]);
  }
  return root;
}
