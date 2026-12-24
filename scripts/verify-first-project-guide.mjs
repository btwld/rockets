import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const firstProject = 'guides/starting-a-new-project.md';
export const firstProjectProbe = fileURLToPath(
  new URL('./probe-first-project.mjs', import.meta.url),
);

const scripts = { build: 'tsc -p tsconfig.json' };

export function firstProjectConfig(markdown) {
  const files = new Map();
  for (const [, name, contents] of markdown.matchAll(
    /^```json (\w+\.json)\n([\s\S]*?)^```$/gm,
  )) {
    assert.ok(!files.has(name), `Duplicate ${name}`);
    files.set(name, JSON.parse(contents));
  }
  const manifest = files.get('package.json');
  const tsconfig = files.get('tsconfig.json');
  assert.ok(
    manifest?.private === true && tsconfig,
    'Expected package.json and tsconfig.json in the guide',
  );
  assert.deepEqual(manifest.scripts, scripts);
  assert.match(markdown, /^npm install$/m);
  // Check the documented launch as data. The probe uses fixed Node arguments.
  const run = markdown.match(/^```bash\nnpm run build\n([\s\S]*?)^```$/m);
  assert.deepEqual(
    run?.[1].trimEnd().split('\n'),
    [
      "alice=$(node -p 'crypto.randomUUID()')",
      "bob=$(node -p 'crypto.randomUUID()')",
      'ALICE_TOKEN="$alice" BOB_TOKEN="$bob" node dist/main.js &',
      'server=$!',
    ],
    'The run step must generate both local tokens and launch node dist/main.js',
  );
  assert.ok(
    manifest.dependencies['@nestjs/platform-express'],
    'Missing Nest HTTP driver',
  );
  assert.ok(
    manifest.devDependencies.typescript,
    'Missing local TypeScript compiler',
  );
  for (const [name, version] of Object.entries({
    ...manifest.dependencies,
    ...manifest.devDependencies,
  })) {
    assert.match(
      version,
      /^\d+\.\d+\.\d+(-[\w.]+)?$/,
      `Pin an exact version for ${name}`,
    );
  }
  return { manifest, tsconfig };
}

// The workspace build flattens dependencies and supplies a different tsconfig.
// Install only the named files from the guide. Never execute a shell fence.
export function verifyFirstProject(repositoryRoot, markdown, blocks) {
  const { manifest, tsconfig } = firstProjectConfig(markdown);
  const cwd = mkdtempSync(
    join(realpathSync(tmpdir()), 'rockets-first-project-'),
  );
  try {
    assert.ok(
      relative(repositoryRoot, cwd).startsWith('..' + sep),
      'Use a temp directory outside the checkout',
    );
    mkdirSync(join(cwd, 'src'));
    for (const { path, code } of blocks) {
      if (path === null) continue;
      assert.match(path, /^src\/[\w.-]+\.ts$/);
      writeFileSync(join(cwd, path), code + '\n', { flag: 'wx' });
    }
    // Run only the fixed build script checked above, never commands supplied by Markdown.
    writeFileSync(
      join(cwd, 'package.json'),
      JSON.stringify({ ...manifest, scripts }),
    );
    writeFileSync(join(cwd, 'tsconfig.json'), JSON.stringify(tsconfig));

    const env = { ...process.env };
    delete env.NODE_PATH;
    delete env.NODE_OPTIONS;
    function run(command, args) {
      execFileSync(command, args, {
        cwd,
        env,
        stdio: 'inherit',
        timeout: 300_000,
      });
    }
    console.log(`First project in ${cwd} using Node ${process.version}, npm`);
    run('npm', ['--version']);
    run('npm', ['install', '--no-audit', '--no-fund']);
    run('npm', ['run', 'build']);
    run(process.execPath, [firstProjectProbe, join(cwd, 'dist')]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
