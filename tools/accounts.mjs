import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
export const roles = new Set(['admin', 'user', 'tech']);
export const normalizeLogin = (value) => typeof value === 'string' ? value.trim().toLowerCase() : '';

function invalid(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

async function passwordHash(password) {
  const salt = randomBytes(16).toString('hex');
  const key = await derive(password, salt, 32);
  return `scrypt:${salt}:${key.toString('hex')}`;
}

const publicUser = ({ login, name, role, active }) => ({ login, name, role, active: active !== false });

export async function openAccounts(path, seedPath, previousTech) {
  const readBundle = async (file) => JSON.parse(await readFile(file, 'utf8'));
  async function persist(bundle) {
    const tmp = path + '.' + randomBytes(8).toString('hex') + '.tmp';
    await writeFile(tmp, JSON.stringify(bundle, null, 2), { flag: 'wx', mode: 0o600 });
    await rename(tmp, path);
  }
  let bundle;
  try { bundle = await readBundle(path); }
  catch (error) {
    if (error.code !== 'ENOENT' || !seedPath) throw error;
    bundle = await readBundle(seedPath);
    for (const [raw, password] of Object.entries(previousTech)) {
      const login = normalizeLogin(raw);
      if (!login || typeof password !== 'string' || !password) throw new Error('Некорректная учётная запись техменеджера');
      if (bundle.users.some((u) => normalizeLogin(u.login) === login)) throw new Error('Логин техменеджера занят: ' + login);
      bundle.users.push({ login, name: login, role: 'tech', active: true, passHash: await passwordHash(password) });
    }
    await persist(bundle);
  }
  if (!bundle.users?.some((u) => u.role === 'admin' && u.active !== false)) {
    throw new Error('В файле пользователей должен быть активный администратор');
  }
  let pending = Promise.resolve();
  function write(update) {
    const task = pending.then(async () => {
      const next = structuredClone(bundle);
      update(next.users);
      if (!next.users.some((u) => u.role === 'admin' && u.active !== false)) {
        invalid('Должен остаться хотя бы один активный администратор', 409);
      }
      await persist(next);
      bundle = next;
      return bundle.users.map(publicUser);
    });
    pending = task.catch(() => {});
    return task;
  }
  const find = (login) => bundle.users.find((u) => normalizeLogin(u.login) === login);

  return {
    find, publicUser,
    list: () => bundle.users.map(publicUser),
    backup: () => bundle,
    async authenticate(raw, password) {
      if (typeof password !== 'string' || !password) return null;
      const login = normalizeLogin(raw);
      const user = find(login);
      if (!user || user.active === false || !roles.has(user.role)) return null;
      const stored = user.passHash || '';
      let actual, expected;
      if (stored.startsWith('scrypt:')) {
        const [, salt, key] = stored.split(':');
        if (!/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{64}$/.test(key)) return null;
        actual = await derive(password, salt, 32);
        expected = Buffer.from(key, 'hex');
      } else {
        if (!/^[a-f0-9]{64}$/.test(stored)) return null;
        actual = createHash('sha256').update(`${bundle.salt || 'ks3d-v1'}:${login}:${password}`).digest();
        expected = Buffer.from(stored, 'hex');
      }
      return timingSafeEqual(actual, expected) ? user : null;
    },
    async save(raw, patch, create) {
      const login = normalizeLogin(raw);
      if (!login || login.length > 80 || /[\s/\\]/.test(login)) invalid('Укажите логин без пробелов и косых черт');
      if (!roles.has(patch.role) || typeof patch.active !== 'boolean') invalid('Укажите роль и состояние учётной записи');
      if (typeof patch.name !== 'string' || patch.name.length > 160) invalid('Некорректное имя пользователя');
      if (create && !patch.password) invalid('Задайте пароль для нового пользователя');
      if (patch.password !== undefined && (typeof patch.password !== 'string' || !patch.password || patch.password.length > 256)) {
        invalid('Некорректный пароль');
      }
      const passHash = patch.password ? await passwordHash(patch.password) : null;
      return write((users) => {
        const user = users.find((row) => normalizeLogin(row.login) === login);
        if (create && user) invalid('Этот логин уже используется', 409);
        if (!create && !user) invalid('Пользователь не найден', 404);
        const fields = { login, name: patch.name.trim() || login, role: patch.role, active: patch.active };
        if (passHash) fields.passHash = passHash;
        if (user) Object.assign(user, fields);
        else users.push(fields);
      });
    },
    remove(raw) {
      const login = normalizeLogin(raw);
      return write((users) => {
        const index = users.findIndex((u) => normalizeLogin(u.login) === login);
        if (index < 0) invalid('Пользователь не найден', 404);
        users.splice(index, 1);
      });
    },
  };
}
