import { describe, expect, it, vi } from 'vitest';

// Imported from the package index (not the module directly) so this spec fails
// to compile if `createServer` stops being part of the public surface.
import { createApp, createServer } from './index';
import { RocketsModule } from './rockets.module';

// A host embedding the module may run on a different HTTP platform.
const loadDriver = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error('Missing @nestjs/platform-express');
  }),
);
vi.mock('@nestjs/platform-express', loadDriver);

describe('createServer', () => {
  it('materializes a Nest entry module from one Rockets definition', () => {
    const entryModule = createServer({
      enableGlobalGuard: false,
      disableController: { me: true },
    });

    expect(entryModule.module).toBe(RocketsModule);
  });

  it('only needs the Express driver when creating the application', async () => {
    expect(loadDriver).not.toHaveBeenCalled();
    await expect(createApp({})).rejects.toThrow();
    expect(loadDriver).toHaveBeenCalledOnce();
  });
});
