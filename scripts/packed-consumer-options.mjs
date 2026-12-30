import { parseArgs } from 'node:util';

// A typo in --published must never turn a registry check into a local pack.
export function parseConsumerOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      published: { type: 'string' },
      'expect-version': { type: 'string' },
    },
  });

  for (const [name, value] of Object.entries(values)) {
    if (!value.trim()) throw new Error(`--${name} requires a value.`);
  }
  return {
    publishedTag: values.published,
    expectedVersion: values['expect-version'],
  };
}
