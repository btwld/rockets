import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import 'reflect-metadata';

import { INestApplication } from '@nestjs/common';
import { FederatedOAuthService } from '@concepta/nestjs-federated';
import { AppContextHost } from '@concepta/rockets-core';
import { DataSource } from 'typeorm';

import { FederatedEntityFixture } from '../__fixtures__/federated/federated.entity.fixture';
import { createRocketsAuthStandardE2eTestingModule } from './helpers/rockets-auth-e2e-app.factory';

/**
 * A federated identity stores its owner in a `userId` column. Signing in
 * twice with the same provider subject must find that identity and return
 * the same user, not create a second one.
 */
describe('built-in auth — federated sign-in (e2e)', () => {
  let app: INestApplication;
  const ctx = AppContextHost.from();

  beforeAll(async () => {
    const module = await createRocketsAuthStandardE2eTestingModule({
      mockEmailService: { sendMail: async () => undefined },
    });
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it('signs an existing federated user in as the same user', async () => {
    const oauth = app.get(FederatedOAuthService);

    const first = await oauth.sign(
      ctx,
      'github',
      'octo@example.com',
      'github-42',
    );
    const again = await oauth.sign(
      ctx,
      'github',
      'octo@example.com',
      'github-42',
    );

    expect(again.id).toBe(first.id);

    const identities = await app
      .get(DataSource)
      .getRepository(FederatedEntityFixture)
      .find();
    expect(identities).toHaveLength(1);
    expect(identities[0]).toMatchObject({
      provider: 'github',
      subject: 'github-42',
      userId: first.id,
    });
  });
});
