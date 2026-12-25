import { Injectable, PlainLiteralObject } from '@nestjs/common';
import {
  EntityHook,
  type EntityHookContext,
  InjectDynamicRepository,
  PassthroughEntityHookBase,
  type RepositoryInterface,
  Where,
} from '@concepta/rockets-core';
import { PetEntity } from './pet.schema';
import type { PetTagRow } from './pet-tag.schema';
import { TagEntity } from '../tag/tag.zod';
import type { Tag } from '../tag/tag.schema';

/**
 * Loads the tag of each joined `petTags` row, so the computed `tags` field
 * has something to project. A pet read joins `petTags` one level deep; the
 * tag behind each junction row is a second level no join reaches. One
 * query per read covers every pet on the page.
 */
@EntityHook({ entity: PetEntity })
@Injectable()
export class PetTagsLoadHook extends PassthroughEntityHookBase<PlainLiteralObject> {
  constructor(
    @InjectDynamicRepository(TagEntity)
    private readonly tagRepo: RepositoryInterface<Tag>,
  ) {
    super();
  }

  override async afterFindOne(
    pet: PlainLiteralObject | null,
    ctx?: EntityHookContext,
  ): Promise<PlainLiteralObject | null> {
    if (pet) await this.attachTags([pet], ctx);
    return pet;
  }

  override async afterFind(
    pets: PlainLiteralObject[],
    ctx?: EntityHookContext,
  ): Promise<PlainLiteralObject[]> {
    await this.attachTags(pets, ctx);
    return pets;
  }

  override async afterFindAndCount(
    result: [PlainLiteralObject[], number],
    ctx?: EntityHookContext,
  ): Promise<[PlainLiteralObject[], number]> {
    await this.attachTags(result[0], ctx);
    return result;
  }

  private async attachTags(
    pets: readonly PlainLiteralObject[],
    ctx?: EntityHookContext,
  ): Promise<void> {
    const junctions = pets.flatMap((pet) =>
      Array.isArray(pet.petTags) ? (pet.petTags as PetTagRow[]) : [],
    );
    const ids = [...new Set(junctions.map(({ tagId }) => tagId))];
    if (!ids.length) return;
    const tags = await this.tagRepo.find({
      where: Where.in<Tag>('id', ids),
      ctx,
    });
    const byId = new Map(tags.map((tag) => [tag.id, tag]));
    for (const junction of junctions) {
      const tag = byId.get(junction.tagId);
      if (tag) Object.assign(junction, { tag });
    }
  }
}
