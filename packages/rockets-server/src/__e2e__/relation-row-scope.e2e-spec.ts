/**
 * Row scope belongs to the entity, so a relation reads its target the way
 * the target's own routes do: `f.owner()` and the tenant hooks apply to the
 * related rows as well as to the rows of the resource that joins them.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Global,
  type INestApplication,
  Injectable,
  Module,
  type PlainLiteralObject,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { getDataSourceToken } from '@nestjs/typeorm';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';
import { typeOrmZodEntityCompiler } from '@concepta/rockets-repository-typeorm/zod';
import request from 'supertest';
import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { z } from 'zod';
import { AppContextHost } from '@concepta/nestjs-core';
import {
  ActorCtx,
  AuthPublic,
  AuthServerGuard,
  defineAuthAdapter,
  defineHook,
  defineModuleResource,
  extractBearerToken,
  frozenActor,
  getActorUserId,
  getDynamicRepositoryToken,
  RocketsCoreExceptionsFilter,
  RocketsCoreModule,
  type RepositoryInterface,
  type ResourceInput,
  TenantScopeHook,
  type TenantIdsResolverInput,
  USER_METADATA_MODULE_ENTITY_KEY,
  Where,
  withoutRowScope,
  type AuthAdapterInterface,
  type AuthAttemptResult,
  type AuthRequest,
} from '@concepta/rockets-core';
import { bindZodResources, f } from '@concepta/rockets-core/zod';
import { RocketsModule } from '../rockets.module';

const { zodResource } = bindZodResources(typeOrmZodEntityCompiler);

const ALICE = '11111111-1111-4111-8111-111111111111';
const BOB = '22222222-2222-4222-8222-222222222222';
const TENANTS: Record<string, string[]> = {
  [ALICE]: ['north', 'south'],
  [BOB]: ['east'],
};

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

/** Owned rows, reached through a to-one and a to-many relation. */
const folderSchema = z.object({
  id: f.pk(),
  name: f.string(),
  shelfId: f
    .fk((): unknown => shelfSchema)
    .nullable()
    .optional(),
  userId: f.owner(),
});

/** Not owned: everyone reads shelves, each with their own folders. */
const shelfSchema = z.object({
  id: f.pk(),
  name: f.string(),
  folders: f.hasMany(folderSchema, { mappedBy: 'shelfId', expose: true }),
});

const siteSchema = z.object({
  id: f.pk(),
  name: f.string(),
  tenantId: f.string(),
});

/** Scoped by a hook of the app: everyone reads the shared badges. */
const badgeSchema = z.object({
  id: f.pk(),
  name: f.string(),
  shared: f.bool({ default: false }),
  holder: f.string(),
});

/** No scope of its own, so the main query joins it. */
const topicSchema = z.object({ id: f.pk(), name: f.string() });

const noteSchema = z.object({
  id: f.pk(),
  title: f.string(),
  userId: f.owner(),
  folderId: f
    .fk(() => folderSchema, { expose: true })
    .nullable()
    .optional(),
  siteId: f
    .fk(() => siteSchema, { expose: true })
    .nullable()
    .optional(),
  badgeId: f
    .fk(() => badgeSchema, { expose: true })
    .nullable()
    .optional(),
  topicId: f
    .fk(() => topicSchema, { expose: true })
    .nullable()
    .optional(),
});

const topics = zodResource({
  name: 'ScopeTopic',
  schema: topicSchema,
  table: 'scope_topics',
  path: 'topics',
  operations: ['create'],
});
const FolderEntity = typeOrmZodEntityCompiler.compileEntity(folderSchema, {
  name: 'ScopeFolderEntity',
  table: 'scope_folders',
});
const folders = zodResource({
  name: 'ScopeFolder',
  schema: folderSchema,
  entity: FolderEntity,
  path: 'folders',
  operations: ['create', 'read', 'list'],
});
const shelves = zodResource({
  name: 'ScopeShelf',
  schema: shelfSchema,
  table: 'scope_shelves',
  path: 'shelves',
  operations: ['create', 'read', 'list'],
});
const SiteEntity = typeOrmZodEntityCompiler.compileEntity(siteSchema, {
  name: 'ScopeSiteEntity',
  table: 'scope_sites',
});
const sites = zodResource({
  name: 'ScopeSite',
  schema: siteSchema,
  entity: SiteEntity,
  path: 'sites',
  operations: ['create', 'read', 'list'],
  hooks: [
    TenantScopeHook.for<PlainLiteralObject>(SiteEntity, {
      tenantKey: 'tenantId',
      // An async lookup that returns a set, as a membership table would.
      resolve: async ({ actor }: TenantIdsResolverInput) =>
        actor.kind === 'role' ? TENANTS[actor.userId ?? ''] ?? [] : [],
    }),
  ],
});
const BadgeEntity = typeOrmZodEntityCompiler.compileEntity(badgeSchema, {
  name: 'ScopeBadgeEntity',
  table: 'scope_badges',
});
const badges = zodResource({
  name: 'ScopeBadge',
  schema: badgeSchema,
  entity: BadgeEntity,
  path: 'badges',
  operations: ['create'],
  hooks: [
    defineHook<PlainLiteralObject>(
      BadgeEntity,
      {
        beforeFind: (options, ctx) => {
          const readable = Where.or(
            Where.eq('shared', true),
            Where.eq('holder', getActorUserId(ctx) ?? ''),
          );
          return {
            ...options,
            where: options.where
              ? Where.and(options.where, readable)
              : readable,
          };
        },
      },
      { rowScope: true },
    ),
  ],
});

/** No resource of its own, and a relation no resource declares. */
@Entity('scope_visits')
class ScopeVisitEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) siteId!: string;
  @ManyToOne(() => SiteEntity)
  @JoinColumn({ name: 'siteId' })
  site?: PlainLiteralObject;
}

/** Its primary key is also the key of the relation. */
@Entity('scope_covers')
class ScopeCoverEntity {
  @PrimaryColumn({ type: 'varchar' }) folderId!: string;
  @Column({ type: 'varchar' }) color!: string;
  @OneToOne(() => FolderEntity)
  @JoinColumn({ name: 'folderId' })
  folder?: PlainLiteralObject;
}

/** Its database compares `code` without case, and does not keep it unique. */
@Entity('scope_codes')
class ScopeCodeEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar', collation: 'NOCASE' }) code!: string;
  @Column({ type: 'varchar' }) userId!: string;
}
const codes = zodResource({
  name: 'ScopeCode',
  schema: z.object({ id: f.pk(), code: f.string(), userId: f.owner() }),
  entity: ScopeCodeEntity,
  path: 'codes',
  operations: ['create'],
});
@Entity('scope_coded')
class ScopeCodedEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) code!: string;
  @ManyToOne(() => ScopeCodeEntity, { createForeignKeyConstraints: false })
  @JoinColumn({ name: 'code', referencedColumnName: 'code' })
  target?: PlainLiteralObject;
}

/** Points at a column that several folders may share. */
@Entity('scope_labels')
class ScopeLabelEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) folderName!: string;
  @ManyToOne(() => FolderEntity, { createForeignKeyConstraints: false })
  @JoinColumn({ name: 'folderName', referencedColumnName: 'name' })
  folder?: PlainLiteralObject;
}

const notes = zodResource({
  name: 'ScopeNote',
  schema: noteSchema,
  table: 'scope_notes',
  path: 'notes',
  operations: ['create', 'read', 'list', 'update', 'replace'],
});

/** Its routes need no sign-in; the folders it points at are owned. */
const posters = zodResource({
  name: 'ScopePoster',
  schema: z.object({
    id: f.pk(),
    title: f.string(),
    folderId: f
      .fk(() => folderSchema, { expose: true })
      .nullable()
      .optional(),
  }),
  table: 'scope_posters',
  path: 'posters',
  operations: {
    create: { decorators: [AuthPublic()] },
    list: { decorators: [AuthPublic()] },
  },
});

describe('relations read their target under its row scope (e2e)', () => {
  let app: INestApplication;
  const send = (
    user: string,
    method: 'get' | 'post' | 'patch' | 'put',
    path: string,
  ) =>
    request(app.getHttpServer())[method](path).auth(user, { type: 'bearer' });
  const create = async (user: string, path: string, body: object) => {
    const res = await send(user, 'post', path).send(body).expect(201);
    return res.body as { id: string };
  };

  const repository = (key: string) =>
    app.get<RepositoryInterface<PlainLiteralObject>>(
      getDynamicRepositoryToken(key),
    );

  /** A reference stored before the check existed, or written by a job. */
  const pointAt = (noteId: string, folderId: string) =>
    app
      .get(getDataSourceToken())
      .query('UPDATE scope_notes SET folderId = ? WHERE id = ?', [
        folderId,
        noteId,
      ]);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MetaModule,
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(Identity),
          providers: [Identity],
          repository: defineTypeOrmRepository({
            type: 'better-sqlite3',
            database: ':memory:',
            synchronize: true,
          }),
          resources: [
            folders,
            shelves,
            sites,
            badges,
            topics,
            notes,
            posters,
            codes,
            defineModuleResource({
              entities: [
                ScopeVisitEntity,
                ScopeCoverEntity,
                ScopeLabelEntity,
                ScopeCodedEntity,
              ],
            }),
          ],
        }),
      ],
      providers: [
        { provide: APP_GUARD, useClass: AuthServerGuard },
        { provide: APP_FILTER, useClass: RocketsCoreExceptionsFilter },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterAll(async () => app?.close());

  it("carries the caller's own related row on list, read and update", async () => {
    const folder = await create(ALICE, '/folders', { name: 'mine' });
    const other = await create(ALICE, '/folders', { name: 'other' });
    const note = await create(ALICE, '/notes', {
      title: 'a',
      folderId: folder.id,
    });
    const read = await send(ALICE, 'get', `/notes/${note.id}`).expect(200);
    expect(read.body.folder).toMatchObject({ id: folder.id, name: 'mine' });
    const list = await send(ALICE, 'get', '/notes').expect(200);
    expect(
      list.body.data.find((row: { id: string }) => row.id === note.id).folder,
    ).toMatchObject({ id: folder.id });
    const updated = await send(ALICE, 'patch', `/notes/${note.id}`)
      .send({ folderId: other.id })
      .expect(200);
    expect(updated.body.folder).toMatchObject({ id: other.id, name: 'other' });
  });

  it('refuses a reference to a row outside the caller scope', async () => {
    const folder = await create(ALICE, '/folders', { name: 'a' });
    const own = await create(BOB, '/folders', { name: 'b' });
    await send(BOB, 'post', '/notes')
      .send({ title: 'b', folderId: folder.id })
      .expect(400);
    const note = await create(BOB, '/notes', { title: 'b', folderId: own.id });
    await send(BOB, 'patch', `/notes/${note.id}`)
      .send({ folderId: folder.id })
      .expect(400);
    await send(BOB, 'put', `/notes/${note.id}`)
      .send({ title: 'b', folderId: folder.id })
      .expect(400);
    const read = await send(BOB, 'get', `/notes/${note.id}`).expect(200);
    expect(read.body.folderId).toBe(own.id);
  });

  it('reads a stored reference outside the caller scope as null', async () => {
    const folder = await create(ALICE, '/folders', { name: 'a' });
    const note = await create(BOB, '/notes', { title: 'stored' });
    await pointAt(note.id, folder.id);
    const read = await send(BOB, 'get', `/notes/${note.id}`).expect(200);
    expect(read.body.folder).toBeNull();
    const list = await send(BOB, 'get', '/notes').expect(200);
    const row = list.body.data.find((n: { id: string }) => n.id === note.id);
    expect(row.folder).toBeNull();
    const updated = await send(BOB, 'patch', `/notes/${note.id}`)
      .send({ title: 'renamed' })
      .expect(200);
    expect(updated.body.folder).toBeNull();
  });

  it('keeps a to-many relation to the caller rows', async () => {
    const shelf = await create(ALICE, '/shelves', { name: 'shared' });
    const a = await create(ALICE, '/folders', { name: 'a', shelfId: shelf.id });
    const b = await create(BOB, '/folders', { name: 'b', shelfId: shelf.id });
    const ids = async (user: string) => {
      const res = await send(user, 'get', `/shelves/${shelf.id}`).expect(200);
      return res.body.folders.map((row: { id: string }) => row.id);
    };
    expect(await ids(ALICE)).toEqual([a.id]);
    expect(await ids(BOB)).toEqual([b.id]);
  });

  it('applies a tenant scope that holds several ids', async () => {
    const south = await create(ALICE, '/sites', {
      name: 's',
      tenantId: 'south',
    });
    const east = await create(BOB, '/sites', { name: 'e', tenantId: 'east' });
    const note = await create(ALICE, '/notes', {
      title: 't',
      siteId: south.id,
    });
    const read = await send(ALICE, 'get', `/notes/${note.id}`).expect(200);
    expect(read.body.site).toMatchObject({ id: south.id });
    await send(ALICE, 'post', '/notes')
      .send({ title: 't', siteId: east.id })
      .expect(400);
  });

  it("applies the filter of an app's own row scope hook", async () => {
    const shared = await create(ALICE, '/badges', {
      name: 'shared',
      shared: true,
      holder: ALICE,
    });
    const own = await create(ALICE, '/badges', { name: 'own', holder: ALICE });
    const note = await create(BOB, '/notes', {
      title: 'n',
      badgeId: shared.id,
    });
    const read = await send(BOB, 'get', `/notes/${note.id}`).expect(200);
    expect(read.body.badge).toMatchObject({ id: shared.id });
    await send(BOB, 'post', '/notes')
      .send({ title: 'n', badgeId: own.id })
      .expect(400);
    await create(ALICE, '/notes', { title: 'n', badgeId: own.id });
  });

  it('filters by a related column within the caller scope', async () => {
    const folder = await create(ALICE, '/folders', { name: 'needle' });
    const mine = await create(ALICE, '/notes', {
      title: 'mine',
      folderId: folder.id,
    });
    const stored = await create(BOB, '/notes', { title: 'stored' });
    await pointAt(stored.id, folder.id);
    const matches = async (user: string) => {
      const res = await send(
        user,
        'get',
        '/notes?filter=folder.name||$eq||needle',
      ).expect(200);
      return res.body.data.map((row: { id: string }) => row.id);
    };
    expect(await matches(ALICE)).toEqual([mine.id]);
    expect(await matches(BOB)).toEqual([]);
    await send(ALICE, 'get', '/notes?sort=folder.name,ASC').expect(400);
  });

  it('joins an unscoped relation next to a filter by a scoped one', async () => {
    const topic = await repository('scopeTopic').create({ name: 'joined' });
    const folder = await create(ALICE, '/folders', { name: 'beside' });
    const note = { folderId: folder.id, topicId: topic.id };
    const first = await create(ALICE, '/notes', { ...note, title: 'a' });
    const second = await create(ALICE, '/notes', { ...note, title: 'b' });
    const filter = 'filter=folder.name||$eq||beside';
    const page = await send(
      ALICE,
      'get',
      `/notes?${filter}&sort=title,ASC&limit=1&page=2`,
    ).expect(200);
    expect(page.body.total).toBe(2);
    expect(page.body.data).toMatchObject([
      { id: second.id, folder: { id: folder.id }, topic: { name: 'joined' } },
    ]);
    const both = await send(
      ALICE,
      'get',
      `/notes?${filter}&filter=topic.name||$eq||joined&sort=title,ASC`,
    ).expect(200);
    expect(both.body.data.map((row: { id: string }) => row.id)).toEqual([
      first.id,
      second.id,
    ]);
  });

  it('gives a request with no actor no owned rows', async () => {
    const folder = await create(ALICE, '/folders', { name: 'signed' });
    const poster = await repository('scopePoster').create({
      title: 'p',
      folderId: folder.id,
    });
    const http = () => request(app.getHttpServer());
    await http().get('/folders').expect(401);
    // A public route skips authentication, so a token changes nothing.
    for (const auth of [undefined, `Bearer ${ALICE}`]) {
      const headers = auth ? { authorization: auth } : {};
      const list = await http().get('/posters').set(headers).expect(200);
      expect(
        list.body.data.find((row: { id: string }) => row.id === poster.id)
          .folder,
      ).toBeNull();
      const filtered = await http()
        .get('/posters?filter=folder.name||$eq||signed')
        .set(headers)
        .expect(200);
      expect(filtered.body.data).toEqual([]);
      await http()
        .post('/posters')
        .set(headers)
        .send({ title: 'q', folderId: folder.id })
        .expect(400);
    }
  });

  describe('repository calls outside the entity routes', () => {
    const actorCtx = (userId: string) => {
      const ctx = new AppContextHost();
      ctx.defineOverlay(
        ActorCtx,
        frozenActor({ kind: 'role', roles: [], userId }),
      );
      return ctx;
    };

    it('scopes a call that names its actor, and leaves a job alone', async () => {
      const folder = await create(ALICE, '/folders', { name: 'direct' });
      const where = Where.eq<PlainLiteralObject>('id', folder.id);
      const repo = repository('scopeFolder');
      expect(await repo.findOne({ where, ctx: actorCtx(ALICE) })).toBeTruthy();
      expect(await repo.findOne({ where, ctx: actorCtx(BOB) })).toBeNull();
      expect(await repo.count({ where, ctx: actorCtx(BOB) })).toBe(0);
      expect(await repo.findOne({ where })).toBeTruthy();
      expect(
        await repo.findOne({ where, ctx: new AppContextHost() }),
      ).toBeTruthy();
    });

    it('counts under a scope hook that defines only beforeFind', async () => {
      await create(ALICE, '/badges', { name: 'c', holder: 'nobody' });
      const badgeRepo = repository('scopeBadge');
      const where = Where.eq<PlainLiteralObject>('holder', 'nobody');
      expect(await badgeRepo.count({ where })).toBe(1);
      expect(await badgeRepo.count({ where, ctx: actorCtx(BOB) })).toBe(0);
    });

    it('scopes a relation that no resource declares', async () => {
      const site = await create(ALICE, '/sites', {
        name: 'v',
        tenantId: 'north',
      });
      const visits = repository('scopeVisit');
      const visit = await visits.create({ siteId: site.id });
      const siteFor = async (user: string) => {
        const row = await visits.findOne({
          where: Where.eq<PlainLiteralObject>('id', visit.id),
          join: [{ relation: 'site' }],
          ctx: actorCtx(user),
        });
        return row?.site;
      };
      expect(await siteFor(ALICE)).toMatchObject({ id: site.id });
      expect(await siteFor(BOB)).toBeNull();
    });

    it('checks the reference on every write channel', async () => {
      const folder = await create(ALICE, '/folders', { name: 'channels' });
      const ctx = actorCtx(BOB);
      const note = { title: 'n', userId: BOB, folderId: folder.id };
      const noteRepo = repository('scopeNote');
      const own = await create(BOB, '/folders', { name: 'own' });
      const ownNote = { ...note, folderId: own.id };
      await expect(
        noteRepo.createMany([ownNote, note], { ctx }),
      ).rejects.toThrow();
      expect(
        await noteRepo.createMany([ownNote, ownNote], { ctx }),
      ).toHaveLength(2);
      await expect(noteRepo.upsert(note, { ctx })).rejects.toThrow();
      const covers = repository('scopeCover');
      const cover = { folderId: folder.id, color: 'red' };
      await expect(covers.create(cover, { ctx })).rejects.toThrow();
      expect(
        await covers.create(cover, { ctx: actorCtx(ALICE) }),
      ).toMatchObject(cover);
    });

    it('checks each key when several rows share the referenced value', async () => {
      await create(ALICE, '/folders', { name: 'twice' });
      await create(ALICE, '/folders', { name: 'twice' });
      const labels = repository('scopeLabel');
      const ctx = actorCtx(ALICE);
      const twice = { folderName: 'twice' };
      await expect(
        labels.createMany([twice, { folderName: 'missing' }], { ctx }),
      ).rejects.toThrow();
      expect(await labels.createMany([twice, twice], { ctx })).toHaveLength(2);
    });

    const writeCodes = (...keys: string[]) =>
      repository('scopeCoded').createMany(
        keys.map((code) => ({ code })),
        { ctx: actorCtx(ALICE) },
      );

    it('refuses a missing key beside two spellings of a stored one', async () => {
      await create(ALICE, '/codes', { code: 'abc' });
      await create(ALICE, '/codes', { code: 'ABC' });
      await expect(writeCodes('abc', 'missing')).rejects.toThrow();
    });

    it('takes every spelling the database matches', async () => {
      await create(ALICE, '/codes', { code: 'solo' });
      expect(await writeCodes('solo', 'SOLO')).toHaveLength(2);
    });

    it('picks columns of one row beside a joined relation', async () => {
      const topic = await repository('scopeTopic').create({ name: 'one' });
      const { id } = await create(ALICE, '/notes', {
        title: 'picked',
        topicId: topic.id,
      });
      expect(
        await repository('scopeNote').findOne({
          where: Where.eq<PlainLiteralObject>('id', id),
          select: ['title'],
          join: [{ relation: 'topic' }],
        }),
      ).toEqual({ title: 'picked', topic: { id: topic.id, name: 'one' } });
    });

    it('reads and links any row through withoutRowScope', async () => {
      const folder = await create(ALICE, '/folders', { name: 'admin' });
      const ctx = withoutRowScope(actorCtx(BOB));
      expect(
        await repository('scopeFolder').findOne({
          where: Where.eq<PlainLiteralObject>('id', folder.id),
          ctx,
        }),
      ).toBeTruthy();
      const note = { title: 'linked', userId: BOB, folderId: folder.id };
      await expect(
        repository('scopeNote').create(note, { ctx: actorCtx(BOB) }),
      ).rejects.toThrow();
      expect(await repository('scopeNote').create(note, { ctx })).toMatchObject(
        { folderId: folder.id },
      );
    });
  });
});

const padSchema = z.object({ id: f.pk(), userId: f.owner() });
const pads = zodResource({
  name: 'ScopePad',
  schema: padSchema,
  table: 'scope_pads',
  path: 'pads',
  operations: ['read'],
});
const sheets = zodResource({
  name: 'ScopeSheet',
  schema: z.object({
    id: f.pk(),
    userId: f.owner(),
    padId: f.fk(() => padSchema),
  }),
  table: 'scope_sheets',
  path: 'sheets',
  operations: ['read'],
});

describe('row scope registration', () => {
  const connection = () =>
    defineTypeOrmRepository({
      type: 'better-sqlite3',
      database: ':memory:',
      synchronize: true,
    });

  /** An app whose adapter does not implement `relationsOf`. */
  const unlisted = async (resources: ResourceInput[]) => {
    const { name, register } = connection();
    const moduleRef = await Test.createTestingModule({
      imports: [
        MetaModule,
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(Identity),
          providers: [Identity],
          repository: { name, register },
          resources,
          routePolicy: { requireAuthGuard: false },
        }),
      ],
    }).compile();
    return moduleRef.createNestApplication().init();
  };

  it('refuses an adapter that leaves out a relation into a scoped entity', async () => {
    // Both are scoped, which upstream lets join each other.
    await expect(unlisted([pads, sheets])).rejects.toThrow(
      /scopeSheet\.pad.*relationsOf/,
    );
  });

  it('boots such an adapter when no relation reaches a scoped entity', async () => {
    await (await unlisted([badges])).close();
  });

  it('takes the key limit of related reads from `federation`', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        MetaModule,
        RocketsModule.forRoot({
          auth: defineAuthAdapter(Identity),
          repository: connection(),
          federation: { maxKeys: 1 },
          resources: [folders, shelves, sites, badges, topics, notes],
        }),
      ],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    try {
      const repository = (key: string) =>
        app.get<RepositoryInterface<PlainLiteralObject>>(
          getDynamicRepositoryToken(key),
        );
      const noteRepo = repository('scopeNote');
      const withFolders = () =>
        noteRepo.find({ join: [{ relation: 'folder' }] });
      const addNote = async () => {
        const folder = await repository('scopeFolder').create({
          name: 'f',
          userId: ALICE,
        });
        await noteRepo.create({
          title: 't',
          userId: ALICE,
          folderId: folder.id,
        });
      };
      await addNote();
      expect(await withFolders()).toHaveLength(1);
      await addNote();
      await expect(withFolders()).rejects.toThrow();
    } finally {
      await app.close();
    }
  });
});
