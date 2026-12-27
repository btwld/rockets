import type { INestApplication, NestApplicationOptions } from '@nestjs/common';
import { NestFactoryStatic } from '@nestjs/core/nest-factory';

import { createServer } from './create-server';
import type { RocketsOptions } from './rockets.module-definition';

/**
 * Create a Nest application ready for configuration. The caller owns
 * initialization, listening and shutdown. Setup errors reject the promise.
 */
export async function createApp(
  definition: RocketsOptions,
  nestOptions?: Omit<NestApplicationOptions, 'abortOnError'>,
): Promise<INestApplication> {
  const entry = createServer(definition);
  // Nest's default adapter loader exits if the driver is missing, even with
  // abortOnError disabled. Load it here so module-only hosts can omit it.
  const { ExpressAdapter } = await import('@nestjs/platform-express');
  // Nest rereads abortOnError after async providers settle. A concurrent host
  // bootstrap can change that flag on the shared NestFactory singleton.
  return new NestFactoryStatic().create(entry, new ExpressAdapter(), {
    ...nestOptions,
    abortOnError: false,
  });
}
