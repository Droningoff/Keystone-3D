import { createServer } from 'node:http';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rmdir, stat, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { normalizeLogin, openAccounts } from './accounts.mjs';
import { hasPermission } from '../js/access.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const env = process.env;
const port = Number(env.KS3D_PORT || 8082);
const origin = env.KS3D_ORIGIN || `http://127.0.0.1:${port}`;
const localOrigin = new URL(origin);
const canOpenOnWindows = process.platform === 'win32'
  && ['127.0.0.1', 'localhost', '[::1]'].includes(localOrigin.hostname);
const execFileAsync = promisify(execFile);
const preview = env.KS3D_TECH_PREVIEW ? JSON.parse(await readFile(env.KS3D_TECH_PREVIEW, 'utf8')) : null;
const upstream = env.KS3D_UPP_URL?.replace(/\/+$/, '');
const checklistUsers = JSON.parse(env.KS3D_UPP_CHECKLIST_USERS || '{}');
const folderRoots = new Map([
  ['scan', env.KS3D_UPP_SCAN_ROOT],
  ['incoming', env.KS3D_UPP_INCOMING_ROOT],
]);
const stateDir = resolve(env.KS3D_TECH_STATE || join(root, '..', 'Keystone-3D-order-state'));
const sessions = new Map(), writes = new Map(), loginAttempts = new Map();
const cookie = 'ks3d_session';
const sessionMs = 8 * 60 * 60 * 1000;
const allowedStatuses = new Set(['new', 'working', 'deferred', 'done']);
const jsonLimit = 12 * 1024 * 1024, fileLimit = 100 * 1024 * 1024;
const staticTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.bin': 'application/octet-stream', '.pdf': 'application/pdf', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

if (upstream && !env.KS3D_UPP_AUTH) throw new Error('Задайте KS3D_UPP_AUTH для подключения к УПП.');
await mkdir(stateDir, { recursive: true });
const legacyTech = env.KS3D_TECH_USERS ? JSON.parse(env.KS3D_TECH_USERS) : {};
const usersPath = resolve(env.KS3D_USERS_FILE || join(stateDir, 'accounts.db.json'));
const seedPath = env.KS3D_USERS_SEED || (!upstream || preview ? join(root, 'data', 'users.json') : null);
const accounts = await openAccounts(usersPath, seedPath, legacyTech);
const privateFiles = await Promise.all([usersPath, seedPath].filter(Boolean)
  .map((path) => realpath(path).catch(() => resolve(path))));

const hash = (value) => createHash('sha256').update(value).digest();
const attachment = (name) => "attachment; filename*=UTF-8''" + encodeURIComponent(name).replaceAll("'", '%27');
const inside = (parent, child) => {
  const rel = relative(parent, child);
  return rel && !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
};
const defaultState = () => ({ status: 'new', revision: 0, sceneRevision: 0, project: null, bazis: null, updatedAt: null });
const keyPattern = /^[\p{L}\p{N}_-]{1,80}$/u;
const filePattern = /^[a-f0-9]{64}$/;
const uuidPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const openExtensions = new Set([
  '.pdf', '.jpg', '.jpeg', '.jfif', '.png', '.gif', '.bmp', '.webp', '.tif', '.tiff',
  '.txt', '.csv', '.log', '.md', '.xml', '.json', '.rtf', '.doc', '.docx', '.odt',
  '.xls', '.xlsx', '.xlsb', '.ods', '.mxl', '.b3d', '.f3d', '.ekkd', '.dwg', '.dxf', '.obj',
]);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function json(res, body, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

async function bytes(req, limit) {
  if (Number(req.headers['content-length']) > limit) fail(413, 'Превышен допустимый размер');
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) fail(413, 'Превышен допустимый размер');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function bodyJson(req, limit = jsonLimit) {
  const data = await bytes(req, limit);
  try { return JSON.parse(data); } catch { fail(400, 'Ожидался JSON'); }
}

function sessionCookie(token, age) {
  const secure = origin.startsWith('https:') ? '; Secure' : '';
  return `${cookie}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure}`;
}

function sessionToken(req) {
  return req.headers.cookie?.match(/(?:^|;\s*)ks3d_session=([a-f0-9]{64})(?:;|$)/)?.[1];
}

function requireSession(req) {
  const key = sessionToken(req);
  const session = sessions.get(key);
  const account = session && accounts.find(session.login);
  if (!account || !account.passHash || account.invitation || session.until <= Date.now()
    || account.active === false || account.passHash !== session.passHash) {
    sessions.delete(key);
    fail(401, 'Войдите в Keystone-3D');
  }
  return { ...accounts.publicUser(account), preview: !!preview };
}

function requirePermissions(user, ...keys) {
  if (keys.some((key) => !hasPermission(user, key))) fail(403, 'У вашей роли нет доступа к этому действию');
}

async function signIn(req, res, activate = false) {
  const now = Date.now();
  for (const [key, s] of sessions) if (s.until <= now) sessions.delete(key);
  for (const [ip, a] of loginAttempts) if (a.until <= now) loginAttempts.delete(ip);
  const ip = req.socket.remoteAddress;
  const { login, password, code } = await bodyJson(req, 4096) || {};
  const attempts = loginAttempts.get(ip) || { count: 0, until: now + 60_000 };
  if (attempts.count >= 12) fail(429, 'Слишком много попыток. Повторите через минуту.');
  attempts.count++;
  loginAttempts.set(ip, attempts);
  const account = activate ? await accounts.activate(login, code, password) : await accounts.authenticate(login, password);
  if (!account) fail(401, 'Неверный логин, пароль или временный код');
  if (loginAttempts.get(ip) === attempts) attempts.count--;
  if (account.setupPassword) return json(res, { setupPassword: true });
  sessions.delete(sessionToken(req));
  const token = randomBytes(32).toString('hex');
  const user = { ...accounts.publicUser(account), preview: !!preview };
  sessions.set(token, { login: normalizeLogin(account.login), passHash: account.passHash, until: now + sessionMs });
  res.setHeader('Set-Cookie', sessionCookie(token, sessionMs / 1000));
  json(res, user);
}

async function upp(path) {
  if (!upstream) fail(503, 'Источник заказов УПП пока не подключён');
  let response;
  try {
    response = await fetch(upstream + '/' + path, {
      headers: { Authorization: env.KS3D_UPP_AUTH }, signal: AbortSignal.timeout(45_000), redirect: 'error',
    });
  } catch { fail(502, 'УПП не ответила'); }
  if (response.status === 404) fail(404, 'Заказ или файл недоступен');
  if (!response.ok) fail(502, 'УПП не смогла выполнить запрос');
  return response;
}

function checklistPayload(data) {
  if (!data || !/^(?:new|[a-f0-9]{64})$/.test(data.revision)
    || !uuidPattern.test(data.typeId) || data.fresh === true
    || (data.documentId != null && !uuidPattern.test(data.documentId))
    || !uuidPattern.test(data.requestId) || !Array.isArray(data.changes) || data.changes.length > 500) {
    fail(400, 'Некорректные данные чек-листа');
  }
  const { revision, typeId, documentId, requestId, changes } = data;
  for (const cell of changes) {
    if (!cell || typeof cell.id !== 'string' || !/^[\p{L}\p{N}_]{1,160}$/u.test(cell.id)
      || !(typeof cell.value === 'boolean' || (Number.isFinite(cell.value) && Math.abs(cell.value) <= 1_000_000)
        || (typeof cell.value === 'string' && cell.value.length <= 4_000))) fail(422, 'Некорректное значение ячейки');
  }
  return { revision, typeId, documentId: documentId ?? null, requestId, changes };
}

async function checklistDraft(req, res, id, user) {
  const key = 'checklist-' + hash(id + '\n' + user.login).toString('hex');
  const path = join(stateDir, key + '.json');
  const read = async () => {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { revision: 0, draft: null };
    }
  };
  if (req.method === 'GET') return json(res, await read());
  if (req.method !== 'PUT') fail(405, 'Метод не поддерживается');
  const data = await bodyJson(req, 256 * 1024);
  const draft = data?.draft == null ? null : {
    ...checklistPayload(data.draft), pending: data.draft.pending === true,
  };
  const next = (writes.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
    const current = await read();
    if (data?.revision !== current.revision) fail(409, 'Черновик уже изменился в другом окне');
    const result = { revision: current.revision + 1, draft };
    const tmp = join(stateDir, key + '.' + randomBytes(8).toString('hex') + '.tmp');
    await writeFile(tmp, JSON.stringify(result), { flag: 'wx' });
    await rename(tmp, path);
    return result;
  });
  writes.set(key, next);
  try { return json(res, await next); }
  finally { if (writes.get(key) === next) writes.delete(key); }
}

async function orderChecklist(req, res, url, id, action, user) {
  requirePermissions(user, 'orderChecklist');
  if (preview || !upstream) fail(503, 'Для чек-листа требуется подключение к УПП');
  if (!uuidPattern.test(id)) fail(404, 'Заказ не найден');
  if (action === 'draft') return checklistDraft(req, res, id, user);
  let path = 'orders/' + encodeURIComponent(id) + '/checklist';
  let payload;
  if (!action && req.method === 'GET') {
    const args = new URLSearchParams();
    const typeId = url.searchParams.get('typeId');
    if (typeId && !uuidPattern.test(typeId)) fail(400, 'Неизвестный вид чек-листа');
    if (typeId) args.set('typeId', typeId);
    if (args.size) path += '?' + args;
  } else if ((!action && req.method === 'PUT') || (action === 'calculate' && req.method === 'POST')) {
    if (req.method === 'PUT') requirePermissions(user, 'orderChecklistSend');
    payload = checklistPayload(await bodyJson(req, 256 * 1024));
    if (action) path += '/calculate';
    else payload.responsibleCode = Object.hasOwn(checklistUsers, user.login) ? checklistUsers[user.login] : user.login;
  } else fail(405, 'Метод не поддерживается');

  let response;
  try {
    response = await fetch(upstream + '/' + path, {
      method: req.method,
      headers: { Authorization: env.KS3D_UPP_AUTH, ...(payload && { 'Content-Type': 'application/json' }) },
      body: payload && JSON.stringify(payload),
      signal: AbortSignal.timeout(45_000),
      redirect: 'error',
    });
  } catch { fail(502, 'УПП не ответила. Изменения сохранены в черновике, если он был записан.'); }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if ([400, 404, 409, 422].includes(response.status) && typeof data?.error === 'string') {
      fail(response.status, data.error);
    }
    if ([404, 405].includes(response.status)) fail(503, 'Сервис чек-листов ещё недоступен в УПП');
    fail(502, typeof data?.error === 'string' ? data.error : 'УПП не смогла выполнить запрос');
  }
  if (!data || typeof data !== 'object') fail(502, 'УПП вернула некорректные данные чек-листа');
  return json(res, data);
}

function previewOrder(id) {
  const order = preview.orders.find((o) => o.id === id);
  if (!order) fail(404, 'Заказ отсутствует в очереди');
  return order;
}

async function previewFiles(order) {
  const result = [];
  async function visit(rootPath, dir, group) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      if (item.isSymbolicLink()) continue;
      const path = join(dir, item.name);
      if (item.isDirectory()) await visit(rootPath, path, group);
      else if (item.isFile()) {
        const pathWithin = relative(rootPath, path);
        result.push({
          group, id: hash(group + '/' + pathWithin).toString('hex'), name: item.name, relativePath: pathWithin,
          size: (await stat(path)).size, path, rootPath,
        });
      }
    }
  }
  for (const group of ['scan', 'incoming']) {
    const dir = order[group];
    if (dir) {
      const location = await realpath(dir);
      await visit(location, location, group);
    }
  }
  return result;
}

function publicOrder(order) {
  const { id, number, kdNumber, date, onecStatus } = order;
  return { id, number, kdNumber, date, onecStatus };
}

async function getDetails(id) {
  if (!preview) return (await upp(`orders/${encodeURIComponent(id)}/files`)).json();
  const order = previewOrder(id);
  const files = (await previewFiles(order)).map(({ path, rootPath, ...file }) => file);
  return { order: publicOrder(order), files };
}

function validPathPart(name) {
  return !!name && name !== '.' && name !== '..' && name.length <= 255
    && !/[<>:"/\\|?*\p{Cc}]/u.test(name) && !/[. ]$/.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i.test(name);
}

async function orderFolder(order, group) {
  const configured = folderRoots.get(group);
  if (!configured) return null;
  const sanitize = (number) => number.trim().replaceAll('\\', '^').replaceAll('/', '_');
  const number = sanitize(order.number);
  const name = group === 'scan' ? number : `${number} (${sanitize(order.kdNumber)})`;
  if (!validPathPart(name)) return null;
  const rootPath = await realpath(configured);
  const location = await realpath(join(rootPath, name));
  const actual = relative(rootPath, location);
  const sameFolder = process.platform === 'win32' ? actual.toLowerCase() === name.toLowerCase() : actual === name;
  return sameFolder && (await stat(location)).isDirectory() ? location : null;
}

async function uploadFolders(order) {
  const folders = [];
  async function visit(group, folder, path) {
    const entries = await readdir(folder, { withFileTypes: true });
    folders.push({ group, path });
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.isSymbolicLink() && validPathPart(entry.name)) {
        await visit(group, join(folder, entry.name), path ? path + '/' + entry.name : entry.name)
          .catch(() => {}); // A denied subfolder does not hide the rest of the tree.
      }
    }
  }
  for (const group of folderRoots.keys()) {
    const path = await orderFolder(order, group).catch(() => null);
    if (path) await visit(group, path, '').catch(() => {});
  }
  return folders;
}

async function addOrderFile(req, res, order, params) {
  const group = params.get('group');
  const folder = params.get('path') ?? '';
  const name = params.get('name');
  const segments = folder ? folder.split('/') : [];
  if (!folderRoots.has(group) || !validPathPart(name) || !segments.every(validPathPart)) {
    fail(400, 'Недопустимое имя файла или папки');
  }
  const rootPath = await orderFolder(order, group).catch(() => null);
  if (!rootPath) fail(503, 'Папка заказа недоступна для загрузки');
  const destination = segments.length ? await realpath(join(rootPath, ...segments)).catch(() => null) : rootPath;
  if (!destination || (segments.length && !inside(rootPath, destination))
    || !(await stat(destination).catch(() => null))?.isDirectory()) fail(404, 'Папка заказа недоступна');
  const data = await bytes(req, fileLimit);
  const staging = await mkdtemp(join(tmpdir(), 'ks3d-upload-'));
  const stagedFile = join(staging, 'upload');
  try {
    await writeFile(stagedFile, data, { flag: 'wx' });
    await copyFile(stagedFile, join(destination, name), constants.COPYFILE_EXCL);
  } catch (error) {
    if (error.code === 'EEXIST') fail(409, 'Файл с таким именем уже есть');
    fail(503, 'Не удалось записать файл в папку заказа');
  } finally {
    await unlink(stagedFile).catch(() => {});
    await rmdir(staging).catch(() => {});
  }
  return json(res, { name, group, path: folder }, 201);
}

async function readState(id) {
  try { return JSON.parse(await readFile(join(stateDir, id + '.json'), 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return defaultState();
    throw error;
  }
}

function summary(state) {
  const { revision, sceneRevision, status, bazis, updatedAt, updatedBy } = state;
  return { revision, sceneRevision, status, bazis, updatedAt, updatedBy };
}

async function change(id, revision, user, patch) {
  const previous = writes.get(id) || Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const state = await readState(id);
    if (state.revision !== revision) fail(409, 'Заказ уже изменился. Откройте свежую версию.');
    const updated = await patch(state);
    if (updated === state) return summary(state);
    Object.assign(updated, { revision: state.revision + 1, updatedAt: new Date().toISOString(), updatedBy: user.login });
    const tmp = join(stateDir, `${id}.${randomBytes(8).toString('hex')}.tmp`);
    await writeFile(tmp, JSON.stringify(updated), { flag: 'wx' });
    await rename(tmp, join(stateDir, id + '.json'));
    return summary(updated);
  });
  writes.set(id, next);
  try { return await next; }
  finally { if (writes.get(id) === next) writes.delete(id); }
}

async function sendFile(res, path, name) {
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream', 'Content-Length': (await stat(path)).size,
    'Content-Disposition': attachment(name), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  });
  await pipeline(createReadStream(path), res);
}

function checkProject(project) {
  if (!project?.room || !Array.isArray(project.room.planFloor) || project.room.planFloor.length < 3
    || !Array.isArray(project.modules) || project.modules.length > 2000) fail(400, 'Некорректная сцена');
  if (project.modules.some((m) => !['outline_base', 'outline_wall', 'outline_tall'].includes(m?.type)
    || ![m.x, m.z, m.rot, m.p?.elev].every(Number.isFinite)
    || ![m.p?.width, m.p?.depth, m.p?.height].every((v) => Number.isFinite(v) && v > 0))) {
    fail(400, 'На сцене допустимы только габаритные модули с корректными размерами');
  }
}

async function findPreviewFile(id, file) {
  const item = (await previewFiles(previewOrder(id))).find((entry) => entry.id === file);
  if (!item) fail(404, 'Файл отсутствует');
  const path = await realpath(item.path);
  if (!inside(item.rootPath, path)) fail(404, 'Файл недоступен');
  return { ...item, path };
}

function isOpenableFile(file) {
  return typeof file.name === 'string' && validPathPart(file.name)
    && openExtensions.has(extname(file.name).toLowerCase()) && !(file.size > fileLimit);
}

async function openOrderFile(id, file) {
  const folder = await mkdtemp(join(tmpdir(), 'ks3d-open-'));
  const path = join(folder, file.name);
  const cleanup = async () => {
    await unlink(path).catch(() => {});
    await rmdir(folder).catch(() => {});
  };
  try {
    const source = preview
      ? createReadStream((await findPreviewFile(id, file.id)).path)
      : (await upp(`orders/${encodeURIComponent(id)}/files/${file.id}`)).body;
    await pipeline(source, async function* (chunks) {
      let size = 0;
      for await (const chunk of chunks) {
        size += chunk.length;
        if (size > fileLimit) fail(413, 'Превышен допустимый размер');
        yield chunk;
      }
    }, createWriteStream(path, { flags: 'wx' }));
    await writeFile(path + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n');
    const powerShell = join(env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const launcherEnv = Object.fromEntries(Object.entries(env).filter(([key]) => !key.toUpperCase().startsWith('KS3D_')));
    try {
      await execFileAsync(powerShell, ['-NoProfile', '-NonInteractive', '-Command',
        'Start-Process -FilePath $env:KS3D_OPEN_FILE -ErrorAction Stop'], {
        env: { ...launcherEnv, KS3D_OPEN_FILE: path }, windowsHide: true, timeout: 15_000,
      });
    } catch {
      fail(422, 'Windows не смогла открыть файл. Проверьте программу по умолчанию для этого формата.');
    }
  } catch (error) {
    await cleanup();
    throw error;
  }
  setTimeout(cleanup, 24 * 60 * 60 * 1000).unref();
}

async function routeApi(req, res, url) {
  if (req.method !== 'GET' && req.headers.origin !== origin) fail(403, 'Источник запроса не разрешён');
  if (url.pathname === '/api/session/activate' && req.method === 'POST') return signIn(req, res, true);
  if (url.pathname === '/api/session') {
    if (req.method === 'POST') return signIn(req, res);
    if (req.method === 'GET') return json(res, requireSession(req));
    if (req.method === 'DELETE') {
      sessions.delete(sessionToken(req));
      res.setHeader('Set-Cookie', sessionCookie('', 0));
      return json(res, {});
    }
    fail(405, 'Метод не поддерживается');
  }
  if (url.pathname === '/api/admin/roles' || url.pathname.startsWith('/api/admin/roles/')) {
    if (requireSession(req).role !== 'admin') fail(403, 'Доступно администратору');
    const tail = url.pathname.slice('/api/admin/roles'.length);
    if (!tail && req.method === 'GET') return json(res, accounts.roles());
    if (!tail && req.method === 'POST') return json(res, await accounts.saveRole(null, await bodyJson(req, 4096) || {}), 201);
    const match = /^\/([a-z0-9-]+)$/.exec(tail);
    if (match && req.method === 'PUT') return json(res, await accounts.saveRole(match[1], await bodyJson(req, 4096) || {}));
    if (match && req.method === 'DELETE') return json(res, await accounts.removeRole(match[1]));
    fail(405, 'Метод не поддерживается');
  }
  if (url.pathname === '/api/admin/users' || url.pathname.startsWith('/api/admin/users/')) {
    if (requireSession(req).role !== 'admin') fail(403, 'Доступно администратору');
    const key = url.pathname.slice('/api/admin/users'.length);
    if (!key && req.method === 'GET') {
      return json(res, url.searchParams.get('backup') === '1' ? accounts.backup() : accounts.list());
    }
    if (!key && req.method === 'POST') {
      const patch = await bodyJson(req, 4096) || {};
      return json(res, await accounts.save(patch.login, patch, true), 201);
    }
    const reissue = /^\/([^/]+)\/code$/.exec(key);
    if (reissue && req.method === 'POST') return json(res, await accounts.reissue(decodeURIComponent(reissue[1])));
    if (key && req.method === 'PUT') {
      return json(res, await accounts.save(decodeURIComponent(key.slice(1)), await bodyJson(req, 4096) || {}, false));
    }
    if (key && req.method === 'DELETE') return json(res, await accounts.remove(decodeURIComponent(key.slice(1))));
    fail(405, 'Метод не поддерживается');
  }
  if (!url.pathname.startsWith('/api/tech/')) fail(404, 'Запрос не найден');
  const parts = url.pathname.slice('/api/tech/'.length).split('/').map(decodeURIComponent);
  const user = requireSession(req);
  requirePermissions(user, 'orders');
  const canFiles = hasPermission(user, 'orderFiles');
  const visibleWork = (state) => ({
    ...summary(state), bazis: hasPermission(user, 'orderModel') ? state.bazis : null,
  });
  if (parts.length === 1 && parts[0] === 'orders' && req.method === 'GET') {
    const offset = Number(url.searchParams.get('offset') || 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) fail(400, 'Некорректный номер страницы');
    const limit = 100;
    const list = preview
      ? { items: preview.orders.slice(offset, offset + limit).map(publicOrder), hasMore: preview.orders.length > offset + limit }
      : await (await upp(`orders?offset=${offset}&limit=${limit}`)).json();
    const items = await Promise.all(list.items.map(async (order) => {
      if (!keyPattern.test(order.id)) fail(502, 'УПП вернула некорректный идентификатор заказа');
      return { ...publicOrder(order), work: visibleWork(await readState(order.id)) };
    }));
    return json(res, { items, nextOffset: list.hasMore ? offset + limit : null });
  }
  const [resource, id, operation, file] = parts;
  if (resource !== 'orders' || !id || !keyPattern.test(id)) fail(404, 'Заказ не найден');
  if (operation === 'checklist' && parts.length <= 4) return orderChecklist(req, res, url, id, file, user);

  if (req.method === 'GET' && operation === 'files' && parts.length === 4 && filePattern.test(file)) {
    requirePermissions(user, 'orderFiles');
    if (preview) {
      const item = await findPreviewFile(id, file);
      return sendFile(res, item.path, item.name);
    }
    const response = await upp(`orders/${encodeURIComponent(id)}/files/${file}`);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream', 'Content-Disposition': response.headers.get('Content-Disposition') || attachment('file'),
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    });
    return pipeline(response.body, res);
  }

  if (operation === 'files') {
    if (req.method === 'PUT') requirePermissions(user, 'orderFiles', 'orderUpload');
    if (req.method === 'POST') requirePermissions(user, 'orderFiles', 'orderOpenFile');
  }
  if (operation === 'scene' && req.method === 'PUT') requirePermissions(user, 'orderScene', 'orderSave');
  if (operation === 'status' && req.method === 'PUT') requirePermissions(user, 'orderStatus');
  if (operation === 'bazis' && req.method === 'GET') requirePermissions(user, 'orderModel');
  if (operation === 'bazis' && req.method === 'PUT') requirePermissions(user, 'orderScene', 'orderAttach');
  const details = await getDetails(id);
  if (req.method === 'GET' && parts.length === 2) {
    const showFolders = canFiles && url.searchParams.get('folders') === '1';
    const folders = showFolders && hasPermission(user, 'orderUpload') ? await uploadFolders(details.order) : undefined;
    const canOpen = showFolders && hasPermission(user, 'orderOpenFile') && canOpenOnWindows && req.headers.host === localOrigin.host;
    const files = canFiles ? details.files.map((entry) => ({ ...entry, canOpen: canOpen && isOpenableFile(entry) })) : [];
    const state = await readState(id);
    const work = { ...visibleWork(state), project: hasPermission(user, 'orderScene') ? state.project : null };
    return json(res, { order: details.order, fileErrors: canFiles ? details.fileErrors : undefined, files, uploadFolders: folders, work });
  }
  if (operation === 'files' && parts.length === 5 && parts[4] === 'open' && req.method === 'POST') {
    if (!canOpenOnWindows || req.headers.host !== localOrigin.host) fail(403, 'Открытие доступно при локальном запуске Keystone в Windows');
    if (!filePattern.test(file)) fail(404, 'Файл отсутствует');
    const item = details.files.find((entry) => entry.id === file);
    if (!item) fail(404, 'Файл отсутствует');
    if (!isOpenableFile(item)) fail(422, 'Этот файл доступен для скачивания.');
    await openOrderFile(id, item);
    return json(res, { opened: true });
  }
  if (operation === 'files' && parts.length === 3 && req.method === 'PUT') {
    return addOrderFile(req, res, details.order, url.searchParams);
  }
  if (operation === 'scene' && parts.length === 3 && req.method === 'PUT') {
    const { project, revision } = await bodyJson(req) || {};
    checkProject(project);
    const result = await change(id, revision, user, (state) => {
      if (JSON.stringify(project) === JSON.stringify(state.project)) return state;
      return { ...state, sceneRevision: state.sceneRevision + 1, project, status: state.status === 'deferred' ? 'deferred' : 'working' };
    });
    return json(res, visibleWork(result));
  }
  if (operation === 'status' && parts.length === 3 && req.method === 'PUT') {
    const { status, revision } = await bodyJson(req, 4096) || {};
    if (!allowedStatuses.has(status)) fail(400, 'Неизвестный статус Keystone-3D');
    const result = await change(id, revision, user, (state) => {
      if (status === 'done' && (!state.project || state.bazis?.sceneRevision !== state.sceneRevision)) {
        fail(409, 'Сохраните сцену и прикрепите модель .b3d для этой версии');
      }
      return status === state.status ? state : { ...state, status };
    });
    return json(res, visibleWork(result));
  }
  if (operation === 'bazis' && parts.length === 3) {
    if (req.method === 'GET') {
      const state = await readState(id);
      if (!state.bazis) fail(404, 'Модель Базиса отсутствует');
      return sendFile(res, join(stateDir, `${id}-${state.bazis.key}.b3d`), state.bazis.name);
    }
    if (req.method === 'PUT') {
      const name = basename(decodeURIComponent(req.headers['x-file-name'] || ''));
      if (!/\.b3d$/i.test(name) || name.length > 250) fail(400, 'Выберите модель .b3d');
      const revision = Number(req.headers['x-order-revision']);
      const data = await bytes(req, fileLimit);
      if (!data.length) fail(400, 'Файл Базиса пуст');
      const result = await change(id, revision, user, async (state) => {
        if (!state.project) fail(409, 'Сначала сохраните сцену');
        const key = hash(data).toString('hex');
        const path = join(stateDir, `${id}-${key}.b3d`);
        try { await writeFile(path, data, { flag: 'wx' }); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
        return { ...state, bazis: { key, name, size: data.length, sceneRevision: state.sceneRevision } };
      });
      return json(res, visibleWork(result));
    }
  }
  fail(404, 'Запрос не найден');
}

async function staticPage(req, res, url) {
  if (!['GET', 'HEAD'].includes(req.method)) fail(405, 'Метод не поддерживается');
  const name = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const target = resolve(root, '.' + name);
  const path = await realpath(target);
  const publicPath = relative(root, path).split(sep).join('/');
  const allowed = /^(?:[a-zA-Z0-9_-]+\.html$|(?:assets|data|css|js)\/)/.test(publicPath)
    && publicPath.toLowerCase() !== 'data/users.json' && !privateFiles.includes(path);
  if (!inside(root, path) || !allowed || !(await stat(path)).isFile()) fail(404, 'Страница не найдена');
  res.writeHead(200, {
    'Content-Type': staticTypes[extname(path).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(path), res);
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, origin);
    if (url.pathname.startsWith('/api/')) await routeApi(req, res, url);
    else await staticPage(req, res, url);
  } catch (error) {
    if (res.headersSent) { res.destroy(); return; }
    if (!error.status && error.code !== 'ENOENT') console.error(error);
    const status = error.status || (error.code === 'ENOENT' ? 404 : 500);
    json(res, { error: error.status ? error.message : status === 404 ? 'Файл не найден' : 'Ошибка сервера Keystone-3D' }, status);
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`Keystone-3D: ${origin}/${preview ? ' (проверочная очередь)' : ''}`);
  if (process.argv.includes('--open') && process.platform === 'win32') {
    const browser = spawn('explorer.exe', [`${origin}/`], { stdio: 'ignore' });
    browser.on('error', (error) => console.error(error.message));
    browser.unref();
  }
});
