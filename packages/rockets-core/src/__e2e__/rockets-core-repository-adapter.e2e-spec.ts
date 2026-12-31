/**
 * How `RocketsCoreModule` hands entities to repository adapters: one
 * `RepositoryModule.forRoot({ adapters })`, each adapter's `register`
 * called once with every entity routed to it.
 */
import { vi, describe, it, expect } from 'vitest';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type {
  RepositoryAdapterInterface,
  RepositoryProviderOptions,
} from '@concepta/nestjs-repository';
import { getDynamicRepositoryToken } from '@concepta/nestjs-repository';
import { withOpenApi } from '@concepta/nestjs-core';
import { defineTypeOrmRepository } from '@concepta/rockets-repository-typeorm';
import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';
import { z } from 'zod';
import type {
  AuthAdapterInterface,
  AuthAttemptResult,
  AuthRequest,
} from '../domain/interfaces/auth-adapter.interface';
import { extractBearerToken } from '../infrastructure/auth/extract-bearer-token';
import { RocketsCoreModule } from '../rockets-core.module';
import { defineModuleResource } from '../infrastructure/resource/define-module-resource';
import { defineAuthAdapter } from '../infrastructure/auth/define-auth-adapter';

@Injectable()
class StubAuthAdapter implements AuthAdapterInterface {
  async authenticate(request: AuthRequest): Promise<AuthAttemptResult> {
    const token = extractBearerToken(request);
    if (token === null) return { matched: false };
    return { matched: true, error: new UnauthorizedException() };
  }
}

@Entity('adapter_widgets')
class WidgetEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
}

@Entity('adapter_gadgets')
class GadgetEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
}

@Entity('adapter_user_metadata')
class StubMetadataEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column() userId!: string;
  @CreateDateColumn() dateCreated!: Date;
  @UpdateDateColumn() dateUpdated!: Date;
  @DeleteDateColumn() dateDeleted!: Date | null;
  @VersionColumn() version!: number;
}

const metadataConfig = {
  entity: StubMetadataEntity,
  updateSchema: withOpenApi(z.object({}), 'AdapterMetadataUpdateDto'),
  responseSchema: withOpenApi(
    z.object({ id: z.string(), userId: z.string() }),
    'AdapterMetadataResponseDto',
  ),
};

/** A real SQLite adapter whose `register` is observed. */
function spiedAdapter(connectionName?: string) {
  const adapter = defineTypeOrmRepository({
    ...(connectionName ? { name: connectionName } : {}),
    type: 'better-sqlite3',
    database: ':memory:',
    synchronize: true,
    dropSchema: true,
  });
  const register = vi.fn((entities: RepositoryProviderOptions[]) =>
    adapter.register(entities),
  );
  const spied: RepositoryAdapterInterface = { name: adapter.name, register };
  return { adapter: spied, register };
}

function keysOf(entities: RepositoryProviderOptions[]): string[] {
  return entities.map((entity) => entity.key).sort();
}

// None of these apps registers an APP_GUARD: they measure repository
// wiring, so each opts out of the authentication-guard requirement.
const noGuard = { routePolicy: { requireAuthGuard: false } } as const;

describe('RocketsCoreModule — repository adapters (e2e)', () => {
  it('registers every entity of the root adapter in one call', async () => {
    const root = spiedAdapter();

    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(StubAuthAdapter),
          providers: [StubAuthAdapter],
          userMetadata: metadataConfig,
          repository: root.adapter,
          resources: [
            defineModuleResource({
              entities: [
                { key: 'widget', entity: WidgetEntity },
                { key: 'gadget', entity: GadgetEntity },
              ],
            }),
          ],
          global: true,
          ...noGuard,
        }),
      ],
    }).compile();

    expect(root.register).toHaveBeenCalledTimes(1);
    expect(keysOf(root.register.mock.calls[0][0])).toEqual(
      ['gadget', 'userMetadata', 'widget'].sort(),
    );
    expect(moduleRef.get(getDynamicRepositoryToken('widget'))).toBeDefined();
    await moduleRef.close();
  });

  it('routes a per-entity override to its own adapter', async () => {
    const root = spiedAdapter();
    const alternate = spiedAdapter('alternate');

    const moduleRef = await Test.createTestingModule({
      imports: [
        RocketsCoreModule.forRoot({
          auth: defineAuthAdapter(StubAuthAdapter),
          providers: [StubAuthAdapter],
          userMetadata: metadataConfig,
          repository: root.adapter,
          resources: [
            defineModuleResource({
              entities: [
                { key: 'widget', entity: WidgetEntity },
                {
                  key: 'gadget',
                  entity: GadgetEntity,
                  repository: alternate.adapter,
                },
              ],
            }),
          ],
          global: true,
          ...noGuard,
        }),
      ],
    }).compile();

    expect(root.register).toHaveBeenCalledTimes(1);
    expect(alternate.register).toHaveBeenCalledTimes(1);
    expect(keysOf(root.register.mock.calls[0][0])).not.toContain('gadget');
    expect(keysOf(alternate.register.mock.calls[0][0])).toEqual(['gadget']);
    await moduleRef.close();
  });

  it('refuses two different adapters with the same name', () => {
    const root = spiedAdapter();
    const impostor: RepositoryAdapterInterface = {
      name: root.adapter.name,
      register: root.adapter.register,
    };

    expect(() =>
      RocketsCoreModule.forRoot({
        auth: defineAuthAdapter(StubAuthAdapter),
        providers: [StubAuthAdapter],
        userMetadata: metadataConfig,
        repository: root.adapter,
        resources: [
          defineModuleResource({
            entities: [
              { key: 'gadget', entity: GadgetEntity, repository: impostor },
            ],
          }),
        ],
        global: true,
        ...noGuard,
      }),
    ).toThrow(/two different repository adapters are named/);
  });
});
