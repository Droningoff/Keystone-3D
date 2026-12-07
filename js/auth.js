import { onPublicPages, previewAuth } from './publicPreview.js?v=20261207d';

const roleNames = { admin: 'администратор', user: 'пользователь', tech: 'техменеджер' };
let session = null;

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

export const canAccessOrders = (user) => user?.role === 'admin' || user?.role === 'tech';
export const homePage = (user) => user?.role === 'tech' ? 'tech.html' : 'index.html';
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
  const button = form.querySelector('button[type="submit"]');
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
  login.readOnly = !!expectedLogin;
  if (expectedLogin) login.value = expectedLogin;
  overlay.hidden = false;
  document.body.classList.add('auth-locked');
  (expectedLogin ? password : login).focus();
  return new Promise((resolve) => {
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      button.disabled = true;
      feedback.textContent = '';
      try {
        session = await authRequest('session', 'POST', { login: expectedLogin || login.value, password: password.value });
        if (!accept(session)) {
          await logout();
          throw new Error('У вашей роли нет доступа к этому разделу');
        }
        form.reset();
        form.onsubmit = null;
        resolve(unlock());
      } catch (error) {
        feedback.textContent = error.message;
      } finally { button.disabled = false; }
    };
  });
}

export function bindAuthChrome(user = session, { confirmLogout, onLogout } = {}) {
  const label = document.querySelector('#authUserLabel');
  const out = document.querySelector('#authLogout');
  const admin = document.querySelector('#authAdminLink');
  const orders = document.querySelector('#authOrdersLink');
  if (label) label.textContent = user ? `${user.name || user.login} (${roleNames[user.role]})` : '';
  if (admin) admin.hidden = user?.role !== 'admin';
  if (orders) orders.hidden = !canAccessOrders(user);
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
