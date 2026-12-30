// Run the same two-user walkthrough against the workspace build and npm install.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

const tokens = { alice: randomUUID(), bob: randomUUID() };
const outDir = process.argv[2];
const entry = join(basename(outDir), 'main.js');
const server = spawn(process.execPath, [entry], {
  cwd: dirname(outDir),
  env: {
    ...process.env,
    ALICE_TOKEN: tokens.alice,
    BOB_TOKEN: tokens.bob,
    PORT: '0',
  },
  stdio: ['ignore', 'pipe', 'inherit'],
  timeout: 60_000,
});
const closed = once(server, 'close');

try {
  let port;
  for await (const line of createInterface({ input: server.stdout })) {
    const match = line.match(
      /^Tasks API listening on http:\/\/127\.0\.0\.1:(\d+)$/,
    );
    if (match) {
      port = Number(match[1]);
      break;
    }
  }
  assert.ok(
    port > 0 && port <= 65535,
    `node ${entry} exited before listening on loopback`,
  );
  let requests = 0;
  let exercised = 0;
  let guarded = 0;

  async function send(method, path, status, who = 'anonymous', body) {
    const headers = {};
    if (tokens[who]) headers.authorization = 'Bearer ' + tokens[who];
    if (body) headers['content-type'] = 'application/json';
    const url = new URL('http://127.0.0.1');
    url.port = String(port);
    url.pathname = path;
    const response = await fetch(url, {
      method,
      headers,
      body: JSON.stringify(body),
      redirect: 'error',
    });
    const label = `${who} ${method} ${path} -> ${response.status}`;
    console.log(label);
    assert.equal(response.status, status, label);
    requests++;
    if (status === 401) guarded++;
    if (response.ok && path !== '/api-json') exercised++;
    if (status !== 204) return response.json();
  }

  async function expectList(user, rows) {
    const page = await send('GET', '/tasks', 200, user);
    assert.equal(page.total, rows.length);
    assert.deepEqual(page.data, rows);
  }

  const doc = await send('GET', '/api-json', 200);
  const collection = doc.paths['/tasks'];
  const detail = doc.paths['/tasks/{id}'];
  assert.ok(collection?.get && collection.post, 'Expected GET and POST /tasks');
  assert.ok(
    detail?.get && detail.patch && detail.delete,
    'Expected GET, PATCH and DELETE /tasks/{id}',
  );
  for (const name of ['TaskCreateDto', 'TaskUpdateDto', 'TaskResponseDto']) {
    assert.ok(doc.components.schemas[name], `Missing OpenAPI schema ${name}`);
  }
  await send('GET', '/tasks', 401);
  await send('POST', '/tasks', 400, 'alice', {});
  const title = 'Write the first test';
  const task = await send('POST', '/tasks', 201, 'alice', {
    title,
    userId: 'bob',
  });
  assert.ok(task.id);
  assert.deepEqual(task, { id: task.id, title, done: false, userId: 'alice' });
  const item = '/tasks/' + encodeURIComponent(task.id);
  assert.deepEqual(await send('GET', item, 200, 'alice'), task);
  await expectList('bob', []);
  await send('GET', item, 404, 'bob');

  const bobTask = await send('POST', '/tasks', 201, 'bob', {
    title: 'Review the first test',
  });
  assert.ok(bobTask.id && bobTask.id !== task.id);
  assert.equal(bobTask.userId, 'bob');
  await expectList('alice', [task]);
  await expectList('bob', [bobTask]);

  const updated = await send('PATCH', item, 200, 'alice', { done: true });
  assert.deepEqual(updated, { ...task, done: true });
  await send('DELETE', item, 204, 'alice');
  await send('GET', item, 404, 'alice');
  console.log(
    `BOOTED tasks (requests ${requests}, exercised ${exercised}, guarded ${guarded}, rejected writes 0)`,
  );
} finally {
  server.kill();
  await closed;
}
