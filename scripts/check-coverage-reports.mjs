import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const directories = process.argv.slice(2);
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
