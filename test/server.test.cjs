'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { once } = require('node:events');
const { createApp } = require('../server.cjs');

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meal-picker-test-'));
  const dataDir = path.join(dir, 'data');
  const publicDir = path.join(dir, 'public');
  fs.mkdirSync(publicDir);
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>Mobile</title>');
  fs.writeFileSync(path.join(publicDir, 'admin.html'), '<!doctype html><title>Admin</title>');
  let server;
  let base;
  let cookie;
  async function launch() {
    server = createApp({ dataDir, publicDir });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
    const response = await fetch(`${base}/api/admin/session`);
    assert.equal(response.status, 200);
    cookie = response.headers.get('set-cookie').split(';')[0];
  }
  async function close() {
    if (!server?.listening) return;
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  await launch();
  t.after(async () => {
    await close();
    const resolved = path.resolve(dir);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('meal-picker-test-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  return {
    dir, dataDir,
    get base() { return base; },
    get cookie() { return cookie; },
    async restart() { await close(); await launch(); },
    async request(route, { method = 'GET', body, admin = false, headers = {} } = {}) {
      const options = { method, headers: { ...headers } };
      if (admin) Object.assign(options.headers, { cookie, origin: base, 'x-requested-with': 'meal-picker' });
      if (body !== undefined) {
        options.headers['content-type'] = 'application/json';
        options.body = JSON.stringify(body);
      }
      const response = await fetch(`${base}${route}`, options);
      const contentType = response.headers.get('content-type') || '';
      return { response, status: response.status, body: contentType.includes('application/json') ? await response.json() : await response.text() };
    },
  };
}

test('first start seeds data and subsequent launches retain edits', async t => {
  const app = await fixture(t);
  const initial = await app.request('/api/dishes');
  assert.equal(initial.body.dishes.length, 8);
  assert.equal(initial.body.revision, 1);
  const add = await app.request('/api/dishes', { method: 'POST', admin: true, body: { names: ['  水煮鱼  ', '水煮鱼'], category: '川菜' } });
  assert.equal(add.status, 200);
  assert.equal(add.body.added, 1);
  assert.equal(add.body.dishes.at(-1).name, '水煮鱼');
  await app.restart();
  const reloaded = await app.request('/api/dishes');
  assert.deepEqual(reloaded.body, { revision: add.body.revision, dishes: add.body.dishes });
  assert.equal(fs.readdirSync(app.dataDir).length, 1, 'atomic save leaves no temporary files');
});

test('CRUD updates persist and picking uses the enabled category pool', async t => {
  const app = await fixture(t);
  const add = await app.request('/api/dishes', { method: 'POST', admin: true, body: { names: ['凉拌黄瓜', '清炒西兰花'], category: '测试蔬菜' } });
  const [first, second] = add.body.dishes.slice(-2);
  const disable = await app.request(`/api/dishes/${first.id}`, { method: 'PATCH', admin: true, body: { enabled: false } });
  assert.equal(disable.body.dishes.find(d => d.id === first.id).enabled, false);
  for (let i = 0; i < 10; i++) {
    const pick = await app.request('/api/pick', { method: 'POST', body: { category: '测试蔬菜' } });
    assert.equal(pick.status, 200);
    assert.equal(pick.body.dish.id, second.id);
    assert.equal(pick.body.total, 1);
  }
  const edit = await app.request(`/api/dishes/${second.id}`, { method: 'PATCH', admin: true, body: { name: '白灼西兰花', category: '轻食' } });
  assert.equal(edit.body.dishes.find(d => d.id === second.id).name, '白灼西兰花');
  const emptyCategory = await app.request('/api/pick', { method: 'POST', body: { category: '测试蔬菜' } });
  assert.equal(emptyCategory.status, 409);
  const deleted = await app.request(`/api/dishes/${second.id}`, { method: 'DELETE', admin: true });
  assert.ok(!deleted.body.dishes.some(d => d.id === second.id));
  assert.equal((await app.request(`/api/dishes/${second.id}`, { method: 'DELETE', admin: true })).status, 404);
});

test('empty saved list stays empty after restart and returns an actionable pick error', async t => {
  const app = await fixture(t);
  const all = await app.request('/api/dishes');
  for (const dish of all.body.dishes) {
    assert.equal((await app.request(`/api/dishes/${dish.id}`, { method: 'DELETE', admin: true })).status, 200);
  }
  await app.restart();
  assert.deepEqual((await app.request('/api/dishes')).body.dishes, []);
  const pick = await app.request('/api/pick', { method: 'POST', body: {} });
  assert.equal(pick.status, 409);
  assert.match(pick.body.error, /添加或启用/);
});

test('admin writes enforce cookie, custom header and same origin', async t => {
  const app = await fixture(t);
  const body = JSON.stringify({ names: ['不应写入'], category: '测试' });
  const goodHeaders = { cookie: app.cookie, origin: app.base, 'x-requested-with': 'meal-picker', 'content-type': 'application/json' };
  for (const omitted of ['cookie', 'origin', 'x-requested-with']) {
    const headers = { ...goodHeaders };
    delete headers[omitted];
    const response = await fetch(`${app.base}/api/dishes`, { method: 'POST', headers, body });
    assert.equal(response.status, 403, `${omitted} must be present`);
  }
  const foreign = await fetch(`${app.base}/api/dishes`, { method: 'POST', headers: { ...goodHeaders, origin: 'http://evil.example' }, body });
  assert.equal(foreign.status, 403);
  assert.equal((await app.request('/api/dishes')).body.dishes.length, 8);
  const cookieResponse = await fetch(`${app.base}/api/admin/session`);
  assert.match(cookieResponse.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
});

test('admin rejects a nonlocal Host even when the connection comes from localhost', async t => {
  const app = await fixture(t);
  for (const route of ['/admin', '/api/admin/session', '/api/network', '/api/qr?url=http://evil.example']) {
    const status = await new Promise((resolve, reject) => {
      const req = http.get(`${app.base}${route}`, { headers: { host: 'evil.example' } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', reject);
    });
    assert.equal(status, 403);
  }
});

test('invalid and oversized input never modifies stored dishes', async t => {
  const app = await fixture(t);
  const initial = (await app.request('/api/dishes')).body;
  const cases = [
    { names: [] }, { names: [''] }, { names: [42] }, { names: ['菜'.repeat(41)] },
    { names: ['合法'], category: '' }, { names: ['合法'], category: '类'.repeat(21) },
    { names: Array.from({ length: 493 }, (_, i) => `菜品${i}`), category: '超额' },
  ];
  for (const body of cases) assert.equal((await app.request('/api/dishes', { method: 'POST', body, admin: true })).status, 400);
  const firstId = initial.dishes[0].id;
  assert.equal((await app.request(`/api/dishes/${firstId}`, { method: 'PATCH', body: { enabled: 'false' }, admin: true })).status, 400);
  assert.equal((await app.request(`/api/dishes/${firstId}`, { method: 'PATCH', body: { name: initial.dishes[1].name }, admin: true })).status, 409);
  assert.equal((await app.request(`/api/dishes/${firstId}`, { method: 'PATCH', body: { id: 'replaced' }, admin: true })).status, 400);
  const oversized = await app.request('/api/dishes', { method: 'POST', admin: true, body: { names: ['x'.repeat(70_000)] } });
  assert.equal(oversized.status, 413);
  const malformed = await fetch(`${app.base}/api/pick`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{broken' });
  assert.equal(malformed.status, 400);
  const nonJson = await fetch(`${app.base}/api/pick`, { method: 'POST', body: '{}' });
  assert.equal(nonJson.status, 415);
  assert.deepEqual((await app.request('/api/dishes')).body, initial);
});

test('simultaneous additions are serialized without lost updates', async t => {
  const app = await fixture(t);
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => app.request('/api/dishes', { method: 'POST', admin: true, body: { names: [`并发测试${i}`], category: '测试' } })));
  assert.ok(results.every(result => result.status === 200));
  const state = (await app.request('/api/dishes')).body;
  assert.equal(state.dishes.length, 20);
  assert.equal(state.revision, 13);
  await app.restart();
  assert.deepEqual((await app.request('/api/dishes')).body, state);
});

test('static allowlist prevents source/data reads; QR accepts only detected LAN addresses', async t => {
  const app = await fixture(t);
  for (const route of ['/server.cjs', '/data/dishes.json', '/%2e%2e%2fserver.cjs', '/.env', '/package.json']) {
    assert.equal((await app.request(route)).status, 404);
  }
  const mobile = await app.request('/');
  assert.equal(mobile.status, 200);
  assert.match(mobile.response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal((await app.request('/admin')).status, 200);
  assert.equal((await app.request('/api/qr?url=https%3A%2F%2Fevil.example')).status, 400);
  const network = await app.request('/api/network');
  assert.equal(network.status, 200);
  assert.ok(Array.isArray(network.body.urls));
  if (network.body.urls.length) {
    const url = network.body.urls[0].url;
    assert.ok(url.endsWith(`:${network.body.port}/`));
    const qr = await app.request(`/api/qr?url=${encodeURIComponent(url)}`);
    assert.equal(qr.status, 200);
    assert.match(qr.response.headers.get('content-type'), /image\/svg\+xml/);
    assert.match(qr.body, /<svg/);
  }
});

test('malformed saved data fails safely without overwriting the original file', async t => {
  const app = await fixture(t);
  const alternate = path.join(app.dir, 'broken-data');
  fs.mkdirSync(alternate);
  const file = path.join(alternate, 'dishes.json');
  fs.writeFileSync(file, '{not valid JSON');
  assert.throws(() => createApp({ dataDir: alternate }), /原文件已保留/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{not valid JSON');
});
