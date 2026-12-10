import { FirestoreInvalidPreconditionException } from '../exceptions/firestore-invalid-precondition.exception';

/**
 * Sentinel for Admin `FieldValue.increment(delta)`.
 *
 * Pass through repository patches / backend `set` data; Admin serialises to
 * the native FieldValue, InMemory applies the delta numerically.
 */
export type FirestoreIncrementSentinel = {
  readonly __firestoreIncrement: number;
};

export function firestoreIncrement(delta: number): FirestoreIncrementSentinel {
  return { __firestoreIncrement: delta };
}

export function isFirestoreIncrementSentinel(
  value: unknown,
): value is FirestoreIncrementSentinel {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__firestoreIncrement' in value &&
    typeof (value as FirestoreIncrementSentinel).__firestoreIncrement ===
      'number'
  );
}

/**
 * A Firestore timestamp as whole seconds plus nanoseconds — the shape of the
 * Admin SDK `Timestamp` (`snapshot.updateTime`, `WriteResult.writeTime`),
 * which satisfies it structurally.
 *
 * Firestore update times carry microsecond precision. A `Date` keeps only
 * milliseconds, so a `lastUpdateTime` built from one cannot match a document
 * whose update time has a sub-millisecond part; pass the timestamp itself.
 */
export interface FirestoreTimestampLike {
  readonly seconds: number;
  readonly nanoseconds: number;
}

/**
 * Optional write precondition (Admin `Precondition`).
 *
 * Prefer transactions for contended leases; this is the non-transactional
 * CAS path for heartbeats and simple counters. `lastUpdateTime` accepts a
 * `Date` for compatibility; prefer a {@link FirestoreTimestampLike}, which
 * is compared to the nanosecond.
 */
export interface FirestoreWritePrecondition {
  readonly lastUpdateTime?: Date | FirestoreTimestampLike;
  readonly exists?: boolean;
}

const NANOS_PER_MILLI = 1_000_000;
const MAX_NANOS = 999_999_999;

/**
 * Validated seconds/nanoseconds of a `lastUpdateTime`. A `Date` contributes
 * its milliseconds; a {@link FirestoreTimestampLike} is taken as is. Shared
 * by both backends so the in-memory one needs no Admin SDK.
 */
export function toFirestoreTimestampParts(
  value: Date | FirestoreTimestampLike,
): FirestoreTimestampLike {
  if (value instanceof Date) {
    const millis = value.getTime();
    if (!Number.isFinite(millis)) {
      throw new FirestoreInvalidPreconditionException(
        'Firestore lastUpdateTime is an invalid Date',
      );
    }
    const seconds = Math.floor(millis / 1000);
    return {
      seconds,
      nanoseconds: (millis - seconds * 1000) * NANOS_PER_MILLI,
    };
  }
  const { seconds, nanoseconds } = value;
  if (
    !Number.isSafeInteger(seconds) ||
    !Number.isInteger(nanoseconds) ||
    nanoseconds < 0 ||
    nanoseconds > MAX_NANOS
  ) {
    throw new FirestoreInvalidPreconditionException(
      'Firestore lastUpdateTime needs integer seconds and nanoseconds in [0, 999999999]',
    );
  }
  return { seconds, nanoseconds };
}
