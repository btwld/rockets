import {
  Injectable,
  type PlainLiteralObject,
  type Type,
  UnauthorizedException,
} from '@nestjs/common';
import { deriveEntityKey } from '../../common';
import { getActor } from '../../utils/get-actor.helper';
import {
  EntityHook,
  type EntityHookContext,
  type OwnedEntity,
  PassthroughEntityHookBase,
} from './entity-hook';
import { DEFAULT_OWNER_COLUMN } from './owner-scope.hook';

/**
 * Reusable repository hook that stamps the owner column from the current
 * actor on `Create` and `Update`. The actor is treated as the source of
 * truth: any client-supplied value for the owner column is silently
 * overwritten with `actor.id`, so spoofing another user is impossible.
 *
 * Use {@link OwnerStampHook.for}<E>() to bind the entity type and (if
 * needed) override the owner column.
 *
 * Pair with `OwnerScopeHook` to fully replace per-resource handler
 * overrides whose only responsibility was injecting `userId` from the
 * JWT.
 *
 * ## Behavior
 *
 * | Incoming `userId` field | Result                                    |
 * | ----------------------- | ----------------------------------------- |
 * | absent / empty          | stamped with `actor.id`                   |
 * | equals `actor.id`       | passes through unchanged                  |
 * | any other value         | overwritten with `actor.id`               |
 * | no actor in context     | `401 Unauthorized` (write requires actor) |
 *
 * ## Why this is not optional like `OwnerScopeHook`
 *
 * `OwnerScopeHook` no-ops on missing actor because public reads can
 * flow through. Writes can never legitimately reach the adapter without
 * an actor when this hook is wired — that means a route was incorrectly
 * marked `AuthPublic`, and we surface the misconfiguration instead of
 * silently writing rows with a missing/blank owner.
 */
@EntityHook()
@Injectable()
export class OwnerStampHook<
  E extends PlainLiteralObject,
> extends PassthroughEntityHookBase<E> {
  protected readonly ownerColumn: keyof E & string =
    DEFAULT_OWNER_COLUMN as keyof E & string;
  protected readonly stampOn: Required<OwnerStampHookOptions>['stampOn'] =
    'create-update';

  override beforeCreate(payload: E, ctx?: EntityHookContext): E {
    return this.stamp(payload, ctx);
  }

  override beforeUpdate(payload: E, ctx?: EntityHookContext): E {
    return this.stampWrite(payload, ctx);
  }

  /**
   * A PUT carries a whole row, so an owner column in the body would
   * otherwise land on the row unchecked — the same spoofing `beforeUpdate`
   * refuses, through a different verb.
   */
  override beforeReplace(payload: E, ctx?: EntityHookContext): E {
    return this.stampWrite(payload, ctx);
  }

  /**
   * `upsert` and `createMany` are contract methods, not routes — but they
   * write, so the owner column has to be stamped there too. Same rule as
   * create: a client-supplied value is overwritten, never trusted.
   */
  override beforeUpsert(payload: E, ctx?: EntityHookContext): E {
    return this.stampWrite(payload, ctx);
  }

  override beforeCreateMany(payload: E[], ctx?: EntityHookContext): E[] {
    return payload.map((row) => this.stamp(row, ctx));
  }

  private stampWrite(payload: E, ctx?: EntityHookContext): E {
    if (this.stampOn === 'create') {
      delete (payload as Record<string, unknown>)[this.ownerColumn];
      return payload;
    }
    return this.stamp(payload, ctx);
  }

  /**
   * Static factory that binds the entity AND the owner column on a
   * cached named subclass. Same caching semantics as
   * {@link OwnerScopeHook.for}. The entity is mandatory because the
   * resulting subclass is decorated with `@EntityHook({ entity })` to
   * fence the hook off from foreign-entity writes.
   */
  static for<E extends OwnedEntity>(
    entity: Type<E>,
    options?: OwnerStampHookOptions,
  ): Type<OwnerStampHook<E>>;
  static for<E extends PlainLiteralObject, C extends keyof E & string>(
    entity: Type<E>,
    column: C & (E[C] extends string ? C : never),
    options?: OwnerStampHookOptions,
  ): Type<OwnerStampHook<E>>;
  static for(
    entity: Type<PlainLiteralObject>,
    columnOrOptions: string | OwnerStampHookOptions = DEFAULT_OWNER_COLUMN,
    maybeOptions: OwnerStampHookOptions = {},
  ): Type<OwnerStampHook<PlainLiteralObject>> {
    const column =
      typeof columnOrOptions === 'string'
        ? columnOrOptions
        : DEFAULT_OWNER_COLUMN;
    const options =
      typeof columnOrOptions === 'string' ? maybeOptions : columnOrOptions;
    return getOwnerStampSubclass(entity, column, options);
  }

  private stamp(payload: E, ctx?: EntityHookContext): E {
    const actor = getActor(ctx);
    if (!actor?.id) {
      throw new UnauthorizedException(
        `${this.ownerColumn} stamping requires an authenticated actor`,
      );
    }

    // Mutate in-place. `@EntityHook()` now merges a returned object back
    // onto the payload, so returning one would work too — in-place is
    // kept because it is the shortest path to the single column this
    // hook owns. Any client-supplied value for `ownerColumn` is
    // overwritten by the actor's id.
    //
    // The runtime column name is opaque to TS (it can be any `string`
    // when bound via `OwnerStampHook.for<E>(column)`), so the indexed
    // assignment goes through a `Record<string, unknown>` view rather
    // than `payload[keyof E]`. The compile-time check that `column`
    // names a `string` field on `E` lives in `OwnerStampHook.for()`
    // overload signatures.
    const indexed: Record<string, unknown> = payload;
    indexed[this.ownerColumn] = actor.id;
    return payload;
  }
}

export interface OwnerStampHookOptions {
  readonly stampOn?: 'create' | 'create-update';
}

// WeakMap, not Map: the key is the entity CLASS. A strong-keyed cache
// would pin every entity (and its module closure) for the process
// lifetime. Matches schema-registry.ts / paginated-dto.factory.ts.
const ownerStampSubclassCache = new WeakMap<
  Type<PlainLiteralObject>,
  Map<string, Type<OwnerStampHook<PlainLiteralObject>>>
>();

/**
 * Not exported from the package entry: `defineResource` binds a record's
 * owner hook to the record key, which may differ from the class name.
 */
export function getOwnerStampSubclass(
  entity: Type<PlainLiteralObject>,
  column: string,
  options: OwnerStampHookOptions,
  entityKey: string = deriveEntityKey(entity),
): Type<OwnerStampHook<PlainLiteralObject>> {
  const stampOn = options.stampOn ?? 'create-update';
  const perEntity =
    ownerStampSubclassCache.get(entity) ??
    new Map<string, Type<OwnerStampHook<PlainLiteralObject>>>();
  const cacheKey = JSON.stringify([entityKey, column, stampOn]);
  const existing = perEntity.get(cacheKey);
  if (existing) return existing;

  // A key other than the derived one is part of the name.
  const className =
    entityKey === deriveEntityKey(entity)
      ? `OwnerStampHook_${entity.name}_${column}_${stampOn}`
      : `OwnerStampHook_${entity.name}_${entityKey}_${column}_${stampOn}`;
  const ctor = {
    [className]: class extends OwnerStampHook<PlainLiteralObject> {
      protected override readonly ownerColumn: string = column;
      protected override readonly stampOn = stampOn;
    },
  }[className] as Type<OwnerStampHook<PlainLiteralObject>>;

  EntityHook({ entity, entityKey })(ctor);
  Injectable()(ctor);

  perEntity.set(cacheKey, ctor);
  ownerStampSubclassCache.set(entity, perEntity);
  return ctor;
}
