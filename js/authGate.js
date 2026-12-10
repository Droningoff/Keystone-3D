// Общий гейт входа для index / module / admin страниц.
import { requireAuth, bindAuthChrome, hasPermission, homePage } from './auth.js?v=20261208';
import { loadSiteSettings, applySiteSettingsToDom } from './siteSettings.js?v=20261127h';
import { onPublicPages } from './publicPreview.js?v=20261207d';

const OVERLAY_HTML = `
<div id="authOverlay" class="auth-overlay" hidden>
  <form id="authForm" class="auth-card" autocomplete="on" aria-labelledby="authTitle">
    <h1 id="authTitle">Keystone <span class="auth-logo-accent">3D</span></h1>
    ${onPublicPages
      ? '<p class="muted">Публичное демо. Изменения хранятся в этом браузере.</p><p class="muted">Логин и пароль<br><code>user / user123</code> · <code>admin / admin123</code><br><code>tech / tech-demo</code></p>'
      : '<p class="muted">Вход для сотрудников организации</p>'}
    <label>Логин <input id="authLogin" name="username" autocomplete="username" required></label>
    <label>${onPublicPages ? 'Пароль' : 'Пароль или временный код'}
      <input id="authPassword" type="password" name="password" autocomplete="current-password" required>
    </label>
    <fieldset id="authSetPassword" hidden disabled>
      <legend>Установите пароль для первого входа</legend>
      <label>Новый пароль <input id="authNewPassword" type="password" autocomplete="new-password" maxlength="256" required></label>
      <label>Подтвердите пароль <input id="authRepeatPassword" type="password" autocomplete="new-password" maxlength="256" required></label>
      <button id="authCancelSetup" type="button">Вернуться ко входу</button>
    </fieldset>
    <p id="authError" class="auth-error" role="alert"></p>
    <button type="submit" class="primary">Войти</button>
  </form>
  <div class="auth-bg" aria-hidden="true">
    <span class="auth-arc auth-arc-silver"></span>
    <span class="auth-arc auth-arc-green"></span>
  </div>
</div>`;

export function ensureAuthOverlay() {
  if (document.getElementById('authOverlay')) return;
  document.body.insertAdjacentHTML('afterbegin', OVERLAY_HTML);
}

export async function gatePage({ requireAdmin = false, orderEditor = false, modulePermission } = {}) {
  ensureAuthOverlay();
  if (!orderEditor) {
    await loadSiteSettings();
    applySiteSettingsToDom();
  }
  const user = await requireAuth();
  const allowed = requireAdmin ? user.role === 'admin'
    : orderEditor ? hasPermission(user, 'orders') && hasPermission(user, 'orderScene')
    : hasPermission(user, 'constructor') && (!modulePermission || hasPermission(user, modulePermission));
  if (!allowed) {
    const target = homePage(user);
    if (target === 'index.html' && !hasPermission(user, 'constructor') && user.role !== 'admin') {
      const notice = document.createElement('p');
      notice.textContent = 'Для вашей роли пока не назначены доступные разделы. Обратитесь к администратору Keystone.';
      document.querySelector('main').replaceChildren(notice);
      document.body.classList.add('access-denied');
      bindAuthChrome(user);
    } else location.replace(target);
    return null;
  }
  bindAuthChrome(user);
  return user;
}
