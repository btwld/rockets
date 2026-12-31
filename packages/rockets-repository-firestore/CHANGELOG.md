# Changelog

## Unreleased

### Changed

- `defineFirestoreRepository` returns an adapter with `relationsOf`, which core uses
  to apply a related entity's row scope.
- **Breaking:** an empty filter (`Where.or()` with
  no arguments, a compound with no conditions, `Where.never()`) matches no
  documents and reads nothing from the backend.
- **Breaking:** creating a document whose id exists throws upstream's
  `EntityAlreadyExistsException` (`ENTITY_ALREADY_EXISTS`) instead of
  `FirestoreDuplicateIdException` (`FIRESTORE_DUPLICATE_ID_ERROR`). The
  status is still `409`. A create that loses a race to another writer still
  throws `FirestoreDuplicateIdException`.
- **Breaking:** Concepta `8.0.0-alpha.16`. `defineFirestoreRepository`
  returns an adapter with `register(entities)`, and
  `FirestoreRepositoryModule.register` replaces `forRoot` / `forFeature`.
  Relations are declared with `defineFirestoreEntity({ relations })`.
  Ordering by a nested path is refused, and so is an update or replace
  whose entity argument is already soft-deleted (restore it first). The
  check reads the entity the caller passes, not the stored document: a
  replace given a copy read before the row was soft-deleted writes that
  copy's soft-delete value back, which restores the row.
- **Breaking:** Node `^22.14.0 || >=24.11.0` is the minimum supported runtime
  (was `>=20.19.0`). Upgrade Node before updating.
- **Breaking:** entities declare their stored fields. The adapter used to
  list a class's prototype properties, which holds nothing for declared
  fields, so the repository reported no columns; upstream's next release
  refuses unknown columns. A hand-written class calls
  `defineFirestoreEntity(Entity, { columns, softDeleteField? })`; a class
  with no declaration fails the boot. Reads return exactly the declared
  fields and honour `select`. A field a document lacks reads as its zod
  `.default()` or `null`; update and upsert results carry only the fields
  they were given. The soft-delete field is no longer guessed from
  `dateRemoved` / `deletedAt`: an entity that stores one of them and names no
  `softDeleteField` logs a warning at boot.
  `FIRESTORE_DEFAULT_SOFT_DELETE_FIELD` / `FIRESTORE_ALT_SOFT_DELETE_FIELD`
  are removed.
- **Breaking:** `FIRESTORE_BACKEND` is removed. Pass the backend you
  constructed to `runInFirestoreTransaction` instead of injecting it.
- **Breaking:** `FirestoreBackend` gains a readonly `identity` naming its
  database. Transaction keys and the adapter name follow it, so backends for
  the same database share a transaction and two databases never do.
- **Breaking:** `replace` keeps stored fields the entity does not declare.
  Reads leave those fields out, so replacing the whole document deleted data
  the caller never saw. A declared field the payload omits is still removed.
  `FirestoreBackend` and `FirestoreTransactionHandle` gain `replaceFields`,
  which a custom backend must implement.

### Added

- `@concepta/rockets-repository-firestore/zod`: `firestoreZodEntityCompiler`
  compiles a zod schema into an entity and declares its fields, soft-delete
  field and collection (`table`). It rejects what the adapter cannot honour:
  `f.version()`, `f.createdAt()` / `f.updatedAt()`, unique fields, `hasMany`,
  joined relations, `onDelete`, and a primary key other than `id`.
- `defineFirestoreRepository({ databaseId })` and
  `new AdminFirestoreBackend({ databaseId })` open a named database.

Migrate by declaring each hand-written entity's columns with
`defineFirestoreEntity`, and replace `inject: [FIRESTORE_BACKEND]` with the
backend you constructed. An entity that soft-deletes through a `dateRemoved`
or `deletedAt` field must now name it with `softDeleteField`: without it,
lists and reads stop hiding soft-deleted documents and `delete` fails.

### Fixed

- `updateWithPrecondition` now applies the same write scope, key check and
  soft-delete guard as `update`.

## 0.1.0-alpha.4 - 2026-12-29

### Security

- Firestore dynamic repository providers now require and forward the upstream
  `HookResolverService`, so `OwnerStampHook`, `TenantStampHook`, and
  `PathScopeHook` run instead of silently passing attacker-controlled filters
  and payloads through.
  `FirestoreRepositoryModule` imports the core hook feature automatically.
  Direct `new FirestoreRepository(options, hookResolver)` callers must pass the
  resolver as the second argument; construction now fails closed without it.

### Fixed

- `update`, `softDelete`, and `restore` write only what changed: the
  hook-adjusted patch for `update`, the soft-delete marker for the other two.
  They used to write the caller's whole loaded entity back, so two readers
  editing different fields lost one edit. `id` is never written (it is the
  document id), and an omitted (`undefined`) field, nested or not, is not
  written. Nested maps deep-merge whether or not a precondition is given
  (`updateWithPrecondition` used to replace a map-valued field wholesale); an
  explicit empty map still replaces the field. A key containing a dot is one
  field name, as in `set({ merge: true })`; `increment(entity, 'stats.n', …)`
  still takes a path.
- These three paths now require the document to exist. A document removed
  between read and write fails with `FirestorePreconditionFailedException`
  instead of being recreated from the stale entity, including when a
  transaction commits. A precondition with `exists` or `lastUpdateTime`
  replaces that default; an empty `{}` does not. A patch with nothing to
  write is still sent as a conditional write that changes nothing, so its
  precondition is checked without a read.
- The returned entity is the caller's entity with the patch applied and the
  resolved `id`, computed without reading the document back (Firestore
  forbids reads after writes inside a transaction). Increments resolve
  against the caller's value. Fields another writer changed are kept in
  storage but are not reflected in the return value.
- `FirestoreWritePrecondition.lastUpdateTime` also accepts
  `{ seconds, nanoseconds }` (an Admin `Timestamp` fits). A `Date` keeps only
  milliseconds, so it could never match a Firestore update time with a
  sub-millisecond part. `Date` is still accepted. Code that reads
  `lastUpdateTime` must now narrow it (`instanceof Date`) before calling
  `getTime()`. Both backends reject a time outside Firestore's range, or with
  non-integer or out-of-range parts, with
  `FirestoreInvalidPreconditionException` before checking existence.
- A precondition the Admin server rejects at transaction commit surfaces as
  `FirestorePreconditionFailedException` instead of a raw gRPC error.
- `InMemoryFirestoreBackend` matches the Admin SDK more closely: merge writes
  deep-merge nested maps. Update times are nanosecond-precise and strictly
  increasing per backend, so two writes in the same millisecond no longer share
  an update time. A write that leaves the data unchanged keeps the update time,
  as Firestore does.

## 0.1.0-alpha.3 - 2026-09-23

### Release preparation

- No changes in this package; released in lockstep with
  `@concepta/rockets-core` `0.1.0-alpha.3`.

## 0.1.0-alpha.2 - 2026-09-17

### Documentation

- This package's README examples are complete files, compiled, booted and
  probed by `yarn docs:check`; the published `0.1.0-alpha.1` tarball carried
  the previous text, which npm cannot replace in place.

## 0.1.0-alpha.1 - 2026-09-16

### Breaking — data migration required

- **Soft-delete exclusion moved server-side (issue #44 P1-4).** Default
  `find` / `count` now send `softDeleteField == null` to Firestore instead of
  filtering in memory, which restores `limit()` and the `count()`
  aggregation for every soft-deletable entity. Two consequences:
  - **Existing documents that do not carry the field become invisible** to
    default lists (Firestore equality never matches a missing field). Run
    `backfillSoftDeleteNull` (or the Admin `stream()` + `BulkWriter` recipe in
    the README) **before** deploying this version.
  - Lists that combine soft delete with another predicate or `orderBy` now
    need a **composite index**; without it Firestore returns
    `FAILED_PRECONDITION`. See `firestore.indexes.example.json`. The emulator
    does not validate indexes, so a green suite does not prove this.

  The adapter writes the marker on `create`, on `upsert` that lands on a new
  document, and on `replace` when the document is missing / legacy. `replace`
  preserves deletion when the loaded entity (or a live read for hand-built
  entities / `dateRemoved: undefined`) carries the marker. `update` and
  `upsert` over an existing document never invent it, so soft-deleted rows
  are not resurrected.

### Added

- **Transactions (issue #44 P1-1).** `FirestoreBackend.runTransaction` for
  callback-shaped atomic units; `runInFirestoreTransaction` /
  `FirestoreRepository.transaction` keep the body inside the SDK callback
  (retries re-execute); `FIRESTORE_BACKEND` is exported from `forFeature`;
  `transactionFactories` registered so `TransactionScope` /
  `transactional: true` is supported (imperative bridge refuses retries and
  logs a one-time warning); every `do*` method threads ambient /
  `options.ctx` into the transaction. Transactional `create` maps duplicate
  ids to `FirestoreDuplicateIdException`; transactional queries push
  `limit()`. Nested `runInFirestoreTransaction` joins the ambient handle on
  the same backend and throws `FIRESTORE_TRANSACTION_BACKEND_MISMATCH`
  across backends; the ambient handle is bound to its backend.
- **Atomic increment / precondition (P1-2).** `firestoreIncrement(delta)`
  sentinel + optional `FirestoreWritePrecondition` on `set`/`delete`;
  `FirestoreRepository.increment(...)` writes only the counter field
  (defaults to `exists: true`, returns `void`; pass
  `{ precondition: undefined }` to opt out). `updateWithPrecondition`
  exposes CAS without casting. Public typed exceptions:
  `FirestoreInvalidPreconditionException`,
  `FirestoreInvalidDocumentIdException`,
  `FirestoreBatchWriteLimitExceededException`.
- **Deterministic document ids (P1-3 tier 1).** Manual opt-in via
  `uniqueDocumentIdField` or single-column `uniqueConstraints` on
  `forFeature` registration (composite unique refuses at boot). Document ids
  are validated against Firestore rules (UTF-8 byte length, `.` / `..`,
  `__*__`, `/`). Zod / `db.unique` schema metadata is **not** auto-wired yet
  — `f.string({ unique: true })` is ignored until a follow-up wires schema →
  provider options.
- **Inequality orderBy reconcile (P1-5).** Every inequality field is
  promoted ahead of the caller's `orderBy` when the leading set does not
  already contain them (any order among inequalities keeps `limit()`
  pushdown); otherwise local sort (full matching set read).
- **WriteBatch for createMany/deleteMany (P1-6).** Atomic batches of ≤500
  outside transactions; sequential inside ambient txs. Enforced
  `FIRESTORE_MAX_TRANSACTION_WRITES` / `FIRESTORE_MAX_BATCH_WRITES` (500).
  Multi-create batch duplicate collisions report document id `"unknown"`
  (Admin does not name the colliding op). Soft-deletable reads after a write
  in a transaction throw `FirestoreTransactionReadAfterWriteException`.
  Transactional `createMany` hoists existence reads before writes so N≥2
  does not hit read-after-write.
- `adminStreamBackfillSoftDeleteNull` (BulkWriter stream) for large
  collections; `backfillSoftDeleteNull` remains for small / in-memory.
- Full `WhereOperator` coverage (EQ, NE, comparisons, IN, NIN, null checks,
  string matchers, BETWEEN) with Firestore-native or post-filter execution.
- OR support via `RepositoryAdapter.toDnf()`.
- `skip` / `take` pagination — `orderBy` + `limit(skip + take)` pushed to the
  Firestore Admin SDK so reads scale with the page, not the collection.
- Efficient `count` / `findAndCount` (aggregation when possible).
- Soft delete / restore when `dateRemoved` or `deletedAt` exists on the entity.
- `withDeleted` on find options.
- Exported `ensureFirebaseAdminApp()` for shared Admin bootstrap with auth.

### Release preparation

- Package manifest set to `0.1.0-alpha.1`; registry publication is
  pending.

### Changed

- **The transaction dirty flag is gone.** `FirestoreTransaction.markDirty()`
  / `isDirty` and the repository's private `markDirty` are removed:
  upstream `8.0.0-alpha.10` dropped the same pair from `TypeOrmTransaction`
  and `TypeOrmRepository`, and nothing ever read the flag. It also removed
  `TransactionManager.get()`, which was the only way to reach the
  transaction without starting one.

- `FirestoreRepositoryModule.forRoot({ entities, backend? })` — global bootstrap
  with Admin validation (mirrors `TypeOrmModule.forRoot({ entities })` shape).
  `defineFirestoreRepository().forRoot()` delegates here.
- Backend API: `query()` replaced by `queryBranch()` / `countBranch()` with
  structured query plans.
- Backend API now requires `create()`, providing atomic single-document create
  semantics that reject duplicate ids. `createMany()` remains sequential and
  non-atomic if a later create fails.
- Document-id `EQ` / `IN` predicates compose with ownership and other filters;
  contradictory id predicates resolve to an empty result.
- Generated ids are persisted and returned from `upsert`, and every order
  clause participates in deterministic sorting.
- Admin SDK and in-memory backends share the same local filter and sort
  semantics for direct document lookups and post-filtered queries.
- Unicode map-key ordering in local and post-filter sorts now matches
  Firestore ordering.
- Document-id `IN` accepts at most 500 ids and uses one Admin SDK `getAll`
  request; pagination is applied after all requested ids are fetched.
- README documents supported features and Firestore platform limits.
