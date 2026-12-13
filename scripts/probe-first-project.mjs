// Run the same two-user walkthrough against the workspace build and npm install.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const tokens = { alice: randomUUID(), bob: randomUUID() };
process.env.ALICE_TOKEN = tokens.alice;
process.env.BOB_TOKEN = tokens.bob;
process.env.PORT = '0';
const { bootstrap } = await import(
  pathToFileURL(join(process.argv[2], 'main.js'))
);
const app = await bootstrap();

try {
  const base = await app.getUrl();
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
  let requests = 0;
  let exercised = 0;
  let guarded = 0;

  async function send(method, path, status, who = 'anonymous', body) {
    const headers = {};
    if (tokens[who]) headers.authorization = 'Bearer ' + tokens[who];
    if (body) headers['content-type'] = 'application/json';
    const response = await fetch(base + path, {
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
  const item = '/tasks/' + task.id;
  assert.deepEqual(await send('GET', item, 200, 'alice'), task);
  assert.deepEqual((await send('GET', '/tasks', 200, 'bob')).data, []);
  await send('GET', item, 404, 'bob');
  const updated = await send('PATCH', item, 200, 'alice', { done: true });
  assert.deepEqual(updated, { ...task, done: true });
  await send('DELETE', item, 204, 'alice');
  await send('GET', item, 404, 'alice');
  console.log(
    `BOOTED tasks (requests ${requests}, exercised ${exercised}, guarded ${guarded}, rejected writes 0)`,
  );
} finally {
  await app.close();
}
