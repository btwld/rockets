import { Test } from '@nestjs/testing';
import { describe, expect, it, vi } from 'vitest';

import { StorageErrorCode } from './storage.error.js';
import { StorageModule } from './storage.module.js';
import { StorageService } from './storage.service.js';
import { createMemoryStorageDriver } from './testing/index.js';

describe('StorageService cross-store operations', () => {
  it('streams transfers and reports skipped objects', async () => {
    const module = await Test.createTestingModule({
      imports: [
        StorageModule.forRoot({
          default: 'source',
          stores: [
            {
              driver: createMemoryStorageDriver({
                adapter: {
                  initial: {
                    'one.txt': 'one',
                    'two.txt': 'two',
                  },
                },
              }),
              name: 'source',
            },
            {
              driver: createMemoryStorageDriver({
                adapter: { initial: { 'backup/one.txt': 'existing' } },
              }),
              name: 'destination',
            },
          ],
        }),
      ],
    }).compile();
    const storage = module.get(StorageService);
    const progress: string[] = [];

    const result = await storage.transfer({
      from: 'source',
      onProgress: ({ key, status }) => {
        progress.push(`${status}:${key}`);
      },
      overwrite: false,
      to: 'destination',
      transformKey: (key) => `backup/${key}`,
    });

    expect(result).toEqual({
      skipped: ['one.txt'],
      transferred: ['two.txt'],
    });
    expect(progress.sort()).toEqual(['skipped:one.txt', 'transferred:two.txt']);
    await expect(
      storage.use('destination').downloadText('backup/two.txt'),
    ).resolves.toBe('two');
    await module.close();
  });

  it('supports dry-run and pruning sync plans', async () => {
    const module = await Test.createTestingModule({
      imports: [
        StorageModule.forRoot({
          stores: [
            {
              driver: createMemoryStorageDriver({
                adapter: { initial: { 'current.txt': 'new' } },
              }),
              name: 'source',
            },
            {
              driver: createMemoryStorageDriver({
                adapter: {
                  initial: {
                    'current.txt': 'outdated',
                    'stale.txt': 'stale',
                  },
                },
              }),
              name: 'destination',
            },
          ],
        }),
      ],
    }).compile();
    const storage = module.get(StorageService);

    await expect(
      storage.sync({
        compare: 'size',
        dryRun: true,
        from: 'source',
        prune: true,
        to: 'destination',
      }),
    ).resolves.toEqual({
      deleted: ['stale.txt'],
      skipped: [],
      uploaded: ['current.txt'],
    });

    const applied = await storage.sync({
      compare: 'etag',
      from: 'source',
      prune: true,
      to: 'destination',
    });
    expect(applied.deleted).toEqual(['stale.txt']);
    expect(applied.uploaded).toEqual(['current.txt']);
    await expect(storage.use('destination').exists('stale.txt')).resolves.toBe(
      false,
    );
    await module.close();
  });

  it('writes, compares, and prunes inside destinationPrefix', async () => {
    const module = await Test.createTestingModule({
      imports: [
        StorageModule.forRoot({
          stores: [
            {
              driver: createMemoryStorageDriver({
                adapter: { initial: { 'current.txt': 'new' } },
              }),
              name: 'source',
            },
            {
              driver: createMemoryStorageDriver({
                adapter: { initial: { 'workspace/stale.txt': 'stale' } },
              }),
              name: 'destination',
            },
          ],
        }),
      ],
    }).compile();
    const storage = module.get(StorageService);

    const result = await storage.sync({
      destinationPrefix: 'workspace/',
      from: 'source',
      prune: true,
      to: 'destination',
      transformKey: (key) => `nested/${key}`,
    });

    expect(result).toEqual({
      deleted: ['workspace/stale.txt'],
      skipped: [],
      uploaded: ['current.txt'],
    });
    await expect(
      storage.use('destination').downloadText('workspace/nested/current.txt'),
    ).resolves.toBe('new');
    await expect(
      storage.use('destination').exists('nested/current.txt'),
    ).resolves.toBe(false);
    await module.close();
  });

  describe.each(['archive', 'archive/', 'archive///'])(
    'pruning with destinationPrefix %j',
    (destinationPrefix) => {
      const destinationSeed = {
        archive: 'object named exactly archive',
        'archive/current.txt': 'outdated',
        'archive/stale.txt': 'stale',
        'archive-old/kept.txt': 'sibling',
        'outside.txt': 'outside',
      };
      const survivors = [
        'archive',
        'archive-old/kept.txt',
        'archive/current.txt',
        'outside.txt',
      ];

      async function createStorage(sourceSeed: Record<string, string>) {
        const destination = createMemoryStorageDriver({
          adapter: { initial: destinationSeed },
        });
        // A provider that ignores the requested prefix and returns every key
        // must still only prune inside the directory. The prefix the service
        // requested is recorded before it is discarded.
        const requestedPrefixes: (string | undefined)[] = [];
        const list = destination.list.bind(destination);
        destination.list = (listOptions) => {
          requestedPrefixes.push(listOptions?.prefix);
          return list({ ...listOptions, prefix: '' });
        };
        const module = await Test.createTestingModule({
          imports: [
            StorageModule.forRoot({
              stores: [
                {
                  driver: createMemoryStorageDriver({
                    adapter: { initial: sourceSeed },
                  }),
                  name: 'source',
                },
                { driver: destination, name: 'destination' },
              ],
            }),
          ],
        }).compile();
        return {
          module,
          requestedPrefixes,
          storage: module.get(StorageService),
        };
      }

      async function destinationKeys(storage: StorageService) {
        const keys: string[] = [];
        for await (const object of storage.use('destination').listAll()) {
          keys.push(object.key);
        }
        return keys.sort();
      }

      it('plans and deletes only keys inside the directory', async () => {
        const { module, requestedPrefixes, storage } = await createStorage({
          'current.txt': 'new',
        });

        await expect(
          storage.sync({
            destinationPrefix,
            dryRun: true,
            from: 'source',
            prune: true,
            to: 'destination',
          }),
        ).resolves.toEqual({
          deleted: ['archive/stale.txt'],
          skipped: [],
          uploaded: ['current.txt'],
        });
        expect([...new Set(requestedPrefixes)]).toEqual(['archive/']);
        requestedPrefixes.length = 0;

        await expect(
          storage.sync({
            destinationPrefix,
            from: 'source',
            prune: true,
            to: 'destination',
          }),
        ).resolves.toEqual({
          deleted: ['archive/stale.txt'],
          skipped: [],
          uploaded: ['current.txt'],
        });
        expect([...new Set(requestedPrefixes)]).toEqual(['archive/']);
        await expect(destinationKeys(storage)).resolves.toEqual(survivors);
        await expect(
          storage.use('destination').downloadText('archive/current.txt'),
        ).resolves.toBe('new');
        await module.close();
      });

      it('prunes only the directory when the source is empty', async () => {
        const { module, storage } = await createStorage({});

        await expect(
          storage.sync({
            destinationPrefix,
            dryRun: true,
            from: 'source',
            prune: true,
            to: 'destination',
          }),
        ).resolves.toEqual({
          deleted: ['archive/current.txt', 'archive/stale.txt'],
          skipped: [],
          uploaded: [],
        });

        await storage.sync({
          destinationPrefix,
          from: 'source',
          prune: true,
          to: 'destination',
        });
        await expect(destinationKeys(storage)).resolves.toEqual([
          'archive',
          'archive-old/kept.txt',
          'outside.txt',
        ]);
        await module.close();
      });
    },
  );

  it.each(['', '///', '/archive', 'a/../archive', 'a//b', '\\archive'])(
    'rejects destinationPrefix %j before walking an empty source',
    async (destinationPrefix) => {
      const sourceDriver = createMemoryStorageDriver();
      const destinationDriver = createMemoryStorageDriver({
        adapter: { initial: { 'archive/kept.txt': 'kept' } },
      });
      const sourceList = vi.spyOn(sourceDriver, 'list');
      const destinationList = vi.spyOn(destinationDriver, 'list');
      const module = await Test.createTestingModule({
        imports: [
          StorageModule.forRoot({
            stores: [
              { driver: sourceDriver, name: 'source' },
              { driver: destinationDriver, name: 'destination' },
            ],
          }),
        ],
      }).compile();
      const storage = module.get(StorageService);

      for (const dryRun of [true, false]) {
        await expect(
          storage.sync({
            destinationPrefix,
            dryRun,
            from: 'source',
            prefix: 'archive/',
            prune: true,
            to: 'destination',
          }),
        ).rejects.toMatchObject({ code: StorageErrorCode.INVALID_ARGUMENT });
      }
      expect(sourceList).not.toHaveBeenCalled();
      expect(destinationList).not.toHaveBeenCalled();
      await expect(
        storage.use('destination').exists('archive/kept.txt'),
      ).resolves.toBe(true);
      await module.close();
    },
  );

  it('rejects transformed keys that could escape destinationPrefix', async () => {
    const module = await Test.createTestingModule({
      imports: [
        StorageModule.forRoot({
          stores: [
            {
              driver: createMemoryStorageDriver({
                adapter: { initial: { 'source.txt': 'source' } },
              }),
              name: 'source',
            },
            {
              driver: createMemoryStorageDriver(),
              name: 'destination',
            },
          ],
        }),
      ],
    }).compile();
    const storage = module.get(StorageService);

    await expect(
      storage.sync({
        destinationPrefix: 'workspace/',
        from: 'source',
        to: 'destination',
        transformKey: () => '../outside.txt',
      }),
    ).rejects.toMatchObject({
      code: StorageErrorCode.INVALID_ARGUMENT,
    });
    await expect(
      storage.use('destination').exists('outside.txt'),
    ).resolves.toBe(false);
    await module.close();
  });

  it('rejects unsafe same-store transfer', async () => {
    const module = await Test.createTestingModule({
      imports: [
        StorageModule.forRoot({
          stores: [
            {
              driver: createMemoryStorageDriver(),
              name: 'only',
            },
          ],
        }),
      ],
    }).compile();
    const storage = module.get(StorageService);

    await expect(
      storage.transfer({ from: 'only', to: 'only' }),
    ).rejects.toMatchObject({
      code: StorageErrorCode.INVALID_ARGUMENT,
    });
    await module.close();
  });
});
