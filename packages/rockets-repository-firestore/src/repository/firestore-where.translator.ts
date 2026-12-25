import {
  isArrayCondition,
  isNullaryCondition,
  isPairCondition,
  isWhereCompound,
  isWhereCondition,
  isWhereNever,
  WhereCompoundOperator,
  WhereOperator,
  type WhereClause,
  type WhereCondition,
  type WhereConditionScalar,
  type WhereConditionText,
} from '@concepta/nestjs-repository';

import type {
  FirestoreFilterOp,
  FirestorePostFilter,
  FirestoreQueryBranch,
  FirestoreQueryFilter,
} from '../interfaces/firestore-query.interface';

const RANGE_OPS: ReadonlySet<FirestoreFilterOp> = new Set([
  '<',
  '<=',
  '>',
  '>=',
  '!=',
]);

/**
 * Translates the output of `RepositoryAdapter.toDnf` into Firestore branches.
 * A branch holding `Where.never()` matches nothing and yields no branch, so
 * an all-false clause yields `[]` and the query runners return empty without
 * a backend read. Never narrow the leaves to conditions first: dropping the
 * sentinel would leave an unrestricted branch.
 */
export function translateDnf(
  dnf: readonly (readonly WhereClause[])[],
): FirestoreQueryBranch[] {
  return dnf.flatMap((leaves) =>
    leaves.some(isWhereNever) ? [] : [translateDnfBranch(leaves)],
  );
}

/** Builds one conjunctive branch from DNF conditions (use with `RepositoryAdapter.toDnf`). */
export function translateDnfBranch(
  conditions: readonly WhereClause[],
): FirestoreQueryBranch {
  return mergeAndBranch(conditions);
}

/** @deprecated Prefer `toDnf` + {@link translateDnf} in the repository. */
export function translateWhereClause(
  clause?: WhereClause,
): FirestoreQueryBranch[] {
  if (!clause) {
    return [{ filters: [], postFilters: [] }];
  }

  // An explicit empty predicate matches nothing — it must not fall through
  // to the unrestricted branch at the end.
  if (isFalseClause(clause)) {
    return [];
  }

  if (
    isWhereCompound(clause) &&
    clause.operator === WhereCompoundOperator.AND
  ) {
    return clause.conditions.some(isFalseClause)
      ? []
      : [mergeAndBranch(clause.conditions)];
  }

  if (
    isWhereCondition(clause) &&
    !isNullaryCondition(clause) &&
    !isArrayCondition(clause) &&
    !isPairCondition(clause)
  ) {
    return [translateScalarCondition(clause)];
  }

  if (isWhereCondition(clause)) {
    return [translateCondition(clause)];
  }

  if (isWhereCompound(clause) && clause.operator === WhereCompoundOperator.OR) {
    return clause.conditions.flatMap((child) => translateWhereClause(child));
  }

  return [{ filters: [], postFilters: [] }];
}

/** `Where.never()`, or a compound with no operands (empty OR / empty AND). */
function isFalseClause(clause: WhereClause): boolean {
  return (
    isWhereNever(clause) ||
    (isWhereCompound(clause) && clause.conditions.length === 0)
  );
}

function mergeAndBranch(
  conditions: readonly WhereClause[],
): FirestoreQueryBranch {
  const merged: FirestoreQueryFilter[] = [];
  const postFilters: FirestorePostFilter[] = [];
  let candidateDocumentIds: string[] | undefined;

  for (const child of conditions) {
    if (isWhereCondition(child)) {
      const branch = translateCondition(child);
      const childDocumentIds =
        branch.documentId !== undefined
          ? [branch.documentId]
          : branch.documentIds;
      if (childDocumentIds !== undefined) {
        candidateDocumentIds = intersectDocumentIds(
          candidateDocumentIds,
          childDocumentIds,
        );
      }
      merged.push(...branch.filters);
      postFilters.push(...branch.postFilters);
      continue;
    }
    if (isWhereNever(child)) {
      throw new Error(
        'Firestore adapter: a Where.never() branch matches nothing; translate it with translateDnf().',
      );
    }
    throw new Error(
      'Firestore adapter: nested compounds inside AND must be flattened via RepositoryAdapter.toDnf().',
    );
  }

  assertFirestoreFilterRules(merged);

  return {
    ...selectDocuments(candidateDocumentIds),
    filters: merged,
    postFilters,
  };
}

function selectDocuments(
  candidateDocumentIds: readonly string[] | undefined,
): Pick<FirestoreQueryBranch, 'documentId' | 'documentIds'> {
  if (candidateDocumentIds === undefined) return {};
  return candidateDocumentIds.length === 1
    ? { documentId: candidateDocumentIds[0] }
    : { documentIds: candidateDocumentIds };
}

function intersectDocumentIds(
  current: readonly string[] | undefined,
  incoming: readonly string[],
): string[] {
  const uniqueIncoming = [...new Set(incoming)];
  if (current === undefined) return uniqueIncoming;
  const allowed = new Set(uniqueIncoming);
  return current.filter((id) => allowed.has(id));
}

function readScalarValue(condition: WhereConditionScalar): unknown {
  return condition.value;
}

function readArrayValue(condition: WhereCondition): unknown[] {
  if (!isArrayCondition(condition)) {
    throw new Error('Firestore adapter: expected an array condition.');
  }
  return condition.value;
}

function translateCondition(condition: WhereCondition): FirestoreQueryBranch {
  if (condition.field === 'id') {
    return translateIdCondition(condition);
  }

  if (isNullaryCondition(condition)) {
    return translateNullaryCondition(condition);
  }

  if (isArrayCondition(condition)) {
    return translateArrayCondition(condition);
  }

  if (isPairCondition(condition)) {
    return {
      filters: [],
      postFilters: [
        {
          kind: 'between',
          field: condition.field,
          min: condition.value[0],
          max: condition.value[1],
        },
      ],
    };
  }

  return translateScalarCondition(condition);
}

function translateIdCondition(condition: WhereCondition): FirestoreQueryBranch {
  switch (condition.operator) {
    case WhereOperator.EQ:
      return {
        documentId: readDocumentId(
          readScalarValue(condition as WhereConditionScalar),
        ),
        filters: [],
        postFilters: [],
      };
    case WhereOperator.IN: {
      const rawValues = asArray(readArrayValue(condition));
      const values = rawValues.map(readDocumentId);
      return {
        documentIds: values,
        filters: [],
        postFilters: [],
      };
    }
    default:
      throw unsupportedOperator(condition.operator, condition.field);
  }
}

function readDocumentId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(
      'Firestore adapter: document ids must be non-empty string values.',
    );
  }
  return value;
}

function translateNullaryCondition(
  condition: WhereCondition,
): FirestoreQueryBranch {
  if (condition.operator === WhereOperator.IS_NULL) {
    return {
      filters: [],
      postFilters: [{ kind: 'is_null', field: condition.field }],
    };
  }
  if (condition.operator === WhereOperator.NOT_NULL) {
    return {
      filters: [{ field: condition.field, op: '!=', value: null }],
      postFilters: [{ kind: 'is_not_null', field: condition.field }],
    };
  }
  throw unsupportedOperator(condition.operator, condition.field);
}

function translateArrayCondition(
  condition: WhereCondition,
): FirestoreQueryBranch {
  const values = asArray(readArrayValue(condition));
  if (condition.operator === WhereOperator.IN) {
    if (values.length > 30) {
      throw new Error(
        `Firestore adapter: "in" supports at most 30 values (field "${condition.field}" has ${values.length}).`,
      );
    }
    return {
      filters: [{ field: condition.field, op: 'in', value: values }],
      postFilters: [],
    };
  }
  if (condition.operator === WhereOperator.NIN) {
    return {
      filters: [],
      postFilters: [{ kind: 'nin', field: condition.field, values }],
    };
  }
  throw unsupportedOperator(condition.operator, condition.field);
}

function translateScalarCondition(
  condition: WhereConditionScalar | WhereConditionText,
): FirestoreQueryBranch {
  const field = condition.field;
  const value = condition.value;
  // Read before the switch: the switch is exhaustive, so `condition` is
  // `never` in its default branch, which still guards untyped callers.
  const operator: string = condition.operator;

  switch (condition.operator) {
    case WhereOperator.EQ:
      return { filters: [{ field, op: '==', value }], postFilters: [] };
    case WhereOperator.NE:
      return { filters: [{ field, op: '!=', value }], postFilters: [] };
    case WhereOperator.GT:
      return { filters: [{ field, op: '>', value }], postFilters: [] };
    case WhereOperator.GTE:
      return { filters: [{ field, op: '>=', value }], postFilters: [] };
    case WhereOperator.LT:
      return { filters: [{ field, op: '<', value }], postFilters: [] };
    case WhereOperator.LTE:
      return { filters: [{ field, op: '<=', value }], postFilters: [] };
    case WhereOperator.CONTAINS:
      if (Array.isArray(value)) {
        return {
          filters: [{ field, op: 'array-contains', value }],
          postFilters: [],
        };
      }
      return {
        filters: [],
        postFilters: [{ kind: 'contains', field, value: String(value) }],
      };
    case WhereOperator.NCONTAINS:
      return {
        filters: [],
        postFilters: [{ kind: 'not_contains', field, value: String(value) }],
      };
    case WhereOperator.STARTS:
      return buildPrefixBranch(field, String(value));
    case WhereOperator.NSTARTS:
      return {
        filters: [],
        postFilters: [{ kind: 'not_starts', field, value: String(value) }],
      };
    case WhereOperator.ENDS:
      return {
        filters: [],
        postFilters: [{ kind: 'ends', field, value: String(value) }],
      };
    case WhereOperator.NENDS:
      return {
        filters: [],
        postFilters: [{ kind: 'not_ends', field, value: String(value) }],
      };
    default:
      throw unsupportedOperator(operator, field);
  }
}

/** Prefix range: `field >= value` AND `field < value + suffix`. */
function buildPrefixBranch(
  field: string,
  prefix: string,
): FirestoreQueryBranch {
  return {
    filters: [
      { field, op: '>=', value: prefix },
      { field, op: '<', value: `${prefix}\uf8ff` },
    ],
    postFilters: [],
  };
}

function assertFirestoreFilterRules(
  filters: readonly FirestoreQueryFilter[],
): void {
  const rangeFields = new Set<string>();
  for (const filter of filters) {
    if (RANGE_OPS.has(filter.op) && filter.op !== '!=') {
      rangeFields.add(filter.field);
    }
  }
  if (rangeFields.size > 1) {
    throw new Error(
      `Firestore adapter: range filters on multiple fields (${[
        ...rangeFields,
      ].join(', ')}) — use AND on one inequality field per query.`,
    );
  }
}

function asArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(
      'Firestore adapter: expected an array value for in/nin operator.',
    );
  }
  return value;
}

function unsupportedOperator(operator: string, field: string): Error {
  return new Error(
    `Firestore adapter: unsupported where operator "${operator}" on field "${field}".`,
  );
}
