import { randomUUID } from 'node:crypto';
import { FIRESTORE_MAX_BATCH_WRITES } from '../constants/firestore-transaction.constants';
import { FirestoreBatchWriteLimitExceededException } from '../exceptions/firestore-batch-write-limit-exceeded.exception';
import { FirestoreDuplicateIdException } from '../exceptions/firestore-duplicate-id.exception';
import { FirestoreInvalidPreconditionException } from '../exceptions/firestore-invalid-precondition.exception';
import { FirestorePreconditionFailedException } from '../exceptions/firestore-precondition-failed.exception';
import { FirestoreTransactionReadAfterWriteException } from '../exceptions/firestore-transaction-read-after-write.exception';
import type {
  FirestoreBackend,
  FirestoreBatchOperation,
  FirestoreBranchQueryOptions,
} from '../interfaces/firestore-backend.interface';
import type { FirestoreQueryBranch } from '../interfaces/firestore-query.interface';
import type { FirestoreTransactionHandle } from '../interfaces/firestore-transaction-handle.interface';
import {
  isFirestoreIncrementSentinel,
  toFirestoreTimestampParts,
  type FirestoreTimestampLike,
  type FirestoreWritePrecondition,
} from '../interfaces/firestore-write.interface';
import { applyFirestorePostFilters } from '../repository/firestore-post-filter';
import { applyFirestoreFilters } from '../repository/firestore-row-filter';
import { sortFirestoreRows } from '../repository/firestore-sort';
import { FirestoreTransactionWriteCounter } from '../transaction/firestore-transaction-write-counter';
import { firestoreValuesEqual } from '../repository/firestore-value';
import {
  applyFirestoreUpdateLeaves,
  firestoreUpdateLeaves,
  resolveFirestoreIncrement,
} from '../utils/firestore-merge.util';

type TimedCollectionStore = Map<string, StoredDocument>;
type TimedStoreMap = Map<string, TimedCollectionStore>;

interface StoredDocument {
  readonly data: Record<string, unknown>;
  /** Update time at Firestore precision (seconds + nanoseconds). */
  readonly updateTime: FirestoreTimestampLike;
}

const NANOS_PER_SECOND = 1_000_000_000;
/** Firestore update times have microsecond precision. */
const UPDATE_TIME_STEP_NANOS = 1_000;

function compareTimestamps(
  left: FirestoreTimestampLike,
  right: FirestoreTimestampLike,
): number {
  return left.seconds !== right.seconds
    ? left.seconds - right.seconds
    : left.nanoseconds - right.nanoseconds;
}

/**
 * Issues strictly increasing update times, like Firestore does per document:
 * two writes in the same millisecond still get distinct times, so a
 * `lastUpdateTime` read before the second one is stale.
 */
class UpdateClock {
  private last: FirestoreTimestampLike = { seconds: 0, nanoseconds: 0 };

  next(): FirestoreTimestampLike {
    const now = toFirestoreTimestampParts(new Date());
    if (compareTimestamps(now, this.last) > 0) {
      this.last = now;
    } else {
      const nanoseconds = this.last.nanoseconds + UPDATE_TIME_STEP_NANOS;
      this.last =
        nanoseconds < NANOS_PER_SECOND
          ? { seconds: this.last.seconds, nanoseconds }
          : {
              seconds: this.last.seconds + 1,
              nanoseconds: nanoseconds - NANOS_PER_SECOND,
            };
    }
    return this.last;
  }
}

function cloneStores(source: TimedStoreMap): TimedStoreMap {
  const next: TimedStoreMap = new Map();
  for (const [collection, docs] of source) {
    const cloned: TimedCollectionStore = new Map();
    for (const [id, row] of docs) {
      cloned.set(id, {
        data: { ...row.data },
        updateTime: row.updateTime,
      });
    }
    next.set(collection, cloned);
  }
  return next;
}

function collectionStore(
  stores: TimedStoreMap,
  collection: string,
): TimedCollectionStore {
  let store = stores.get(collection);
  if (!store) {
    store = new Map();
    stores.set(collection, store);
  }
  return store;
}

function applyWriteData(
  current: Record<string, unknown> | undefined,
  data: Record<string, unknown>,
  merge: boolean,
): Record<string, unknown> {
  const base = merge && current ? { ...current } : {};
  for (const [key, value] of Object.entries(snapshotDocument(data))) {
    if (isFirestoreIncrementSentinel(value)) {
      const existing = base[key];
      const currentNumber = typeof existing === 'number' ? existing : 0;
      base[key] = currentNumber + value.__firestoreIncrement;
    } else {
      base[key] = merge ? mergeMapValue(base[key], value) : value;
    }
  }
  return base;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Stored values must change only through writes, or a caller can change
// the document without advancing its update time. Keep SDK values such as
// Timestamp and DocumentReference intact.
function snapshotDocument(
  data: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [key, snapshotValue(value)]),
  );
}

function snapshotValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snapshotValue);
  if (isPlainRecord(value)) return snapshotDocument(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (value instanceof Uint8Array) return value.slice();
  return value;
}

/**
 * `set({ merge: true })` below the top level, as Admin applies it: a
 * non-empty plain map merges into the stored map; anything else (an empty
 * map included) replaces the value. Increments are applied at the top level
 * only, as before — a nested sentinel is stored as given, as Admin's
 * top-level serialisation stores it.
 */
function mergeMapValue(existing: unknown, value: unknown): unknown {
  if (
    !isPlainRecord(value) ||
    isFirestoreIncrementSentinel(value) ||
    Object.keys(value).length === 0
  ) {
    return value;
  }
  const next: Record<string, unknown> = isPlainRecord(existing)
    ? { ...existing }
    : {};
  for (const [key, child] of Object.entries(value)) {
    next[key] = mergeMapValue(next[key], child);
  }
  return next;
}

/**
 * The stored document after a `set`. A preconditioned merge has update
 * semantics and applies field paths like Admin `update()` (see
 * {@link firestoreUpdateLeaves}); every other `set` keeps the top-level
 * merge above.
 */
function setDocumentData(
  current: StoredDocument | undefined,
  documentId: string,
  data: Record<string, unknown>,
  merge: boolean,
  precondition: FirestoreWritePrecondition | undefined,
): Record<string, unknown> {
  const next =
    precondition !== undefined
      ? applyFirestoreUpdateLeaves(
          current?.data,
          firestoreUpdateLeaves(snapshotDocument(data)),
        )
      : applyWriteData(current?.data, data, merge);
  return { ...next, id: documentId };
}

/** The stored document after a `replaceFields`. */
function replaceDocumentFields(
  current: StoredDocument | undefined,
  documentId: string,
  data: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const replaced = new Set(fields);
  const kept = Object.fromEntries(
    Object.entries(current?.data ?? {}).filter(([key]) => !replaced.has(key)),
  );
  // An increment applies to the stored value, as in Admin.
  const written = applyWriteData(
    undefined,
    Object.fromEntries(
      Object.entries(data)
        .filter(([key]) => replaced.has(key))
        .map(([key, value]) => [
          key,
          resolveFirestoreIncrement(value, current?.data[key]),
        ]),
    ),
    false,
  );
  return { ...kept, ...written, id: documentId };
}

/**
 * Firestore keeps a document's update time when a write leaves its data
 * unchanged, so a `lastUpdateTime` read before a no-op write still matches.
 */
function nextUpdateTime(
  current: StoredDocument | undefined,
  data: Record<string, unknown>,
  clock: UpdateClock,
): FirestoreTimestampLike {
  return current !== undefined && storedValuesIdentical(current.data, data)
    ? current.updateTime
    : clock.next();
}

/**
 * A time value at Firestore precision: a `Date` (milliseconds) or an SDK
 * `Timestamp`-like value carrying `seconds` and `nanoseconds`.
 */
function storedTime(value: unknown): FirestoreTimestampLike | undefined {
  if (value instanceof Date) {
    // Unvalidated: a stored value is compared, never rejected. An invalid
    // Date yields NaN parts, which compare unequal.
    const millis = value.getTime();
    const seconds = Math.floor(millis / 1000);
    return { seconds, nanoseconds: (millis - seconds * 1000) * 1_000_000 };
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof value.toDate === 'function' &&
    'seconds' in value &&
    typeof value.seconds === 'number' &&
    'nanoseconds' in value &&
    typeof value.nanoseconds === 'number'
  ) {
    return { seconds: value.seconds, nanoseconds: value.nanoseconds };
  }
  return undefined;
}

/**
 * Whether a write left the stored data unchanged. Times are compared to the
 * nanosecond — `firestoreValuesEqual` compares them as millisecond `Date`s,
 * which would keep the version across a sub-millisecond change.
 */
function storedValuesIdentical(left: unknown, right: unknown): boolean {
  const leftTime = storedTime(left);
  const rightTime = storedTime(right);
  if (leftTime !== undefined || rightTime !== undefined) {
    return (
      leftTime !== undefined &&
      rightTime !== undefined &&
      compareTimestamps(leftTime, rightTime) === 0
    );
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => storedValuesIdentical(value, right[index]))
    );
  }
  if (isPlainRecord(left) || isPlainRecord(right)) {
    if (!isPlainRecord(left) || !isPlainRecord(right)) {
      return false;
    }
    const keys = Object.keys(left);
    return (
      keys.length === Object.keys(right).length &&
      keys.every(
        (key) =>
          Object.prototype.hasOwnProperty.call(right, key) &&
          storedValuesIdentical(left[key], right[key]),
      )
    );
  }
  return firestoreValuesEqual(left, right);
}

/**
 * Shape checks that Admin performs before it contacts the server, so a
 * malformed precondition is rejected the same way whether or not the
 * document exists.
 */
function assertPreconditionShape(
  precondition: FirestoreWritePrecondition | undefined,
  mode: 'set' | 'delete',
  merge: boolean,
): void {
  if (precondition === undefined) {
    return;
  }
  if (
    precondition.lastUpdateTime !== undefined &&
    precondition.exists !== undefined
  ) {
    throw new FirestoreInvalidPreconditionException(
      'Firestore precondition cannot set both lastUpdateTime and exists',
    );
  }
  if (precondition.exists === false && mode === 'set') {
    throw new FirestoreInvalidPreconditionException(
      'Firestore set/update precondition cannot require exists: false — use create()',
    );
  }
  if (precondition.lastUpdateTime !== undefined) {
    toFirestoreTimestampParts(precondition.lastUpdateTime);
  }
  if (mode === 'set' && !merge) {
    throw new FirestoreInvalidPreconditionException(
      'Firestore preconditioned set requires merge: true (update semantics)',
    );
  }
}

function assertPrecondition(
  collection: string,
  documentId: string,
  existing: StoredDocument | undefined,
  precondition: FirestoreWritePrecondition | undefined,
  mode: 'set' | 'delete',
  merge = true,
): void {
  assertPreconditionShape(precondition, mode, merge);
  if (precondition === undefined) {
    return;
  }
  if (precondition.exists === false) {
    if (existing !== undefined) {
      throw new FirestorePreconditionFailedException(collection, documentId);
    }
    return;
  }
  // Preconditioned set uses update semantics — document must exist.
  if (mode === 'set' && existing === undefined) {
    throw new FirestorePreconditionFailedException(collection, documentId);
  }
  if (precondition.exists === true && existing === undefined) {
    throw new FirestorePreconditionFailedException(collection, documentId);
  }
  if (
    precondition.lastUpdateTime !== undefined &&
    (existing === undefined ||
      compareTimestamps(
        existing.updateTime,
        toFirestoreTimestampParts(precondition.lastUpdateTime),
      ) !== 0)
  ) {
    throw new FirestorePreconditionFailedException(collection, documentId);
  }
}

class InMemoryFirestoreTransactionHandle implements FirestoreTransactionHandle {
  private wrote = false;
  private readonly writes = new FirestoreTransactionWriteCounter();

  constructor(
    private readonly stores: TimedStoreMap,
    private readonly clock: UpdateClock,
  ) {}

  async get(
    collection: string,
    documentId: string,
  ): Promise<Record<string, unknown> | null> {
    this.assertReadable();
    const entry = collectionStore(this.stores, collection).get(documentId);
    return entry ? snapshotDocument(entry.data) : null;
  }

  async create(
    collection: string,
    documentId: string,
    data: Record<string, unknown>,
    options?: { readonly skipExistenceRead?: boolean },
  ): Promise<void> {
    const store = collectionStore(this.stores, collection);
    if (!options?.skipExistenceRead) {
      this.assertReadable();
    }
    if (store.has(documentId)) {
      throw new FirestoreDuplicateIdException(collection, documentId);
    }
    this.writes.recordWrite();
    store.set(documentId, {
      data: applyWriteData(undefined, { ...data, id: documentId }, false),
      updateTime: this.clock.next(),
    });
    this.wrote = true;
  }

  async set(
    collection: string,
    documentId: string,
    data: Record<string, unknown>,
    merge = false,
    precondition?: FirestoreWritePrecondition,
  ): Promise<void> {
    const store = collectionStore(this.stores, collection);
    const current = store.get(documentId);
    assertPrecondition(
      collection,
      documentId,
      current,
      precondition,
      'set',
      merge,
    );
    const next = setDocumentData(
      current,
      documentId,
      data,
      merge,
      precondition,
    );
    this.writes.recordWrite();
    store.set(documentId, {
      data: next,
      updateTime: nextUpdateTime(current, next, this.clock),
    });
    this.wrote = true;
  }

  async replaceFields(
    collection: string,
    documentId: string,
    data: Record<string, unknown>,
    fields: readonly string[],
  ): Promise<void> {
    const store = collectionStore(this.stores, collection);
    const current = store.get(documentId);
    const next = replaceDocumentFields(current, documentId, data, fields);
    this.writes.recordWrite();
    store.set(documentId, {
      data: next,
      updateTime: nextUpdateTime(current, next, this.clock),
    });
    this.wrote = true;
  }

  async delete(
    collection: string,
    documentId: string,
    precondition?: FirestoreWritePrecondition,
  ): Promise<void> {
    const store = collectionStore(this.stores, collection);
    assertPrecondition(
      collection,
      documentId,
      store.get(documentId),
      precondition,
      'delete',
    );
    this.writes.recordWrite();
    store.delete(documentId);
    this.wrote = true;
  }

  async queryBranch(
    collection: string,
    options: FirestoreBranchQueryOptions,
  ): Promise<Record<string, unknown>[]> {
    this.assertReadable();
    const rows = await this.loadBranchRows(collection, options.branch);
    const filtered = applyFirestorePostFilters(
      applyFirestoreFilters(rows, options.branch.filters),
      options.branch.postFilters,
    );
    const ordered = sortFirestoreRows(filtered, options.orderBy);

    const sliced = ordered.slice(options.skip ?? 0);
    if (typeof options.take === 'number' && options.take > 0) {
      return sliced.slice(0, options.take);
    }
    return sliced;
  }

  async countBranch(
    collection: string,
    branch: FirestoreQueryBranch,
  ): Promise<number> {
    this.assertReadable();
    const rows = await this.queryBranch(collection, { branch });
    return rows.length;
  }

  private assertReadable(): void {
    if (this.wrote) {
      throw new FirestoreTransactionReadAfterWriteException();
    }
  }

  private async loadBranchRows(
    collection: string,
    branch: FirestoreQueryBranch,
  ): Promise<Record<string, unknown>[]> {
    if (branch.documentId !== undefined) {
      const row = await this.get(collection, branch.documentId);
      return row ? [row] : [];
    }

    if (branch.documentIds !== undefined) {
      const rows: Record<string, unknown>[] = [];
      for (const documentId of branch.documentIds) {
        const row = await this.get(collection, documentId);
        if (row) {
          rows.push(row);
        }
      }
      return rows;
    }

    return [...collectionStore(this.stores, collection).values()].map((entry) =>
      snapshotDocument(entry.data),
    );
  }
}

/**
 * In-memory Firestore backend for unit tests and explicit test harnesses.
 *
 * State is PER INSTANCE. It used to live in a module-level `Map`, which
 * meant every `new InMemoryFirestoreBackend()` in a process shared one
 * store: two independent apps saw each other's documents, and tests
 * leaked rows into one another unless they happened to use distinct
 * collection names.
 */
export class InMemoryFirestoreBackend implements FirestoreBackend {
  readonly identity = `memory/${randomUUID()}`;
  private stores: TimedStoreMap = new Map();
  private generation = 0;
  private readonly clock = new UpdateClock();

  private rootCollectionStore(collection: string): TimedCollectionStore {
    return collectionStore(this.stores, collection);
  }

  async get(
    collection: string,
    documentId: string,
  ): Promise<Record<string, unknown> | null> {
    const entry = this.rootCollectionStore(collection).get(documentId);
    return entry ? snapshotDocument(entry.data) : null;
  }

  async set(
    collection: string,
    documentId: string,
    data: Record<string, unknown>,
    merge = false,
    precondition?: FirestoreWritePrecondition,
  ): Promise<void> {
    const store = this.rootCollectionStore(collection);
    const current = store.get(documentId);
    assertPrecondition(
      collection,
      documentId,
      current,
      precondition,
      'set',
      merge,
    );
    const next = setDocumentData(
      current,
      documentId,
      data,
      merge,
      precondition,
    );
    store.set(documentId, {
      data: next,
      updateTime: nextUpdateTime(current, next, this.clock),
    });
    this.generation += 1;
  }

  async create(
    collection: string,
    documentId: string,
    data: Record<string, unknown>,
    _options?: { readonly skipExistenceRead?: boolean },
  ): Promise<void> {
    const store = this.rootCollectionStore(collection);
    if (store.has(documentId)) {
      throw new FirestoreDuplicateIdException(collection, documentId);
    }
    store.set(documentId, {
      data: applyWriteData(undefined, { ...data, id: documentId }, false),
      updateTime: this.clock.next(),
    });
    this.generation += 1;
  }

  async replaceFields(
    collection: string,
    documentId: string,
    data: Record<string, unknown>,
    fields: readonly string[],
  ): Promise<void> {
    const store = this.rootCollectionStore(collection);
    const current = store.get(documentId);
    const next = replaceDocumentFields(current, documentId, data, fields);
    store.set(documentId, {
      data: next,
      updateTime: nextUpdateTime(current, next, this.clock),
    });
    this.generation += 1;
  }

  async delete(
    collection: string,
    documentId: string,
    precondition?: FirestoreWritePrecondition,
  ): Promise<void> {
    const store = this.rootCollectionStore(collection);
    assertPrecondition(
      collection,
      documentId,
      store.get(documentId),
      precondition,
      'delete',
    );
    store.delete(documentId);
    this.generation += 1;
  }

  async queryBranch(
    collection: string,
    options: FirestoreBranchQueryOptions,
  ): Promise<Record<string, unknown>[]> {
    const rows = await this.loadBranchRows(collection, options.branch);
    const filtered = applyFirestorePostFilters(
      applyFirestoreFilters(rows, options.branch.filters),
      options.branch.postFilters,
    );
    const ordered = sortFirestoreRows(filtered, options.orderBy);

    const sliced = ordered.slice(options.skip ?? 0);
    if (typeof options.take === 'number' && options.take > 0) {
      return sliced.slice(0, options.take);
    }
    return sliced;
  }

  async countBranch(
    collection: string,
    branch: FirestoreQueryBranch,
  ): Promise<number> {
    const rows = await this.loadBranchRows(collection, branch);
    const filtered = applyFirestorePostFilters(
      applyFirestoreFilters(rows, branch.filters),
      branch.postFilters,
    );
    return filtered.length;
  }

  async runTransaction<T>(
    fn: (tx: FirestoreTransactionHandle) => Promise<T>,
  ): Promise<T> {
    const startedAt = this.generation;
    const working = cloneStores(this.stores);
    const handle = new InMemoryFirestoreTransactionHandle(working, this.clock);
    const result = await fn(handle);
    if (this.generation !== startedAt) {
      throw new Error(
        'Firestore in-memory transaction conflict: store changed during the attempt',
      );
    }
    this.stores = working;
    this.generation += 1;
    return result;
  }

  async writeBatch(
    operations: readonly FirestoreBatchOperation[],
  ): Promise<void> {
    if (operations.length === 0) {
      return;
    }
    if (operations.length > FIRESTORE_MAX_BATCH_WRITES) {
      throw new FirestoreBatchWriteLimitExceededException(operations.length);
    }

    const working = cloneStores(this.stores);
    for (const operation of operations) {
      const store = collectionStore(working, operation.collection);
      if (operation.op === 'create') {
        if (store.has(operation.id)) {
          throw new FirestoreDuplicateIdException(
            operation.collection,
            operation.id,
          );
        }
        store.set(operation.id, {
          data: applyWriteData(
            undefined,
            { ...operation.data, id: operation.id },
            false,
          ),
          updateTime: this.clock.next(),
        });
      } else {
        store.delete(operation.id);
      }
    }
    this.stores = working;
    this.generation += 1;
  }

  private async loadBranchRows(
    collection: string,
    branch: FirestoreQueryBranch,
  ): Promise<Record<string, unknown>[]> {
    if (branch.documentId !== undefined) {
      const row = await this.get(collection, branch.documentId);
      return row ? [row] : [];
    }

    if (branch.documentIds !== undefined) {
      const rows: Record<string, unknown>[] = [];
      for (const documentId of branch.documentIds) {
        const row = await this.get(collection, documentId);
        if (row) {
          rows.push(row);
        }
      }
      return rows;
    }

    return [...this.rootCollectionStore(collection).values()].map((entry) =>
      snapshotDocument(entry.data),
    );
  }
}
