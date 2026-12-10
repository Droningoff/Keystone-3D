import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { DEFAULT_ROLES, PERMISSION_KEYS } from '../js/access.js';

const derive = promisify(scrypt);
export const normalizeLogin = (value) => typeof value === 'string' ? value.trim().toLowerCase() : '';
const normalizeCode = (value) => typeof value === 'string' ? value.trim().replaceAll('-', '').toUpperCase() : '';
const codeLifetime = 24 * 60 * 60 * 1000;

function invalid(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

async function passwordHash(password) {
  const salt = randomBytes(16).toString('hex');
  const key = await derive(password, salt, 32);
  return `scrypt:${salt}:${key.toString('hex')}`;
}

async function matchesHash(stored, password, login, saltLegacy) {
  if (typeof password !== 'string' || !password || password.length > 256 || !stored) return false;
  if (stored.startsWith('scrypt:')) {
    const [, salt, key] = stored.split(':');
    if (!/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{64}$/.test(key)) return false;
    return timingSafeEqual(await derive(password, salt, 32), Buffer.from(key, 'hex'));
  }
  if (!saltLegacy || !/^[a-f0-9]{64}$/.test(stored)) return false;
  const actual = createHash('sha256').update(`${saltLegacy}:${login}:${password}`).digest();
  return timingSafeEqual(actual, Buffer.from(stored, 'hex'));
}

async function issueCode() {
  const raw = randomBytes(6).toString('hex').toUpperCase();
  const code = raw.match(/.{4}/g).join('-');
  const expiresAt = Date.now() + codeLifetime;
  return { code, invitation: { hash: await passwordHash(raw), expiresAt } };
}

function roleCatalog(bundle) {
  return new Map([...DEFAULT_ROLES, ...(bundle.roleProfiles || [])].map((role) => [role.id, role]));
}

function publicUser(bundle, { login, name, role, active, invitation }) {
  const definition = roleCatalog(bundle).get(role);
  return { login, name, role, roleName: definition?.name || role, permissions: definition?.permissions || [],
    active: active !== false, pendingActivation: !!invitation };
}

function readyAdmin(user) {
  return user.role === 'admin' && user.active !== false && !!user.passHash && !user.invitation;
}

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
  if (!bundle.users?.some(readyAdmin)) {
    throw new Error('В файле пользователей должен быть активный администратор');
  }
  let pending = Promise.resolve();
  function write(update) {
    const task = pending.then(async () => {
      const next = structuredClone(bundle);
      const result = update(next);
      if (!next.users.some(readyAdmin)) {
        invalid('Должен остаться хотя бы один активный администратор', 409);
      }
      await persist(next);
      bundle = next;
      return result;
    });
    pending = task.catch(() => {});
    return task;
  }
  const find = (login) => bundle.users.find((u) => normalizeLogin(u.login) === login);
  const list = (state = bundle) => state.users.map((user) => publicUser(state, user));

  return {
    find, publicUser: (user) => publicUser(bundle, user),
    list,
    roles: () => [...roleCatalog(bundle).values()],
    backup: () => bundle,
    async authenticate(raw, password) {
      const login = normalizeLogin(raw);
      const user = find(login);
      if (!user || user.active === false || !roleCatalog(bundle).has(user.role)) return null;
      if (user.invitation) {
        const code = normalizeCode(password);
        if (!/^[0-9A-F]{12}$/.test(code) || user.invitation.expiresAt <= Date.now()) return null;
        if (await matchesHash(user.invitation.hash, code)) return { setupPassword: true };
        return null;
      }
      return await matchesHash(user.passHash, password, login, bundle.salt || 'ks3d-v1') ? user : null;
    },
    async activate(raw, rawCode, password) {
      const login = normalizeLogin(raw);
      const code = normalizeCode(rawCode);
      if (typeof password !== 'string' || !password || password.length > 256 || normalizeCode(password) === code) {
        invalid('Задайте новый пароль, отличный от временного кода');
      }
      const user = find(login);
      const invitation = user?.invitation;
      if (!user?.active || !invitation || invitation.expiresAt <= Date.now() || !/^[0-9A-F]{12}$/.test(code)
        || !await matchesHash(invitation.hash, code)) invalid('Код неверный или срок его действия истёк', 401);
      const passHash = await passwordHash(password);
      return write((next) => {
        const current = next.users.find((u) => u.login === login);
        if (!current?.active || current.invitation?.hash !== invitation.hash || invitation.expiresAt <= Date.now()) {
          invalid('Код неверный или срок его действия истёк', 401);
        }
        current.passHash = passHash;
        delete current.invitation;
        return current;
      });
    },
    async save(raw, patch, create) {
      const login = normalizeLogin(raw);
      if (!login || login.length > 80 || /[\s/\\]/.test(login)) invalid('Укажите логин без пробелов и косых черт');
      if (typeof patch.role !== 'string' || typeof patch.active !== 'boolean') invalid('Укажите роль и состояние учётной записи');
      if (typeof patch.name !== 'string' || patch.name.length > 160) invalid('Некорректное имя пользователя');
      const issue = create && patch.passwordMode === 'code';
      if (create && !issue && !patch.password) invalid('Задайте пароль для нового пользователя');
      if (patch.password !== undefined && (typeof patch.password !== 'string' || !patch.password || patch.password.length > 256)) {
        invalid('Некорректный пароль');
      }
      const temporary = issue ? await issueCode() : null;
      const passHash = !issue && patch.password ? await passwordHash(patch.password) : null;
      return write((next) => {
        if (!roleCatalog(next).has(patch.role)) invalid('Выберите существующую роль');
        const { users } = next;
        const user = users.find((row) => normalizeLogin(row.login) === login);
        if (create && user) invalid('Этот логин уже используется', 409);
        if (!create && !user) invalid('Пользователь не найден', 404);
        const fields = { login, name: patch.name.trim() || login, role: patch.role, active: patch.active };
        if (passHash) fields.passHash = passHash;
        if (user) {
          Object.assign(user, fields);
          if (passHash) delete user.invitation;
        } else {
          if (temporary) fields.invitation = temporary.invitation;
          users.push(fields);
        }
        return temporary ? { users: list(next), code: temporary.code, expiresAt: temporary.invitation.expiresAt } : list(next);
      });
    },
    async reissue(raw) {
      const login = normalizeLogin(raw);
      const { code, invitation } = await issueCode();
      return write((next) => {
        const user = next.users.find((u) => normalizeLogin(u.login) === login);
        if (!user?.invitation) invalid('Код можно обновить для учётной записи, ожидающей активации', 409);
        user.invitation = invitation;
        return { users: list(next), code, expiresAt: invitation.expiresAt };
      });
    },
    async saveRole(id, patch) {
      const name = typeof patch.name === 'string' ? patch.name.trim() : '';
      if (!name || name.length > 80) invalid('Укажите название роли');
      if (!Array.isArray(patch.permissions) || patch.permissions.some((key) => !PERMISSION_KEYS.includes(key))) {
        invalid('Некорректный набор прав');
      }
      const role = { id: id || 'role-' + randomBytes(8).toString('hex'), name, permissions: [...new Set(patch.permissions)] };
      return write((next) => {
        const catalog = roleCatalog(next);
        if (id && !catalog.has(id)) invalid('Роль не найдена', 404);
        if ([...catalog.values()].some((item) => item.id !== role.id && item.name.toLowerCase() === name.toLowerCase())) {
          invalid('Такая роль уже есть', 409);
        }
        next.roleProfiles = [...(next.roleProfiles || []).filter((item) => item.id !== role.id), role];
        return [...roleCatalog(next).values()];
      });
    },
    async removeRole(id) {
      if (DEFAULT_ROLES.some((role) => role.id === id)) invalid('Встроенную роль можно настроить, но нельзя удалить', 409);
      return write((next) => {
        if (next.users.some((user) => user.role === id)) invalid('Сначала назначьте пользователям другую роль', 409);
        if (!roleCatalog(next).has(id)) invalid('Роль не найдена', 404);
        next.roleProfiles = next.roleProfiles.filter((role) => role.id !== id);
        return [...roleCatalog(next).values()];
      });
    },
    remove(raw) {
      const login = normalizeLogin(raw);
      return write((next) => {
        const { users } = next;
        const index = users.findIndex((u) => normalizeLogin(u.login) === login);
        if (index < 0) invalid('Пользователь не найден', 404);
        users.splice(index, 1);
        return list(next);
      });
    },
  };
}
