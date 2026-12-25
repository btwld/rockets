import type { Type } from '@nestjs/common';
import type { ActionEnum } from '@concepta/nestjs-core';
import type { CanAccess } from '@concepta/nestjs-access-control';

/**
 * Action a grant checks. The built-in CRUD actions are upstream's
 * `ActionEnum` values (`create`, `read`, `update`, `delete`,
 * `softDelete`, `restore`); any other string is a custom verb
 * (`'transfer'`). A grant whose action no rule names is refused, so a
 * misspelt verb fails closed.
 */
export type ResourceAclAction = `${ActionEnum}` | (string & {});

/**
 * Resource-level access control for a bundle.
 *
 * `resource` is the subject the app's grants name
 * (`{ 'role:user': [{ action: 'read', subject: 'pet' }] }`). `query` is
 * the `CanAccess` service that decides record-level questions such as
 * ownership; the framework registers it with `AccessControlModule` so
 * apps stop forgetting the `queryServices` entry.
 */
export interface ResourceAclConfig {
  /** Subject the app's grants name (e.g. `'pet'`). */
  readonly resource: string;
  /** Default `CanAccess` service for this bundle's routes. */
  readonly query?: Type<CanAccess>;
}

/**
 * Per-operation access control.
 *
 * - omitted — inherit the action implied by the operation (CRUD only).
 * - `false` — authenticated, explicitly ungranted. Writes
 *   `@AccessControlExempt`, so the route audit's `requireAcl` sees the
 *   omission as written down, not merely forgotten.
 * - an action — grant that action against the resource-level name.
 * - an object — the same, with a `CanAccess` override for this route.
 */
export type OperationAclConfig =
  | false
  | ResourceAclAction
  | {
      readonly action: ResourceAclAction;
      readonly query?: Type<CanAccess>;
    };

/**
 * What a bundle hands the planner so access control can be validated and
 * wired once, app-wide.
 *
 * Every field is consumed by `buildAppRegistrationPlan`: `queryServices`
 * are merged into `AccessControlModule.forRoot`, `declared` requires a
 * root `accessControl`, and `label` names the offender in errors.
 * Routes left without a grant are the route audit's `requireAcl`.
 */
export interface ResourceAclPlan {
  /** `CanAccess` classes this bundle needs registered. */
  readonly queryServices: ReadonlyArray<Type<CanAccess>>;
  /** Whether the bundle declared resource-level `acl` at all. */
  readonly declared: boolean;
  /** Bundle name used in boot-time error messages. */
  readonly label: string;
}
