import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
let directories = args;
if (args[1] === '--') {
  // Coverage scripts pass their default directory followed by Vitest's arguments.
  const { parseCLI } = await import('vitest/node');
  const { options } = parseCLI(['vitest', 'run', ...args.slice(2)]);
  directories = [options.coverage?.reportsDirectory ?? args[0]];
}
assert.ok(directories.length, 'Pass at least one coverage directory');

const testSource =
  /\.(?:spec|e2e-spec|emulator-spec)\.ts$|(?:^|\/)__(?:e2e|fixtures|mocks|stubs)__\//;
let reference;
for (const directory of directories) {
  const path = join(directory, 'coverage-final.json');
  const report = JSON.parse(readFileSync(path, 'utf8'));
  const files = Object.keys(report).sort();
  assert.ok(
    files.length && files.every((file) => report[file]?.path === file),
    `${path} is empty or invalid`,
  );
  const leaks = files.filter((file) =>
    testSource.test(file.replaceAll('\\', '/')),
  );
  assert.equal(
    leaks.length,
    0,
    `${path} includes test source\n${leaks.join('\n')}`,
  );
  reference ??= files;
  assert.deepEqual(files, reference, `${path} differs from ${directories[0]}`);
  console.log(`${path} covers ${files.length} production files`);
}
