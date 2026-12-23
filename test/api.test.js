import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.js';

test('register, post, read, and block anonymous access', async t => {
  const server = createApp(':memory:').listen(0);
  t.after(() => server.close());
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  const post = (path, body, cookie = '') => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: JSON.stringify(body) });

  assert.equal((await fetch(base + 'posts')).status, 401);
  const reg = await post('register', { username: 'tester', email: 't@example.com', password: 'password123' });
  assert.equal(reg.status, 200);
  const cookie = reg.headers.get('set-cookie').split(';')[0];
  assert.equal((await post('posts', { body: 'hello' }, cookie)).status, 200);
  const posts = await (await fetch(base + 'posts', { headers: { cookie } })).json();
  assert.equal(posts[0].body, 'hello');
});
