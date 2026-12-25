export { RocketsAuthModule } from './rockets-auth.module';
export {
  buildRocketsAuthResources,
  defineRocketsAuth,
} from './define-rockets-auth';
export type { DefineRocketsAuthInput } from './define-rockets-auth';

export * from './domains/auth';
export * from './domains/user';
// TODO(upstream: concepta/nestjs-auth-apple|github|google) — export the OAuth
// domain once compatible v8 provider packages ship.
export * from './domains/otp';
export * from './domains/role';
export * from './domains/invitation';

export * from './shared';

export { RocketsJwtAuthAdapter } from './provider/rockets-jwt-auth.adapter';

export { ROCKETS_AUTH_MODULE_OPTIONS_DEFAULT_SETTINGS_TOKEN } from './shared/constants/rockets-auth.constants';

// Access-control re-exports — so consumers single-source from
// `@concepta/rockets-auth` instead of dual-importing from
// `@concepta/nestjs-access-control`. Mirrors what `RocketsAuthModule`
// actually wires when `extras.accessControl` is provided.
export {
  AccessControlModule,
  AccessControlGuard,
  AccessControlFilter,
  AccessControlContext,
  AccessControlService,
  AccessControlCreateMany,
  AccessControlCreateOne,
  AccessControlDeleteOne,
  AccessControlGrant,
  AccessControlQuery,
  AccessControlReadMany,
  AccessControlReadOne,
  AccessControlReplaceOne,
  AccessControlRestoreOne,
  AccessControlSoftDeleteOne,
  AccessControlUpdateOne,
} from '@concepta/nestjs-access-control';
export { ActionEnum } from '@concepta/nestjs-core';
export type {
  AccessControlOptionsInterface,
  AccessControlContextInterface,
  CanAccess,
} from '@concepta/nestjs-access-control';

// The notification-failure seam every mail this package sends reports
// through. `@EventsHandler` matches by class identity, so a subscriber must
// hold the exact class that gets published — importing it from here
// guarantees the copy this package resolved, not whichever copy of
// `@concepta/nestjs-authentication` the app happens to install.
export { NotificationSendFailedEvent } from '@concepta/nestjs-authentication';

export type { RocketsAuthOptionsInterface } from './shared/interfaces/rockets-auth-options.interface';
export type { RocketsAuthOptionsExtrasInterface } from './shared/interfaces/rockets-auth-options-extras.interface';
export type { RocketsAuthUserInterface } from './domains/user/interfaces/rockets-auth-user.interface';
export type { RocketsAuthUserCreatableInterface } from './domains/user/interfaces/rockets-auth-user-creatable.interface';
export type { RocketsAuthUserUpdatableInterface } from './domains/user/interfaces/rockets-auth-user-updatable.interface';
export type { RocketsAuthUserEntityInterface } from './domains/user/interfaces/rockets-auth-user-entity.interface';
export type { RocketsAuthRoleInterface } from './domains/role/interfaces/rockets-auth-role.interface';
export type { RocketsAuthRoleCreatableInterface } from './domains/role/interfaces/rockets-auth-role-creatable.interface';
export type { RocketsAuthRoleUpdatableInterface } from './domains/role/interfaces/rockets-auth-role-updatable.interface';
export type { RocketsAuthRoleEntityInterface } from './domains/role/interfaces/rockets-auth-role-entity.interface';
export type { RocketsAuthUserMetadataEntityInterface } from './domains/user/interfaces/rockets-auth-user-metadata-entity.interface';
export type { RocketsAuthUserMetadataCreatableInterface } from './domains/user/interfaces/rockets-auth-user-metadata-creatable.interface';
export type {
  RocketsAuthUserMetadataUpdatableInterface,
  RocketsAuthUserMetadataModelUpdatableInterface,
} from './domains/user/interfaces/rockets-auth-user-metadata-updatable.interface';
export type { RocketsAuthUserMetadataRequestInterface } from './domains/user/interfaces/rockets-auth-user-metadata-request.interface';
