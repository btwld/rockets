import { afterEach, describe, expect, it, vi } from 'vitest';
import { TypeOrmModule, type TypeOrmModuleOptions } from '@nestjs/typeorm';
import { TypeOrmRepositoryModule } from '@concepta/nestjs-repository-typeorm';
import {
  Column,
  DataSource,
  Entity,
  PrimaryGeneratedColumn,
  VersionColumn,
} from 'typeorm';

// Imported from the package index (not the module directly) so this spec fails
// to compile if `defineTypeOrmRepository` stops being part of the public
// surface — the bootstrap is owned by this package, not the server.
import { defineTypeOrmRepository } from './index';

type TypeOrmRepositoryFeatureInput = Parameters<
  typeof TypeOrmRepositoryModule.forFeature
>[0];
type TypeOrmRepositoryFeatureModule = ReturnType<
  typeof TypeOrmRepositoryModule.forFeature
>;

class TypeOrmRepositorySpecEntity {
  id!: string;
}

@Entity('stored_fields_versioned')
class VersionedSpecEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Column({ type: 'varchar' }) title!: string;
  @VersionColumn() revision!: number;
}

@Entity('stored_fields_plain')
class PlainSpecEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
}

describe('defineTypeOrmRepository', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is owned by the TypeORM adapter package and delegates feature registration', () => {
    const repository = defineTypeOrmRepository({
      type: 'sqlite',
      database: ':memory:',
    });
    const entities: TypeOrmRepositoryFeatureInput = [
      { key: 'typeormRepositorySpec', entity: TypeOrmRepositorySpecEntity },
    ];
    const featureModule: TypeOrmRepositoryFeatureModule = {
      module: TypeOrmRepositorySpecEntity,
    };
    const forFeature = vi
      .spyOn(TypeOrmRepositoryModule, 'forFeature')
      .mockReturnValue(featureModule);

    expect(repository.storedFields?.inject).toEqual([DataSource]);
    expect(repository.sharedConnection).toBe(true);
    expect(defineTypeOrmRepository({ type: 'postgres' }).sharedConnection).toBe(
      false,
    );
    expect(repository.forFeature(entities)).toBe(featureModule);
    expect(forFeature).toHaveBeenCalledWith(entities);
  });

  it('builds a TypeORM root module with the planner entity list', () => {
    const connection: TypeOrmModuleOptions = {
      type: 'sqlite',
      database: ':memory:',
      synchronize: true,
    };
    const repository = defineTypeOrmRepository(connection);
    const forRoot = vi.spyOn(TypeOrmModule, 'forRoot');

    repository.forRoot([TypeOrmRepositorySpecEntity]);

    expect(forRoot).toHaveBeenCalledWith({
      ...connection,
      entities: [TypeOrmRepositorySpecEntity],
    });
  });

  it('reports the version column a mapped class declares', async () => {
    const connection: TypeOrmModuleOptions = {
      type: 'sqlite',
      database: ':memory:',
    };
    const dataSource = new DataSource({
      type: 'sqlite',
      database: ':memory:',
      entities: [VersionedSpecEntity, PlainSpecEntity],
    });
    await dataSource.initialize();
    try {
      const source = defineTypeOrmRepository(connection).storedFields;
      expect(source?.resolve(VersionedSpecEntity, dataSource).version).toBe(
        'revision',
      );
      expect(source?.resolve(PlainSpecEntity, dataSource)).not.toHaveProperty(
        'version',
      );
    } finally {
      await dataSource.destroy();
    }
  });
});
