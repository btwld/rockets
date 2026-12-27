import type { Server } from 'node:http';
import {
  Module,
  type INestApplication,
  type NestApplicationOptions,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  auditableEntity,
  defineZodUserMetadata,
  f,
} from '@concepta/rockets-core/zod';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';
import { typeOrmZodEntityCompiler } from '@concepta/rockets-repository-typeorm/zod';
import request from 'supertest';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';

import {
  createApp,
  defineAuthAdapter,
  defineModuleResource,
  type RocketsOptions,
} from '../index';
import { ServerAuthAdapterFixture } from '../__fixtures__/providers/server-auth.adapter.fixture';

describe('createApp (e2e)', () => {
  it('leaves initialization and listening to the caller and forwards Nest options', async () => {
    expectTypeOf(createApp).toEqualTypeOf<
      (
        definition: RocketsOptions,
        options?: Omit<NestApplicationOptions, 'abortOnError'>,
      ) => Promise<INestApplication>
    >();
    const definition: RocketsOptions = {
      auth: defineAuthAdapter(ServerAuthAdapterFixture),
      repository: defineTypeOrmRepository({
        type: 'sqlite',
        database: ':memory:',
        synchronize: true,
      }),
      userMetadata: defineZodUserMetadata(
        auditableEntity({ userId: f.string({ max: 255 }) }),
        { entityCompiler: typeOrmZodEntityCompiler },
      ),
    };
    const origin = 'https://client.example';
    const app = await createApp(definition, {
      logger: false,
      cors: { origin },
    });
    try {
      const server: Server = app.getHttpServer();
      expect(server.listening).toBe(false);
      app.setGlobalPrefix('v1');
      await app.init();
      expect(server.listening).toBe(false);

      await request(server).get('/v1/me').expect(401);
      const response = await request(server)
        .get('/v1/me')
        .set('Origin', origin)
        .set('Authorization', 'Bearer valid-token')
        .expect('Access-Control-Allow-Origin', origin)
        .expect(200);
      expect(response.body).toMatchObject({ id: 'serverauth-user-1' });
    } finally {
      await app.close();
    }
  });

  it('rejects a synchronous definition error', async () => {
    const auth = defineAuthAdapter(ServerAuthAdapterFixture);
    await expect(
      createApp({ auth: [auth, auth], enableGlobalGuard: false }),
    ).rejects.toThrow(/multi-adapter authentication chain/);
  });

  it('rejects a provider error even if another Nest bootstrap enables abortOnError', async () => {
    @Module({})
    class HostModule {}

    const failure = new Error('provider failed');
    const resource = defineModuleResource({
      providers: [
        {
          provide: 'broken',
          useFactory: async () => {
            // Reset the shared Nest factory's abort policy mid-bootstrap.
            const host = await NestFactory.createApplicationContext(
              HostModule,
              {
                logger: false,
              },
            );
            await host.close();
            throw failure;
          },
        },
      ],
    });
    const options: NestApplicationOptions = {
      logger: false,
      abortOnError: true,
    };
    const abort = vi.spyOn(process, 'abort').mockImplementation(() => {
      throw new Error('unexpected process.abort()');
    });
    try {
      await expect(createApp({ resources: [resource] }, options)).rejects.toBe(
        failure,
      );
      expect(abort).not.toHaveBeenCalled();
    } finally {
      abort.mockRestore();
    }
  });
});
