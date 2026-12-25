import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INestApplication, Injectable } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  AuthServerGuard,
  defineAuthAdapter,
  defineResource,
  extractBearerToken,
  getDynamicRepositoryToken,
  RocketsCoreModule,
  type AuthAdapterInterface,
  type AuthAttemptResult,
  type AuthRequest,
  type RepositoryInterface,
  withOpenApi,
} from '@concepta/rockets-core';
import { TransactionScope } from '@concepta/nestjs-repository';
import request from 'supertest';
import { z } from 'zod';

import { InMemoryFirestoreBackend } from '../backends/in-memory-firestore.backend';
import { defineFirestoreRepository } from '../integration/define-firestore-repository';
import { defineFirestoreEntity } from '../repository/firestore-entity-columns';

class LedgerEntryEntity {
  id!: string;
  label!: string;
}
defineFirestoreEntity(LedgerEntryEntity, { columns: ['id', 'label'] });

class AuditEntryEntity {
  id!: string;
  label!: string;
}
defineFirestoreEntity(AuditEntryEntity, { columns: ['id', 'label'] });

const entryResponseSchema = withOpenApi(
  z.object({ id: z.string(), label: z.string() }),
  'FirestoreMultiEntryResponseDto',
);
const entryCreateSchema = withOpenApi(
  z.object({ label: z.string() }),
  'FirestoreMultiEntryCreateDto',
);

const ledgerBackend = new InMemoryFirestoreBackend();
const auditBackend = new InMemoryFirestoreBackend();

// The ledger uses the app's default database; the audit log its own.
const ledger = defineResource<LedgerEntryEntity>({
  entity: LedgerEntryEntity,
  path: 'ledger',
  operations: {
    create: { input: entryCreateSchema, output: entryResponseSchema },
  },
});
const audit = defineResource<AuditEntryEntity>({
  entity: AuditEntryEntity,
  path: 'audit',
  repository: defineFirestoreRepository({ backend: auditBackend }),
  operations: {
    create: { input: entryCreateSchema, output: entryResponseSchema },
  },
});

@Injectable()
class BearerAuthAdapter implements AuthAdapterInterface {
  async authenticate(authRequest: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(authRequest);
    if (token === null) return { matched: false };
    return { matched: true, user: { id: token, sub: token } };
  }
}

describe('two Firestore databases in one app (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(BearerAuthAdapter),
          providers: [BearerAuthAdapter],
          repository: defineFirestoreRepository({ backend: ledgerBackend }),
          resources: [ledger, audit],
          global: true,
        }),
      ],
      providers: [{ provide: APP_GUARD, useClass: AuthServerGuard }],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  const repo = <E extends object>(key: string) =>
    app.get<RepositoryInterface<E>>(getDynamicRepositoryToken(key));

  it('keeps each resource in its own database', async () => {
    const server = () => request(app.getHttpServer());
    const l = await server()
      .post('/ledger')
      .auth('u1', { type: 'bearer' })
      .send({ label: 'ledger' })
      .expect(201);
    const a = await server()
      .post('/audit')
      .auth('u1', { type: 'bearer' })
      .send({ label: 'audit' })
      .expect(201);

    expect(await ledgerBackend.get('ledgerEntry', l.body.id)).toMatchObject({
      label: 'ledger',
    });
    expect(await ledgerBackend.get('auditEntry', a.body.id)).toBeNull();
    expect(await auditBackend.get('auditEntry', a.body.id)).toMatchObject({
      label: 'audit',
    });
    expect(await auditBackend.get('ledgerEntry', l.body.id)).toBeNull();
  });

  it('commits and rolls back each database with the scope', async () => {
    const ledgerRepo = repo<LedgerEntryEntity>('ledgerEntry');
    const auditRepo = repo<AuditEntryEntity>('auditEntry');
    const scope = app.get(TransactionScope);

    await expect(
      scope.run({}, async (ctx) => {
        await ledgerRepo.create({ id: 'rolled', label: 'x' }, { ctx });
        await auditRepo.create({ id: 'rolled', label: 'x' }, { ctx });
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect(await ledgerBackend.get('ledgerEntry', 'rolled')).toBeNull();
    expect(await auditBackend.get('auditEntry', 'rolled')).toBeNull();

    await scope.run({}, async (ctx) => {
      await ledgerRepo.create({ id: 'kept', label: 'ledger' }, { ctx });
      await auditRepo.create({ id: 'kept', label: 'audit' }, { ctx });
    });
    expect(await ledgerBackend.get('ledgerEntry', 'kept')).toMatchObject({
      label: 'ledger',
    });
    expect(await auditBackend.get('auditEntry', 'kept')).toMatchObject({
      label: 'audit',
    });
  });
});
