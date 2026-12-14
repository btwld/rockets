/**
 * Stored-row contract of the explicit `defineResource` record form, booted
 * from this package's source over real SQLite with mapped TypeORM classes.
 * The facade suite (`rockets-server/src/__e2e__/unified-resource.e2e-spec.ts`)
 * covers the same contract for Zod rows through the built compiler.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  Global,
  Injectable,
  Module,
  type INestApplication,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TypeOrmRepositoryModule } from '@concepta/rockets-repository-typeorm';
import { getDynamicRepositoryToken } from '@concepta/nestjs-repository';
import request from 'supertest';
import { Column, DataSource, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { z } from 'zod';
import type {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
} from '../domain/interfaces/auth-adapter.interface';
import { extractBearerToken } from '../infrastructure/auth/extract-bearer-token';
import { defineAuthAdapter } from '../infrastructure/auth/define-auth-adapter';
import { AuthServerGuard } from '../infrastructure/guards/auth-server.guard';
import { defineResource } from '../infrastructure/resource/define-resource';
import { RocketsCoreModule } from '../rockets-core.module';
import { USER_METADATA_MODULE_ENTITY_KEY } from '../rockets-core.constants';

@Injectable()
class Identity implements AuthAdapterInterface {
  async authenticate(req: AuthRequest): Promise<AuthAttemptResult> {
    const id = extractBearerToken(req);
    return id ? { matched: true, user: { id, sub: id } } : { matched: false };
  }
}

const metaToken = getDynamicRepositoryToken(USER_METADATA_MODULE_ENTITY_KEY);

@Global()
@Module({
  providers: [{ provide: metaToken, useValue: {} }],
  exports: [metaToken],
})
class MetaModule {}

@Entity('record_memos')
class MemoEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) ownerId!: string;
  @Column({ type: 'varchar' }) title!: string;
  @Column({ type: 'varchar', nullable: true }) note!: string | null;
  @Column({ type: 'varchar', nullable: true }) tag!: string | null;
}

const memoInput = z.strictObject({
  title: z.string().trim().min(1),
  note: z.string().optional(),
  tag: z.string().nullish(),
});
const memoOutput = z.object({
  id: z.uuid(),
  title: z.string(),
  note: z.string().optional(),
  tag: z.string().nullish(),
});

// The same optional field behind each output shape a record accepts.
const memos = defineResource({
  name: 'Memo',
  entity: MemoEntity,
  owner: 'ownerId',
  output: memoOutput.strict(),
  operations: {
    list: true,
    read: true,
    create: { input: memoInput },
    update: { input: memoInput.partial() },
  },
});

@Entity('record_drafts')
class DraftEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) title!: string;
  @Column({ type: 'varchar', nullable: true }) note!: string | null;
  @Column({ type: 'varchar', nullable: true }) mood!: string | null;
}

const drafts = defineResource({
  name: 'Draft',
  entity: DraftEntity,
  owner: false,
  // A field that maps NULL itself still receives the stored NULL.
  output: memoOutput.omit({ tag: true }).extend({
    mood: z.preprocess((value) => value ?? 'calm', z.string()).optional(),
  }),
  operations: {
    list: true,
    read: true,
    create: { input: memoInput.omit({ tag: true }) },
  },
});

@Entity('record_cards')
class CardEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) title!: string;
  @Column({ type: 'varchar', nullable: true }) note!: string | null;
}

// An author projection that spreads the stored row, NULL included.
const cards = defineResource({
  name: 'Card',
  entity: CardEntity,
  owner: false,
  output: z.preprocess(
    (row) =>
      typeof row === 'object' && row !== null
        ? { ...row, label: `#${String(Reflect.get(row, 'title'))}` }
        : row,
    memoOutput.omit({ tag: true }).extend({ label: z.string() }).strict(),
  ),
  operations: {
    list: true,
    read: true,
    create: { input: memoInput.omit({ tag: true }) },
  },
});

describe('explicit defineResource stored-row contract (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot({
          type: 'sqlite',
          database: ':memory:',
          entities: [MemoEntity, DraftEntity, CardEntity],
          synchronize: true,
          dropSchema: true,
        }),
        MetaModule,
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(Identity),
          providers: [Identity],
          repository: TypeOrmRepositoryModule,
          resources: [memos, drafts, cards],
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    db = app.get(DataSource);
  });
  beforeEach(async () => {
    for (const entity of [MemoEntity, DraftEntity, CardEntity]) {
      await db.getRepository(entity).clear();
    }
  });
  afterAll(async () => app?.close());

  const api = () => request(app.getHttpServer());
  const post = (path: string, body: object) =>
    api().post(path).auth('user-a', { type: 'bearer' }).send(body);
  const patch = (path: string, body: object) =>
    api().patch(path).auth('user-a', { type: 'bearer' }).send(body);
  const get = (path: string) =>
    api().get(path).auth('user-a', { type: 'bearer' });

  describe('an omitted optional field', () => {
    it('stays omitted on create, read, list and partial edit', async () => {
      const created = await post('/memos', { title: 'Plan' }).expect(201);
      const id = z.uuid().parse(created.body.id);
      expect(created.body).not.toHaveProperty('note');
      expect(
        await db.query('SELECT note FROM record_memos WHERE id = ?', [id]),
      ).toEqual([{ note: null }]);

      const read = await get(`/memos/${id}`).expect(200);
      expect(read.body).toEqual({ id, title: 'Plan', tag: null });
      const list = await get('/memos').expect(200);
      expect(list.body.data).toEqual([read.body]);
      await patch(`/memos/${id}`, { title: 'Ship' }).expect(200, {
        id,
        title: 'Ship',
        tag: null,
      });
    });

    it('keeps a value that was written and null where the output allows it', async () => {
      const created = await post('/memos', {
        title: 'Plan',
        note: 'n',
        tag: null,
      }).expect(201);
      const { id } = created.body;
      await get(`/memos/${id}`).expect(200, {
        id,
        title: 'Plan',
        note: 'n',
        tag: null,
      });
      await patch(`/memos/${id}`, { tag: 't' }).expect(200, {
        id,
        title: 'Plan',
        note: 'n',
        tag: 't',
      });
      // A stored NULL is absence only for a field the output cannot hold null in.
      await patch(`/memos/${id}`, { note: null }).expect(400);
    });

    it('stays omitted behind a strip-mode output and an author projection', async () => {
      for (const path of ['/drafts', '/cards']) {
        const created = await post(path, { title: 'Plan' }).expect(201);
        const { id } = created.body;
        const read = await get(`${path}/${id}`).expect(200);
        expect(read.body).not.toHaveProperty('note');
        expect(read.body).toMatchObject({ id, title: 'Plan' });
        const list = await get(path).expect(200);
        expect(list.body.data).toEqual([read.body]);
      }
      const [card] = (await get('/cards').expect(200)).body.data;
      expect(card.label).toBe('#Plan');
      const [draft] = (await get('/drafts').expect(200)).body.data;
      expect(draft.mood).toBe('calm');
    });
  });
});
