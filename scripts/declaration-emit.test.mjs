import { spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';

// A consumer that emits declarations must be able to NAME the inferred type
// of every exported resource (TS2742 otherwise). That needs each type in the
// result to be reachable from an entry point the consumer's program loads.
// Workspace symlinks hide the failure — TypeScript then names the file by a
// relative path — so the built packages are COPIED into a real node_modules,
// as an install would place them. Their own dependencies (zod, Nest, the
// upstream engine) resolve from the repository root above. Requires a fresh
// `yarn build`.

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const consumerRoot = join(repositoryRoot, '.cache', 'declaration-emit');
const tsc = join(repositoryRoot, 'node_modules', 'typescript', 'bin', 'tsc');

const installed = [
  ['rockets-server', '@concepta/rockets'],
  ['rockets-core', '@concepta/rockets-core'],
];

const files = {
  'endpoint.ts': `import { defineResource } from '@concepta/rockets';
import { z } from 'zod';

export const boards = defineResource({
  path: 'boards/:board',
  params: z.object({ board: z.enum(['home', 'work']) }),
  actions: (op) => ({
    columns: op.read({
      output: z.object({ board: z.string() }),
      handler: ({ params }) => ({ board: params.board }),
    }),
  }),
});
`,
  'core-endpoint.ts': `import { defineResource } from '@concepta/rockets-core';
import { z } from 'zod';

export const echo = defineResource({
  path: 'echo',
  actions: (op) => ({
    shout: op.write({
      input: z.object({ text: z.string() }),
      output: z.object({ text: z.string() }),
      handler: ({ input }) => ({ text: input.text.toUpperCase() }),
    }),
  }),
});
`,
  'operations.ts': `import { operationResource } from '@concepta/rockets-core/zod';
import { z } from 'zod';

export const orgs = operationResource({
  path: 'orgs/:org',
  params: z.object({ org: z.string() }),
  operations: (op) => ({
    sync: op.write({
      path: 'repos/:repo',
      output: z.object({ repo: z.string() }),
      handler: ({ params }) => ({ repo: params.org + params.repo }),
    }),
  }),
});
`,
  'record.ts': `import { defineEntity, defineResource } from '@concepta/rockets';
import { z } from 'zod';

const Task = defineEntity({ title: z.string() });
const draft = z.strictObject({ title: z.string() });

export const tasks = defineResource({
  name: 'Task',
  entity: Task.extend({ ownerId: z.string() }),
  owner: 'ownerId',
  output: Task,
  operations: { list: true, create: { input: draft } },
  actions: (op) => ({
    grade: op.write({
      path: ':id/grade',
      input: draft,
      output: draft,
      handler: ({ input, params }) => ({ title: input.title + params.id }),
    }),
  }),
});
`,
};

test('exported resources emit declarations in an installed consumer', () => {
  rmSync(consumerRoot, { recursive: true, force: true });
  for (const [workspace, name] of installed) {
    const target = join(consumerRoot, 'node_modules', ...name.split('/'));
    mkdirSync(target, { recursive: true });
    const source = join(repositoryRoot, 'packages', workspace);
    cpSync(join(source, 'package.json'), join(target, 'package.json'));
    cpSync(join(source, 'dist'), join(target, 'dist'), { recursive: true });
  }
  writeFileSync(
    join(consumerRoot, 'package.json'),
    JSON.stringify({
      name: 'declaration-consumer',
      private: true,
      type: 'module',
    }),
  );
  writeFileSync(
    join(consumerRoot, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        declaration: true,
        emitDeclarationOnly: true,
        outDir: 'out',
        module: 'nodenext',
        moduleResolution: 'nodenext',
        skipLibCheck: true,
        target: 'ES2022',
      },
      include: Object.keys(files),
    }),
  );
  for (const [file, source] of Object.entries(files)) {
    writeFileSync(join(consumerRoot, file), source);
  }

  const result = spawnSync(process.execPath, [tsc, '-p', consumerRoot], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);

  for (const file of Object.keys(files)) {
    const emitted = readFileSync(
      join(consumerRoot, 'out', file.replace(/\.ts$/, '.d.ts')),
      'utf8',
    );
    // Named through public entry points, never a file inside dist.
    assert.doesNotMatch(emitted, /\/dist\//, `${file}:\n${emitted}`);
  }
  // Inference is kept: the typed params and output reach the declaration.
  const endpoint = readFileSync(
    join(consumerRoot, 'out', 'endpoint.d.ts'),
    'utf8',
  );
  assert.match(endpoint, /EffectiveParams<"boards\/:board"/);
  assert.match(endpoint, /board: string;/);
});
