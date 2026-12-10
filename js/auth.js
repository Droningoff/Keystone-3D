import { onPublicPages, previewAuth } from './publicPreview.js?v=20261207d';
import { DEFAULT_ROLES, hasPermission } from './access.js?v=20261208';

let session = null;
export { hasPermission };

export async function authRequest(path, method = 'GET', body) {
  if (onPublicPages) return previewAuth(path, method, body);
  const options = { method, cache: 'no-store' };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  const response = await fetch('/api/' + path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw Object.assign(new Error(data?.error || 'Сервер Keystone-3D недоступен. Запустите start.bat.'), {
      status: response.status,
    });
  }
  return data;
}

export async function getSession() {
  try { session = await authRequest('session'); }
  catch (error) {
    session = null;
    if (error.status !== 401) throw error;
  }
  return session;
}

export const canAccessOrders = (user) => hasPermission(user, 'orders');
export function homePage(user) {
  if (hasPermission(user, 'constructor')) return 'index.html';
  if (canAccessOrders(user)) return 'tech.html';
  if (user?.role === 'admin') return 'admin.html';
  return 'index.html';
}
export const currentUser = () => session;

export async function logout() {
  await authRequest('session', 'DELETE');
  session = null;
}

export async function requireAuth({ expectedLogin, notice = '', accept = () => true } = {}) {
  const overlay = document.getElementById('authOverlay');
  const form = overlay.querySelector('#authForm');
  const feedback = form.querySelector('#authError');
  const login = form.querySelector('#authLogin');
  const password = form.querySelector('#authPassword');
  const setup = form.querySelector('#authSetPassword');
  const newPassword = form.querySelector('#authNewPassword');
  const repeat = form.querySelector('#authRepeatPassword');
  const cancel = form.querySelector('#authCancelSetup');
  const button = form.querySelector('button[type="submit"]');
  let code = '';
  function setPasswordMode(active) {
    setup.hidden = setup.disabled = !active;
    password.closest('label').hidden = password.disabled = active;
    login.readOnly = !!expectedLogin || active;
    button.textContent = active ? 'Установить пароль и войти' : 'Войти';
    if (!active) {
      code = '';
      newPassword.value = repeat.value = '';
    }
  }
  const unlock = () => {
    login.readOnly = false;
    overlay.hidden = true;
    document.body.classList.remove('auth-locked');
    return session;
  };
  feedback.textContent = notice;
  try {
    const user = await getSession();
    if (user && (!expectedLogin || user.login === expectedLogin) && accept(user)) return unlock();
  } catch (error) { feedback.textContent = error.message; }
  setPasswordMode(false);
  if (expectedLogin) login.value = expectedLogin;
  overlay.hidden = false;
  document.body.classList.add('auth-locked');
  (expectedLogin ? password : login).focus();
  cancel.onclick = () => {
    if (button.disabled) return;
    setPasswordMode(false);
    feedback.textContent = '';
    password.focus();
  };
  return new Promise((resolve) => {
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      feedback.textContent = '';
      try {
        const username = expectedLogin || login.value;
        if (code && newPassword.value !== repeat.value) {
          repeat.focus();
          throw new Error('Введённые пароли не совпадают');
        }
        const response = code
          ? await authRequest('session/activate', 'POST', { login: username, password: newPassword.value, code })
          : await authRequest('session', 'POST', { login: username, password: password.value });
        if (response.setupPassword) {
          code = password.value;
          password.value = '';
          setPasswordMode(true);
          newPassword.focus();
          return;
        }
        session = response;
        if (!accept(session)) {
          await logout();
          throw new Error('У вашей роли нет доступа к этому разделу');
        }
        form.reset();
        setPasswordMode(false);
        form.onsubmit = null;
        resolve(unlock());
      } catch (error) {
        feedback.textContent = error.message;
      } finally { button.disabled = false; }
    };
  });
}

export function applyPermissionVisibility(user = session) {
  document.querySelectorAll('[data-permission]').forEach((node) => {
    const allowed = node.dataset.permission.split(/\s+/).every((key) => hasPermission(user, key));
    node.toggleAttribute('data-denied', !allowed);
  });
  const active = document.querySelector('.tab.active');
  if (active && getComputedStyle(active).display === 'none') {
    const next = [...document.querySelectorAll('.tab:not([hidden]):not([data-denied])')]
      .find((tab) => getComputedStyle(tab).display !== 'none');
    if (next) next.click();
    else {
      active.classList.remove('active');
      active.setAttribute('aria-selected', 'false');
      document.querySelector(`#tab-${active.dataset.tab}`)?.classList.remove('active');
    }
  }
}

export function bindAuthChrome(user = session, { confirmLogout, onLogout } = {}) {
  const label = document.querySelector('#authUserLabel');
  const out = document.querySelector('#authLogout');
  const admin = document.querySelector('#authAdminLink');
  const orders = document.querySelector('#authOrdersLink');
  if (label) label.textContent = user
    ? `${user.name || user.login} (${user.roleName || DEFAULT_ROLES.find((role) => role.id === user.role)?.name || user.role})` : '';
  if (admin) admin.hidden = user?.role !== 'admin';
  if (orders) orders.hidden = !canAccessOrders(user);
  applyPermissionVisibility(user);
  if (out) {
    out.hidden = !user;
    out.onclick = async () => {
      if (out.disabled) return;
      out.disabled = true;
      try {
        if (confirmLogout && !await confirmLogout()) return;
        await logout();
        onLogout?.();
        location.replace('index.html');
      }
      catch (error) { alert(error.message); }
      finally { out.disabled = false; }
    };
  }
}
