import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const checker = fileURLToPath(
  new URL('./check-coverage-reports.mjs', import.meta.url),
);

function report(t, ...files) {
  const dir = mkdtempSync(join(tmpdir(), 'rockets-coverage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entries = files.map((file) => {
    const path = `packages/demo/src/${file}`;
    return [path, { path }];
  });
  writeFileSync(
    join(dir, 'coverage-final.json'),
    JSON.stringify(Object.fromEntries(entries)),
  );
  return dir;
}

function check(...directories) {
  return spawnSync(process.execPath, [checker, ...directories], {
    encoding: 'utf8',
  });
}

test('rejects leaked emulator specs and e2e helpers', (t) => {
  const result = check(
    report(t, 'widget.ts', 'widget.emulator-spec.ts', '__e2e__/helper.ts'),
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /widget\.emulator-spec\.ts/);
  assert.match(result.stderr, /__e2e__\/helper\.ts/);
});

test('rejects missing or empty reports', (t) => {
  assert.match(check(join(report(t), 'missing')).stderr, /ENOENT/);
  assert.match(check(report(t)).stderr, /empty or invalid/);
});

test('compares production files regardless of order', (t) => {
  const unit = report(t, 'widget.ts', 'other.ts');
  assert.match(check(unit, report(t, 'widget.ts')).stderr, /differs/);
  const result = check(unit, report(t, 'other.ts', 'widget.ts'));
  assert.equal(result.status, 0, result.stderr);
});

test('checks the selected Vitest report even if the default is stale or absent', (t) => {
  const clean = report(t, 'widget.ts');
  const stale = report(t, 'widget.ts', 'helper.ts');
  const invalid = report(t, 'widget.emulator-spec.ts');
  const missing = join(clean, 'missing');
  const flag = '--coverage.reportsDirectory';

  const absent = check(missing, '--', '--maxWorkers=2', `${flag}=${clean}`);
  assert.equal(absent.status, 0, absent.stderr);
  const override = check(stale, '--', flag, invalid);
  assert.equal(override.status, 1);
  assert.match(override.stderr, /widget\.emulator-spec\.ts/);
  assert.match(check(stale, '--', flag, missing).stderr, /ENOENT/);
  assert.equal(check(clean, '--', '--maxWorkers=2').status, 0);
});
