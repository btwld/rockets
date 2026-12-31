import { Injectable, PlainLiteralObject } from '@nestjs/common';
import {
  type RepositoryFindOptions,
  type RepositoryInterface,
  Where,
} from '@concepta/nestjs-repository';
import {
  EntityHook,
  type EntityHookContext,
  PassthroughEntityHookBase,
  getActorUserId,
} from '@concepta/rockets-core';
import { ReminderEntity } from './reminder.schema';
import { AppointmentEntity, type AppointmentRow } from './appointment.entity';
import { InjectDynamicRepository } from '@concepta/rockets-core';

/**
 * Scopes reminders to the authenticated user's own appointments.
 *
 * The upstream `OwnerScopeHook` only handles entities with a direct
 * `userId` column. Reminder ownership is indirect — it lives on the
 * parent appointment. This hook resolves that by first loading the
 * user's appointment ids, then restricting reminder queries to
 * `appointmentId IN (...)`.
 *
 * `rowScope: true` makes the `beforeFind` filter the reminder's row scope:
 * every read of a reminder applies it, the `reminders` relation of an
 * appointment included.
 *
 * Performance trade-off: one extra round-trip per read. Acceptable for
 * a sample and for apps where appointment cardinality per user stays
 * bounded. For very large users, denormalize `userId` onto the reminder
 * row and switch back to `OwnerScopeHook`.
 *
 * Typed `PlainLiteralObject`, not `Reminder`: zod resources are
 * `CrudResource<PlainLiteralObject>` and `RocketsEntityHookForResource`
 * is invariant in the row type — a `Reminder`-typed hook does not
 * satisfy the resource's `hooks` field.
 */
@EntityHook({ entity: ReminderEntity, rowScope: true })
@Injectable()
export class ReminderOwnerScopeHook extends PassthroughEntityHookBase<PlainLiteralObject> {
  constructor(
    @InjectDynamicRepository(AppointmentEntity)
    private readonly apptRepo: RepositoryInterface<AppointmentRow>,
  ) {
    super();
  }

  override async beforeFind(
    options: RepositoryFindOptions<PlainLiteralObject>,
    ctx?: EntityHookContext,
  ): Promise<RepositoryFindOptions<PlainLiteralObject>> {
    const userId = getActorUserId(ctx);
    // No user owns no reminders: match nothing rather than every row.
    if (!userId) return { ...options, where: Where.never() };

    // `ctx` forwarded: the lookup joins the surrounding operation's
    // transaction and keeps entity hooks on (rule 16).
    const appointments = await this.apptRepo.find({
      where: Where.eq<AppointmentRow>('userId', userId),
      ctx,
    });
    const appointmentIds = appointments.map((a) => a.id);

    // No appointments → no reminders. `Where.in('id', [])` is treated as
    // a "match nothing" clause by the upstream repository, so the result
    // set is empty rather than unscoped.
    const clause = Where.in<PlainLiteralObject>(
      'appointmentId',
      appointmentIds,
    );

    return {
      ...options,
      where: options.where ? Where.and(options.where, clause) : clause,
    };
  }
}
