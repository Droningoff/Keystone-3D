// Browser-only demo for the repository's GitHub Pages publication.
export const onPublicPages = location.origin === 'https://droningoff.github.io'
  && location.pathname.startsWith('/Keystone-3D/');

const USERS = 'keystone-pages-demo-users';
const SESSION = 'keystone-pages-demo-session';
const roles = new Set(['admin', 'user', 'tech']);
const demos = [
  { login: 'admin', name: 'Администратор демо', role: 'admin', password: 'admin123' },
  { login: 'user', name: 'Пользователь демо', role: 'user', password: 'user123' },
  { login: 'tech', name: 'Техменеджер демо', role: 'tech', password: 'tech-demo' },
];

export function failPreview(status, message) {
  throw Object.assign(new Error(message), { status });
}

const hash = async (login, password) => {
  const buffer = new TextEncoder().encode(`ks3d-v1:${login}:${password}`);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};
const accountView = ({ login, name, role, active }) => ({ login, name, role, active, preview: true, publicPreview: true });

async function accounts() {
  const existing = localStorage.getItem(USERS);
  if (existing) return JSON.parse(existing);
  const seed = await Promise.all(demos.map(async ({ password, ...user }) => ({
    ...user, active: true, passHash: await hash(user.login, password),
  })));
  const stored = localStorage.getItem(USERS);
  if (stored) return JSON.parse(stored);
  localStorage.setItem(USERS, JSON.stringify(seed));
  return seed;
}

export async function previewSession(...allowedRoles) {
  const login = localStorage.getItem(SESSION);
  const user = (await accounts()).find((entry) => entry.login === login && entry.active);
  if (!user) failPreview(401, 'Войдите в Keystone-3D');
  if (allowedRoles.length && !allowedRoles.includes(user.role)) failPreview(403, 'У вашей роли нет доступа к этому разделу');
  return accountView(user);
}

export async function previewAuth(path, method, body) {
  if (path === 'session') {
    if (method === 'GET') return previewSession();
    if (method === 'DELETE') {
      localStorage.removeItem(SESSION);
      return {};
    }
    if (method === 'POST') {
      const login = String(body?.login || '').trim().toLowerCase();
      const user = (await accounts()).find((entry) => entry.login === login && entry.active);
      if (!user || user.passHash !== await hash(login, body.password)) failPreview(401, 'Неверный логин или пароль');
      localStorage.setItem(SESSION, user.login);
      return accountView(user);
    }
  }

  await previewSession('admin');
  if (path === 'admin/users?backup=1' && method === 'GET') return { salt: 'ks3d-v1', users: await accounts() };
  if (path === 'admin/users' && method === 'GET') return (await accounts()).map(accountView);
  const create = path === 'admin/users' && method === 'POST';
  const existing = path.startsWith('admin/users/') && ['PUT', 'DELETE'].includes(method);
  if (!create && !existing) failPreview(404, 'Запрос не найден');
  const login = decodeURIComponent(create ? String(body?.login || '') : path.slice('admin/users/'.length)).trim().toLowerCase();
  if (!login || /[\s/\\]/.test(login) || login.length > 80) failPreview(400, 'Укажите логин без пробелов и косых черт');
  if (method !== 'DELETE' && (!roles.has(body?.role) || typeof body.active !== 'boolean')) {
    failPreview(400, 'Укажите роль и состояние учётной записи');
  }
  if (create && !body.password) failPreview(400, 'Задайте пароль для нового пользователя');
  const passHash = body?.password ? await hash(login, body.password) : null;
  const users = await accounts();
  const i = users.findIndex((entry) => entry.login === login);
  if (create ? i >= 0 : i < 0) failPreview(create ? 409 : 404, create ? 'Этот логин уже используется' : 'Пользователь не найден');
  if (method === 'DELETE') users.splice(i, 1);
  else {
    const user = { login, name: String(body.name || '').trim() || login, role: body.role, active: body.active,
      passHash: passHash || users[i]?.passHash };
    if (create) users.push(user);
    else users[i] = user;
  }
  if (!users.some((entry) => entry.role === 'admin' && entry.active)) {
    failPreview(409, 'Должен остаться хотя бы один активный администратор');
  }
  localStorage.setItem(USERS, JSON.stringify(users));
  if (login === localStorage.getItem(SESSION) && (method === 'DELETE' || !body.active || passHash)) {
    localStorage.removeItem(SESSION);
  }
  return users.map(accountView);
}
