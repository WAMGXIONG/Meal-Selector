'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const QRCode = require('qrcode');

const MAX_DISHES = 500;
const MAX_BODY_BYTES = 64 * 1024;
const STATIC_FILES = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/admin', ['admin.html', 'text/html; charset=utf-8']],
  ['/admin/', ['admin.html', 'text/html; charset=utf-8']],
  ['/admin.html', ['admin.html', 'text/html; charset=utf-8']],
  ['/app.css', ['app.css', 'text/css; charset=utf-8']],
  ['/mobile.js', ['mobile.js', 'text/javascript; charset=utf-8']],
  ['/admin.js', ['admin.js', 'text/javascript; charset=utf-8']],
  ['/shared.js', ['shared.js', 'text/javascript; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
]);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function cleanText(value, maxLength, label, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string') throw new HttpError(400, `${label}必须是文字。`);
  const text = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (!text || [...text].length > maxLength || /[\u0000-\u001f\u007f]/u.test(text)) {
    throw new HttpError(400, `${label}请填写 1–${maxLength} 个字。`);
  }
  return text;
}

function nameKey(name) { return name.toLowerCase(); }

function seedDishes() {
  return [
    ['番茄炒蛋', '家常菜'], ['宫保鸡丁', '家常菜'], ['红烧肉', '家常菜'],
    ['麻婆豆腐', '家常菜'], ['牛肉面', '粉面主食'], ['扬州炒饭', '粉面主食'],
    ['番茄火锅', '火锅烧烤'], ['香菇滑鸡', '家常菜'],
  ].map(([name, category]) => ({ id: crypto.randomUUID(), name, category, enabled: true }));
}

function writeAtomic(filePath, state) {
  const temporaryPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temporaryPath, 'wx', 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporaryPath, filePath);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
}

function loadStore(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = path.join(dataDir, 'dishes.json');
  if (!fs.existsSync(filePath)) writeAtomic(filePath, { revision: 1, dishes: seedDishes() });
  let state;
  try {
    state = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
    if (!Number.isSafeInteger(state.revision) || state.revision < 0 || !Array.isArray(state.dishes) || state.dishes.length > MAX_DISHES) throw new Error('Invalid schema');
    const ids = new Set();
    const names = new Set();
    for (const dish of state.dishes) {
      if (typeof dish.id !== 'string' || !/^[a-z0-9-]{1,80}$/i.test(dish.id) || ids.has(dish.id) || typeof dish.enabled !== 'boolean') throw new Error('Invalid dish');
      if (cleanText(dish.name, 40, '菜名') !== dish.name || cleanText(dish.category, 20, '分类') !== dish.category || names.has(nameKey(dish.name))) throw new Error('Invalid text');
      ids.add(dish.id);
      names.add(nameKey(dish.name));
    }
  } catch (error) {
    throw new Error(`无法读取菜品数据：${filePath}。原文件已保留，请先备份并检查 JSON 格式。`, { cause: error });
  }
  return {
    get state() { return state; },
    save(dishes) {
      const next = { revision: state.revision + 1, dishes };
      writeAtomic(filePath, next);
      state = next;
      return state;
    },
  };
}

function readJson(req) {
  if (!/^application\/json(?:\s*;|\s*$)/i.test(req.headers['content-type'] || '')) {
    throw new HttpError(415, '请使用 JSON 格式提交。');
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    let oversized = false;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        if (!oversized) { oversized = true; chunks.length = 0; reject(new HttpError(413, '提交内容过大，请分批添加。')); }
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (oversized) return;
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Not an object');
        resolve(body);
      } catch { reject(new HttpError(400, '提交内容不是有效的 JSON 对象。')); }
    });
    req.on('aborted', () => reject(new HttpError(400, '请求已中断。')));
    req.on('error', reject);
  });
}

function isLocalAdmin(req) {
  const remote = req.socket.remoteAddress;
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)) return false;
  try {
    const host = new URL(`http://${req.headers.host}`);
    return ['localhost', '127.0.0.1', '[::1]'].includes(host.hostname) && host.pathname === '/' && !host.username && !host.password;
  } catch { return false; }
}

function requireAdmin(req, sessionToken, write = false) {
  if (!isLocalAdmin(req)) throw new HttpError(403, '请在运行服务的电脑上，用 localhost 地址打开管理页。');
  if (!write) return;
  const cookie = (req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith('meal_admin='));
  if (cookie !== `meal_admin=${sessionToken}` || req.headers['x-requested-with'] !== 'meal-picker' || req.headers.origin !== `http://${req.headers.host}`) {
    throw new HttpError(403, '管理会话已失效，请刷新管理页后重试。');
  }
}

function networkInfo(server) {
  const port = server.address()?.port;
  const addresses = [];
  const seen = new Set();
  for (const [name, records] of Object.entries(os.networkInterfaces())) {
    for (const entry of records || []) {
      if ((entry.family !== 'IPv4' && entry.family !== 4) || entry.internal || seen.has(entry.address) || entry.address.startsWith('169.254.')) continue;
      seen.add(entry.address);
      addresses.push({ name: `${name} · ${entry.address}`, url: `http://${entry.address}:${port}/`, virtual: /virtual|vmware|vethernet|docker|wsl|loopback|vpn|tun|tap/i.test(name) });
    }
  }
  addresses.sort((a, b) => Number(a.virtual) - Number(b.virtual));
  return { port, urls: addresses.map(({ name, url }) => ({ name, url })), localUrl: `http://localhost:${port}/admin` };
}

function createApp({ dataDir = path.join(__dirname, 'data'), publicDir = path.join(__dirname, 'public') } = {}) {
  const store = loadStore(dataDir);
  const sessionToken = crypto.randomBytes(32).toString('hex');
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    function json(status, value) {
      if (res.destroyed || res.writableEnded) return;
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    }
    try {
      const url = new URL(req.url, 'http://localhost');
      const route = url.pathname;
      if (route === '/api/admin/session' && req.method === 'GET') {
        requireAdmin(req, sessionToken);
        res.setHeader('Set-Cookie', `meal_admin=${sessionToken}; HttpOnly; SameSite=Strict; Path=/`);
        return json(200, { ok: true });
      }
      if (route === '/api/dishes' && req.method === 'GET') return json(200, store.state);
      if (route === '/api/pick' && req.method === 'POST') {
        const body = await readJson(req);
        const category = body.category === undefined || body.category === '' ? null : cleanText(body.category, 20, '分类');
        const pool = store.state.dishes.filter(dish => dish.enabled && (!category || dish.category === category));
        if (!pool.length) throw new HttpError(409, '暂时没有可选菜品，请先在电脑端添加或启用菜品。');
        return json(200, { dish: pool[crypto.randomInt(pool.length)], total: pool.length });
      }
      if (route === '/api/network' && req.method === 'GET') {
        requireAdmin(req, sessionToken);
        return json(200, networkInfo(server));
      }
      if (route === '/api/qr' && req.method === 'GET') {
        requireAdmin(req, sessionToken);
        const target = url.searchParams.get('url');
        if (!networkInfo(server).urls.some(entry => entry.url === target)) throw new HttpError(400, '请选择列表中的局域网地址生成二维码。');
        const svg = await QRCode.toString(target, { type: 'svg', errorCorrectionLevel: 'M', margin: 4, width: 256, color: { dark: '#17242b', light: '#ffffff' } });
        res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8' });
        return res.end(svg);
      }
      if (route === '/api/dishes' && req.method === 'POST') {
        requireAdmin(req, sessionToken, true);
        const body = await readJson(req);
        if (!Array.isArray(body.names) || body.names.length < 1 || body.names.length > MAX_DISHES) throw new HttpError(400, '请提交 1–500 个菜名。');
        const names = body.names.map(name => cleanText(name, 40, '菜名'));
        const category = cleanText(body.category, 20, '分类', '未分类');
        const seen = new Set(store.state.dishes.map(dish => nameKey(dish.name)));
        const additions = [];
        for (const name of names) {
          if (seen.has(nameKey(name))) continue;
          additions.push({ id: crypto.randomUUID(), name, category, enabled: true });
          seen.add(nameKey(name));
        }
        if (store.state.dishes.length + additions.length > MAX_DISHES) throw new HttpError(400, '最多可保存 500 道菜，请先删除部分菜品。');
        const state = additions.length ? store.save([...store.state.dishes, ...additions]) : store.state;
        return json(200, { ...state, added: additions.length });
      }
      const dishMatch = route.match(/^\/api\/dishes\/([a-zA-Z0-9-]{1,80})$/);
      if (dishMatch && ['PATCH', 'DELETE'].includes(req.method)) {
        requireAdmin(req, sessionToken, true);
        const body = req.method === 'PATCH' ? await readJson(req) : null;
        const index = store.state.dishes.findIndex(dish => dish.id === dishMatch[1]);
        if (index === -1) throw new HttpError(404, '这道菜已不存在，请刷新后重试。');
        const next = [...store.state.dishes];
        if (req.method === 'DELETE') next.splice(index, 1);
        else {
          if (!Object.keys(body).length || Object.keys(body).some(key => !['name', 'category', 'enabled'].includes(key))) throw new HttpError(400, '请提交菜名、分类或启用状态。');
          const updated = { ...next[index] };
          if (Object.hasOwn(body, 'name')) updated.name = cleanText(body.name, 40, '菜名');
          if (Object.hasOwn(body, 'category')) updated.category = cleanText(body.category, 20, '分类');
          if (Object.hasOwn(body, 'enabled')) {
            if (typeof body.enabled !== 'boolean') throw new HttpError(400, '启用状态必须为布尔值。');
            updated.enabled = body.enabled;
          }
          if (next.some((dish, i) => i !== index && nameKey(dish.name) === nameKey(updated.name))) throw new HttpError(409, '这个菜名已经添加过了。');
          next[index] = updated;
        }
        return json(200, store.save(next));
      }
      if (route.startsWith('/api/')) throw new HttpError(404, '接口不存在。');
      if (!['GET', 'HEAD'].includes(req.method)) throw new HttpError(405, '不支持此请求方式。');
      const entry = STATIC_FILES.get(route);
      if (!entry) throw new HttpError(404, '页面不存在。');
      if (entry[0] === 'admin.html') requireAdmin(req, sessionToken);
      const content = fs.readFileSync(path.join(publicDir, entry[0]));
      res.writeHead(200, { 'Content-Type': entry[1], 'Content-Length': content.length });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch (error) {
      if (!error.status) console.error('[meal-picker]', error);
      json(error.status || 500, { error: error.status ? error.message : '服务暂时无法处理请求，请稍后重试并检查电脑上的运行窗口。' });
    }
  });
  server.requestTimeout = 20_000;
  server.headersTimeout = 10_000;
  return server;
}

function start() {
  const port = Number(process.env.PORT || 3210);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须为 1–65535 的整数。');
  const server = createApp();
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE'
      ? `端口 ${port} 已被占用。若本项目已经启动，请直接打开 http://localhost:${port}/admin；否则关闭占用程序或设置 PORT 后重试。`
      : `启动失败：${error.message}`);
    process.exitCode = 1;
  });
  server.listen(port, '0.0.0.0', () => {
    const info = networkInfo(server);
    console.log('\n今天吃什么 · 服务已启动');
    console.log(`电脑管理：${info.localUrl}`);
    for (const entry of info.urls) console.log(`手机入口：${entry.url}（${entry.name}）`);
    if (!info.urls.length) console.log('暂未找到局域网 IPv4 地址，请连接 Wi-Fi 后刷新管理页。');
    console.log('手机和电脑需在同一局域网。首次出现防火墙提示时，请允许专用网络。');
    console.log('保持此窗口开启；按 Ctrl+C 停止服务。\n');
    if (process.argv.includes('--open')) {
      const child = process.platform === 'win32'
        ? spawn('cmd.exe', ['/d', '/s', '/c', `start "" "${info.localUrl}"`], { detached: true, stdio: 'ignore', windowsHide: true })
        : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [info.localUrl], { detached: true, stdio: 'ignore' });
      child.on('error', () => console.log(`请手动打开：${info.localUrl}`));
      child.unref();
    }
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return server;
}

if (require.main === module) {
  try { start(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { createApp, start };
