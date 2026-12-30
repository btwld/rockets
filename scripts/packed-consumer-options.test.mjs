import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseConsumerOptions } from './packed-consumer-options.mjs';

test('local packing and published baselines need no expected version', () => {
  assert.deepEqual(parseConsumerOptions([]), {
    publishedTag: undefined,
    expectedVersion: undefined,
  });
  assert.deepEqual(parseConsumerOptions(['--published', 'alpha']), {
    publishedTag: 'alpha',
    expectedVersion: undefined,
  });
});

test('both CLI syntaxes select the registry and enforce the version', () => {
  const version = '0.1.0-alpha.4';
  for (const args of [
    ['--published', 'alpha', '--expect-version', version],
    ['--published=alpha', `--expect-version=${version}`],
  ]) {
    assert.deepEqual(parseConsumerOptions(args), {
      publishedTag: 'alpha',
      expectedVersion: version,
    });
  }
});

test('invalid release arguments fail before packing or installing', () => {
  for (const args of [
    ['--publised', 'alpha'],
    ['--expect-verison=1.0.0'],
    ['--published', '--expect-version', '1.0.0'],
    ['--published='],
    ['--expect-version'],
    ['--expect-version', ' '],
    ['alpha'],
  ]) {
    assert.throws(() => parseConsumerOptions(args), args.join(' '));
  }
});
