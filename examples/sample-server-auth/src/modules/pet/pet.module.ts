import { Module } from '@nestjs/common';

/**
 * Pet feature wrapper.
 *
 * `PetModelService` and `JwtAuthenticatedUserLocal` are declared on the
 * pet resource bundle in `pet.resource.ts → providers: [...]` because they
 * inject `@InjectDynamicRepository(PetEntity)` and need to share the same
 * module scope as the dynamic-repository registration produced by
 * `defineResource({ entity: PetEntity })`.
 *
 * `PetAccessQueryService` is registered by `AccessControlModule` itself:
 * every entry of `accessControl.queryServices: [...]` becomes one of its
 * providers, and `AccessControlGuard` resolves it from there.
 *
 * Kept as an empty placeholder so existing `imports: [PetModule]` entries
 * (`app.module.ts`, `accessControl.imports`) keep type-checking.
 */
@Module({})
export class PetModule {}
