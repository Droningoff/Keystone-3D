// Общий гейт входа для index / module / admin страниц.
import { requireAuth, bindAuthChrome, canAccessOrders, homePage } from './auth.js?v=20261207d';
import { loadSiteSettings, applySiteSettingsToDom } from './siteSettings.js?v=20261127h';
import { onPublicPages } from './publicPreview.js?v=20261207d';

const OVERLAY_HTML = `
<div id="authOverlay" class="auth-overlay" hidden>
  <div class="auth-bg" aria-hidden="true">
    <span class="auth-bg-blob b1"></span>
    <span class="auth-bg-blob b2"></span>
    <span class="auth-bg-blob b3"></span>
  </div>
  <div class="auth-bg-veil" aria-hidden="true"></div>
  <form id="authForm" class="auth-card" autocomplete="on">
    <span class="auth-brand">Кухонный двор</span>
    <h1>Keystone-3D</h1>
    ${onPublicPages
      ? '<p class="muted">Публичное демо. Изменения хранятся в этом браузере.</p><p class="muted">Логин и пароль<br><code>user / user123</code> · <code>admin / admin123</code><br><code>tech / tech-demo</code></p>'
      : '<p class="muted">Вход для сотрудников организации</p>'}
    <label>Логин <input id="authLogin" name="username" autocomplete="username" required></label>
    <label>Пароль <input id="authPassword" type="password" name="password" autocomplete="current-password" required></label>
    <p id="authError" class="auth-error" role="alert"></p>
    <button type="submit" class="primary" style="width:100%">Войти</button>
  </form>
</div>`;

export function ensureAuthOverlay() {
  if (document.getElementById('authOverlay')) return;
  document.body.insertAdjacentHTML('afterbegin', OVERLAY_HTML);
}

export async function gatePage({ requireAdmin = false, orderEditor = false } = {}) {
  ensureAuthOverlay();
  if (!orderEditor) {
    await loadSiteSettings();
    applySiteSettingsToDom();
  }
  const user = await requireAuth();
  if ((requireAdmin && user.role !== 'admin') || (orderEditor && !canAccessOrders(user)) || (!orderEditor && user.role === 'tech')) {
    location.replace(homePage(user));
    return null;
  }
  bindAuthChrome(user);
  return user;
}
