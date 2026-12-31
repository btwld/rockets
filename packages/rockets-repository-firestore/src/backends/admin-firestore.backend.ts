import { randomUUID } from 'crypto';
import { getApp } from 'firebase-admin/app';
import {
  FieldPath,
  FieldValue,
  getFirestore,
  type DocumentData,
  type DocumentReference,
  type Firestore,
  type Precondition,
  type Query,
  type Transaction,
} from 'firebase-admin/firestore';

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
import type {
  FirestoreFilterOp,
  FirestoreOrderBy,
  FirestoreQueryBranch,
} from '../interfaces/firestore-query.interface';
import type { FirestoreTransactionHandle } from '../interfaces/firestore-transaction-handle.interface';
import type { FirestoreWritePrecondition } from '../interfaces/firestore-write.interface';
import { isFirestoreIncrementSentinel } from '../interfaces/firestore-write.interface';
import { applyFirestorePostFilters } from '../repository/firestore-post-filter';
import { reconcileOrderByWithInequality } from '../repository/firestore-order-by-reconcile';
import { applyFirestoreFilters } from '../repository/firestore-row-filter';
import { sortFirestoreRows } from '../repository/firestore-sort';
import { normalizeFirestoreValue } from '../repository/firestore-value';
import { FirestoreTransactionWriteCounter } from '../transaction/firestore-transaction-write-counter';
import { firestoreUpdateLeaves } from '../utils/firestore-merge.util';
import { toAdminPrecondition } from '../utils/firestore-precondition.util';

const GET_ALL_CHUNK = 300;

const GRPC_NOT_FOUND = 5;
const GRPC_ALREADY_EXISTS = 6;
const GRPC_FAILED_PRECONDITION = 9;

function isGrpcCode(error: unknown, code: number): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  );
}

function isAlreadyExistsError(error: unknown): boolean {
  return isGrpcCode(error, GRPC_ALREADY_EXISTS);
}

function isFailedPreconditionError(error: unknown): boolean {
  return isGrpcCode(error, GRPC_FAILED_PRECONDITION);
}

function isNotFoundError(error: unknown): boolean {
  return isGrpcCode(error, GRPC_NOT_FOUND);
}

function isPreconditionedWriteFailure(
  error: unknown,
  precondition: FirestoreWritePrecondition | undefined,
): boolean {
  return (
    isFailedPreconditionError(error) ||
    (precondition !== undefined && isNotFoundError(error))
  );
}

function isReadAfterWriteError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return /all reads before all writes/i.test(error.message);
}

async function mapTransactionRead<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (isReadAfterWriteError(error)) {
      throw new FirestoreTransactionReadAfterWriteException();
    }
    throw error;
  }
}

function serialiseValue(value: unknown): unknown {
  return isFirestoreIncrementSentinel(value)
    ? FieldValue.increment(value.__firestoreIncrement)
    : value;
}

function serialise(data: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    next[key] = serialiseValue(value);
  }
  return next;
}

/**
 * Admin `update()` arguments for a partial patch: one `FieldPath` per leaf
 * of {@link firestoreUpdateLeaves}. Top-level keys stay dotted field paths,
 * as in Admin's own object form, nested maps deep-merge instead of being
 * replaced wholesale, and omitted (`undefined`) leaves are dropped.
 * Shape: `field, value, ...moreFieldsAndValues, precondition`.
 */
function updateArguments(
  data: Record<string, unknown>,
  precondition: Precondition,
): [FieldPath, unknown, ...unknown[]] {
  const [first, ...rest] = firestoreUpdateLeaves(data);
  if (first === undefined) {
    // A conditional write that changes nothing. The SDK refuses an update
    // with no fields ("At least one field must be updated"), so this deletes
    // a field that cannot exist: its name embeds a fresh random UUID, and
    // `__…__` names are reserved by the server. Deleting an absent field
    // leaves the data, and therefore the update time, as they were, while the
    // server still checks the precondition (a missing document or stale
    // `lastUpdateTime` fails).
    return [
      new FieldPath(`rockets-noop-${randomUUID()}`),
      FieldValue.delete(),
      precondition,
    ];
  }
  const more: unknown[] = [];
  for (const { path, value } of rest) {
    more.push(new FieldPath(...path), serialiseValue(value));
  }
  more.push(precondition);
  return [new FieldPath(...first.path), serialiseValue(first.value), ...more];
}

function updateDocument(
  ref: DocumentReference,
  data: Record<string, unknown>,
  precondition: Precondition,
) {
  const [field, value, ...more] = updateArguments(data, precondition);
  return ref.update(field, value, ...more);
}

/**
 * Admin `set()` arguments for `replaceFields`: a write limited to `fields`,
 * where a listed field without a value is deleted. `FieldPath` keeps a field
 * name with a dot in it literal.
 */
function replaceFieldsArguments(
  data: Record<string, unknown>,
  fields: readonly string[],
): [Record<string, unknown>, { mergeFields: FieldPath[] }] {
  const next: Record<string, unknown> = {};
  for (const field of fields) {
    const value = data[field];
    next[field] =
      value === undefined ? FieldValue.delete() : serialiseValue(value);
  }
  return [next, { mergeFields: fields.map((field) => new FieldPath(field)) }];
}

function normalise(
  data: DocumentData | undefined,
  documentId: string,
): Record<string, unknown> {
  if (!data) {
    return { id: documentId };
  }
  const next: Record<string, unknown> = { id: documentId };
  for (const [key, value] of Object.entries(data)) {
    next[key] = normalizeFirestoreValue(value);
  }
  return next;
}

class AdminFirestoreTransactionHandle implements FirestoreTransactionHandle {
  private readonly writes = new FirestoreTransactionWriteCounter();
  /** Documents written with a precondition, checked by the server at commit. */
  readonly preconditioned: Array<{
    readonly collection: string;
    readonly documentId: string;
  }> = [];

  constructor(
    private readonly transaction: Transaction,
    private readonly db: Firestore,
  ) {}

  async get(
    collection: string,
    documentId: string,
  ): Promise<Record<string, unknown> | null> {
    return mapTransactionRead(async () => {
      const snap = await this.transaction.get(
        this.db.collection(collection).doc(documentId),
      );
      if (!snap.exists) {
        return null;
      }
      return normalise(snap.data(), documentId);
    });
  }

  async create(
    collection: string,
    documentId: string,
    data: Record<string, unknown>,
    options?: { readonly skipExistenceRead?: boolean },
  ): Promise<void> {
    const ref = this.db.collection(collection).doc(documentId);
    if (!options?.skipExistenceRead) {
      const snap = await mapTransactionRead(() => this.transaction.get(ref));
      if (snap.exists) {
        throw new FirestoreDuplicateIdException(collection, documentId);
      }
    }
    this.writes.recordWrite();
    this.transaction.create(ref, serialise(data));
  }

  async set(
    collection: string,
    documentId: string,
    data: Record<string, unknown>,
    merge = false,
    precondition?: FirestoreWritePrecondition,
  ): Promise<void> {
    this.writes.recordWrite();
    const ref = this.db.collection(collection).doc(documentId);
    const adminPrecondition = toAdminPrecondition(precondition, 'set');
    // Precondition is only valid on update/delete in the Admin SDK.
    if (adminPrecondition) {
      if (!merge) {
        throw new FirestoreInvalidPreconditionException(
          'Firestore preconditioned set requires merge: true (update semantics)',
        );
      }
      const [field, value, ...more] = updateArguments(data, adminPrecondition);
      this.transaction.update(ref, field, value, ...more);
      this.preconditioned.push({ collection, documentId });
      return;
    }
    this.transaction.set(ref, serialise(data), { merge });
  }

  async replaceFields(
    collection: string,
    documentId: string,
    data: Record<string, unknown>,
    fields: readonly string[],
  ): Promise<void> {
    this.writes.recordWrite();
    this.transaction.set(
      this.db.collection(collection).doc(documentId),
      ...replaceFieldsArguments(data, fields),
    );
  }

  async delete(
    collection: string,
    documentId: string,
    precondition?: FirestoreWritePrecondition,
  ): Promise<void> {
    this.writes.recordWrite();
    const ref = this.db.collection(collection).doc(documentId);
    const adminPrecondition = toAdminPrecondition(precondition, 'delete');
    if (adminPrecondition) {
      this.transaction.delete(ref, adminPrecondition);
      this.preconditioned.push({ collection, documentId });
    } else {
      this.transaction.delete(ref);
    }
  }

  async queryBranch(
    collection: string,
    options: FirestoreBranchQueryOptions,
  ): Promise<Record<string, unknown>[]> {
    return mapTransactionRead(() =>
      this.queryBranchUnmapped(collection, options),
    );
  }

  private async queryBranchUnmapped(
    collection: string,
    options: FirestoreBranchQueryOptions,
  ): Promise<Record<string, unknown>[]> {
    const branch = options.branch;
    const skip = options.skip ?? 0;
    const take = options.take;
    const reconciled = reconcileOrderByWithInequality(branch, options.orderBy);
    const pushLimit =
      branch.postFilters.length === 0 && !reconciled.clientReorder;

    if (branch.documentId !== undefined || branch.documentIds !== undefined) {
      const rows = await this.loadBranchRows(collection, branch);
      const filtered = applyFirestorePostFilters(
        applyFirestoreFilters(rows, branch.filters),
        branch.postFilters,
      );
      const ordered = sortFirestoreRows(filtered, options.orderBy);
      const sliced = ordered.slice(skip);
      return typeof take === 'number' && take > 0
        ? sliced.slice(0, take)
        : sliced;
    }

    let query = buildCollectionQuery(this.db, collection, branch);
    if (reconciled.serverOrderBy) {
      for (const clause of reconciled.serverOrderBy) {
        query = query.orderBy(clause.field, clause.direction);
      }
    }

    if (!pushLimit) {
      const snapshot = await this.transaction.get(query);
      const rows = snapshot.docs.map((doc) => normalise(doc.data(), doc.id));
      const filtered = applyFirestorePostFilters(rows, branch.postFilters);
      const ordered = reconciled.clientReorder
        ? sortFirestoreRows(filtered, options.orderBy)
        : filtered;
      const sliced = ordered.slice(skip);
      return typeof take === 'number' && take > 0
        ? sliced.slice(0, take)
        : sliced;
    }

    if (typeof take === 'number' && take > 0) {
      query = query.limit(skip + take);
    }
    const snapshot = await this.transaction.get(query);
    const rows = snapshot.docs.map((doc) => normalise(doc.data(), doc.id));
    return skip > 0 ? rows.slice(skip) : rows;
  }

  async countBranch(
    collection: string,
    branch: FirestoreQueryBranch,
  ): Promise<number> {
    const rows = await this.queryBranch(collection, { branch });
    return rows.length;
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

    const query = buildCollectionQuery(this.db, collection, branch);
    const snapshot = await this.transaction.get(query);
    return snapshot.docs.map((doc) => normalise(doc.data(), doc.id));
  }
}

function buildCollectionQuery(
  db: Firestore,
  collection: string,
  branch: FirestoreQueryBranch,
): Query {
  let query: Query = db.collection(collection);

  for (const filter of branch.filters) {
    query = query.where(
      filter.field,
      filter.op as FirestoreFilterOp,
      filter.value,
    );
  }

  return query;
}

/** Options for {@link AdminFirestoreBackend}. */
export interface AdminFirestoreBackendOptions {
  /** A named Firestore database; omit for the project's default one. */
  readonly databaseId?: string;
}

const DEFAULT_DATABASE_ID = '(default)';

export class AdminFirestoreBackend implements FirestoreBackend {
  private readonly databaseId: string | undefined;

  constructor(options: AdminFirestoreBackendOptions = {}) {
    this.databaseId = options.databaseId;
  }

  /**
   * `<project>/<database>`. The app name stands in for the project when the
   * app was initialized without a `projectId` option.
   */
  get identity(): string {
    const app = getApp();
    const project = app.options.projectId ?? app.name;
    return `${project}/${this.databaseId ?? DEFAULT_DATABASE_ID}`;
  }

  private db() {
    return this.databaseId === undefined
      ? getFirestore(getApp())
      : getFirestore(getApp(), this.databaseId);
  }

  async get(
    collection: string,
    documentId: string,
  ): Promise<Record<string, unknown> | null> {
    const snap = await this.db().collection(collection).doc(documentId).get();
    if (!snap.exists) {
      return null;
    }
    return normalise(snap.data(), documentId);
  }

  async set(
    collection: string,
    documentId: string,
    data: Record<string, unknown>,
    merge = false,
    precondition?: FirestoreWritePrecondition,
  ): Promise<void> {
    try {
      const ref = this.db().collection(collection).doc(documentId);
      const adminPrecondition = toAdminPrecondition(precondition, 'set');
      // Precondition is only valid on update/delete in the Admin SDK.
      if (adminPrecondition) {
        if (!merge) {
          throw new FirestoreInvalidPreconditionException(
            'Firestore preconditioned set requires merge: true (update semantics)',
          );
        }
        await updateDocument(ref, data, adminPrecondition);
        return;
      }
      await ref.set(serialise(data), { merge });
    } catch (error) {
      if (error instanceof FirestoreInvalidPreconditionException) {
        throw error;
      }
      if (isPreconditionedWriteFailure(error, precondition)) {
        throw new FirestorePreconditionFailedException(collection, documentId);
      }
      throw error;
    }
  }

  async create(
    collection: string,
    documentId: string,
    data: Record<string, unknown>,
    _options?: { readonly skipExistenceRead?: boolean },
  ): Promise<void> {
    try {
      await this.db()
        .collection(collection)
        .doc(documentId)
        .create(serialise(data));
    } catch (error) {
      if (isAlreadyExistsError(error)) {
        throw new FirestoreDuplicateIdException(collection, documentId);
      }
      throw error;
    }
  }

  async replaceFields(
    collection: string,
    documentId: string,
    data: Record<string, unknown>,
    fields: readonly string[],
  ): Promise<void> {
    await this.db()
      .collection(collection)
      .doc(documentId)
      .set(...replaceFieldsArguments(data, fields));
  }

  async delete(
    collection: string,
    documentId: string,
    precondition?: FirestoreWritePrecondition,
  ): Promise<void> {
    try {
      const ref = this.db().collection(collection).doc(documentId);
      const adminPrecondition = toAdminPrecondition(precondition, 'delete');
      if (adminPrecondition) {
        await ref.delete(adminPrecondition);
      } else {
        await ref.delete();
      }
    } catch (error) {
      if (isPreconditionedWriteFailure(error, precondition)) {
        throw new FirestorePreconditionFailedException(collection, documentId);
      }
      throw error;
    }
  }

  async queryBranch(
    collection: string,
    options: FirestoreBranchQueryOptions,
  ): Promise<Record<string, unknown>[]> {
    const branch = options.branch;
    const skip = options.skip ?? 0;
    const take = options.take;
    const reconciled = reconcileOrderByWithInequality(branch, options.orderBy);
    const pushLimit =
      branch.postFilters.length === 0 && !reconciled.clientReorder;

    if (branch.documentId !== undefined || branch.documentIds !== undefined) {
      const rows = await this.loadBranchRows(collection, branch);
      const filtered = applyFirestorePostFilters(
        applyFirestoreFilters(rows, branch.filters),
        branch.postFilters,
      );
      const ordered = sortFirestoreRows(filtered, options.orderBy);
      const sliced = ordered.slice(skip);
      return typeof take === 'number' && take > 0
        ? sliced.slice(0, take)
        : sliced;
    }

    if (!pushLimit) {
      const query = this.buildOrderedQuery(
        collection,
        branch,
        reconciled.serverOrderBy,
      );
      const snapshot = await query.get();
      const rows = snapshot.docs.map((doc) => normalise(doc.data(), doc.id));
      const filtered = applyFirestorePostFilters(rows, branch.postFilters);
      const ordered = reconciled.clientReorder
        ? sortFirestoreRows(filtered, options.orderBy)
        : filtered;
      const sliced = ordered.slice(skip);
      return typeof take === 'number' && take > 0
        ? sliced.slice(0, take)
        : sliced;
    }

    let query = this.buildOrderedQuery(
      collection,
      branch,
      reconciled.serverOrderBy,
    );
    if (typeof take === 'number' && take > 0) {
      query = query.limit(skip + take);
    }
    const snapshot = await query.get();
    const rows = snapshot.docs.map((doc) => normalise(doc.data(), doc.id));
    return skip > 0 ? rows.slice(skip) : rows;
  }

  async countBranch(
    collection: string,
    branch: FirestoreQueryBranch,
  ): Promise<number> {
    if (
      branch.postFilters.length > 0 ||
      branch.documentId !== undefined ||
      branch.documentIds !== undefined
    ) {
      const rows = await this.loadBranchRows(collection, branch);
      return applyFirestorePostFilters(
        applyFirestoreFilters(rows, branch.filters),
        branch.postFilters,
      ).length;
    }

    const query = buildCollectionQuery(this.db(), collection, branch);
    const snapshot = await query.count().get();
    return snapshot.data().count;
  }

  async runTransaction<T>(
    fn: (tx: FirestoreTransactionHandle) => Promise<T>,
  ): Promise<T> {
    const db = this.db();
    let attempt: AdminFirestoreTransactionHandle | undefined;
    let committing = false;
    try {
      return await db.runTransaction(async (transaction) => {
        committing = false;
        attempt = new AdminFirestoreTransactionHandle(transaction, db);
        const result = await fn(attempt);
        committing = true;
        return result;
      });
    } catch (error) {
      // Preconditions on transactional writes are checked when the SDK
      // commits, after `fn` returned; translate that failure here, as the
      // non-transactional `set` / `delete` do. Errors thrown by `fn` itself
      // (including reads) pass through untouched.
      const written = attempt?.preconditioned ?? [];
      if (
        committing &&
        written.length > 0 &&
        isPreconditionedWriteFailure(error, {})
      ) {
        const [first] = written;
        const sameCollection = written.every(
          (write) => write.collection === first.collection,
        );
        throw new FirestorePreconditionFailedException(
          sameCollection ? first.collection : 'unknown',
          written.length === 1 ? first.documentId : 'unknown',
        );
      }
      throw error;
    }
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

    const db = this.db();
    const batch = db.batch();
    for (const operation of operations) {
      const ref = db.collection(operation.collection).doc(operation.id);
      if (operation.op === 'create') {
        batch.create(ref, serialise(operation.data));
      } else {
        batch.delete(ref);
      }
    }

    try {
      await batch.commit();
    } catch (error) {
      if (isAlreadyExistsError(error)) {
        const createOps = operations.filter((op) => op.op === 'create');
        // Admin batch.commit does not say which create collided; only name
        // the id when the batch had a single create.
        if (createOps.length === 1) {
          throw new FirestoreDuplicateIdException(
            createOps[0].collection,
            createOps[0].id,
          );
        }
        throw new FirestoreDuplicateIdException(
          createOps[0]?.collection ?? 'unknown',
          'unknown',
        );
      }
      throw error;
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
      if (branch.documentIds.length === 0) return [];
      const collectionRef = this.db().collection(collection);
      const rows: Record<string, unknown>[] = [];
      for (
        let index = 0;
        index < branch.documentIds.length;
        index += GET_ALL_CHUNK
      ) {
        const refs = branch.documentIds
          .slice(index, index + GET_ALL_CHUNK)
          .map((documentId) => collectionRef.doc(documentId));
        const snapshots = await this.db().getAll(...refs);
        for (const snapshot of snapshots) {
          if (snapshot.exists) {
            rows.push(normalise(snapshot.data(), snapshot.id));
          }
        }
      }
      return rows;
    }

    const query = buildCollectionQuery(this.db(), collection, branch);
    const snapshot = await query.get();
    return snapshot.docs.map((doc) => normalise(doc.data(), doc.id));
  }

  private buildOrderedQuery(
    collection: string,
    branch: FirestoreQueryBranch,
    orderBy: readonly FirestoreOrderBy[] | undefined,
  ): Query {
    let query = buildCollectionQuery(this.db(), collection, branch);
    if (orderBy) {
      for (const clause of orderBy) {
        query = query.orderBy(clause.field, clause.direction);
      }
    }
    return query;
  }
}
