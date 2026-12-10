import { gatePage } from './authGate.js?v=20261209';
import { authRequest } from './auth.js?v=20261208';
import { DEFAULT_ROLES, PERMISSION_GROUPS } from './access.js?v=20261208';
import { onPublicPages } from './publicPreview.js?v=20261207d';
import { copyTextFrom } from './copyText.js';
import {
  loadSiteSettings, getSiteSettings, saveSiteSettingsOverride,
  exportSiteSettingsJson, clearSiteSettingsOverride,
} from './siteSettings.js?v=20261127g';

const $ = (s) => document.querySelector(s);
let users = [];
let roles = DEFAULT_ROLES;

const roleOptions = (selected = '') => roles.map(({ id, name }) =>
  `<option value="${esc(id)}"${id === selected ? ' selected' : ''}>${esc(name)}</option>`).join('');

function status(msg, ok = true) {
  const el = $('#admStatus');
  if (!el) return;
  el.textContent = msg;
  el.style.color = ok ? '#0b5' : '#c62828';
}

function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function renderUsers() {
  const tbody = $('#admUsersTable tbody');
  if (!tbody) return;
  tbody.innerHTML = users.map((u) => `
    <tr data-login="${esc(u.login)}">
      <td><code>${esc(u.login)}</code></td>
      <td><input data-f="name" value="${esc(u.name || '')}"></td>
      <td>
        <select data-f="role">
          ${roleOptions(u.role)}
        </select>
      </td>
      <td><input data-f="active" type="checkbox"${u.active !== false ? ' checked' : ''}>
        ${u.pendingActivation ? '<span class="muted">Ожидает активации</span>' : ''}</td>
      <td><input data-f="password" type="password" placeholder="не менять" autocomplete="new-password"></td>
      <td class="btnrow">
        <button type="button" data-act="save">Сохранить</button>
        ${u.pendingActivation ? '<button type="button" data-act="code">Новый код</button>' : ''}
        <button type="button" data-act="del" class="danger">Удалить</button>
      </td>
    </tr>
  `).join('');

  tbody.querySelectorAll('tr').forEach((tr) => {
    const login = tr.getAttribute('data-login');
    const codeButton = tr.querySelector('[data-act="code"]');
    if (codeButton) codeButton.onclick = async () => {
      codeButton.disabled = true;
      try {
        const result = await authRequest('admin/users/' + encodeURIComponent(login) + '/code', 'POST');
        users = result.users;
        renderUsers();
        showCode(login, result);
      } catch (e) { status(e.message, false); }
      finally { codeButton.disabled = false; }
    };
    tr.querySelector('[data-act="save"]').onclick = async () => {
      try {
        const patch = {
          login,
          name: tr.querySelector('[data-f="name"]').value,
          role: tr.querySelector('[data-f="role"]').value,
          active: tr.querySelector('[data-f="active"]').checked,
        };
        const pw = tr.querySelector('[data-f="password"]').value;
        if (pw) patch.password = pw;
        users = await authRequest('admin/users/' + encodeURIComponent(login), 'PUT', patch);
        status(`Сохранён: ${login}`);
        renderUsers();
      } catch (e) {
        status(String(e.message || e), false);
      }
    };
    tr.querySelector('[data-act="del"]').onclick = async () => {
      if (!confirm(`Удалить пользователя «${login}»?`)) return;
      try {
        users = await authRequest('admin/users/' + encodeURIComponent(login), 'DELETE');
        status(`Удалён: ${login}`);
        renderUsers();
      } catch (e) {
        status(String(e.message || e), false);
      }
    };
  });
}

function showCode(login, { code, expiresAt }) {
  $('#admCodeLogin').textContent = login;
  $('#admCodeValue').textContent = code;
  const date = new Intl.DateTimeFormat('ru-RU', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Moscow',
  }).format(expiresAt);
  $('#admCodeExpiry').textContent = `Действует до ${date} по Москве. Код используется один раз.`;
  $('#admCodeDialog').showModal();
}

function wireRoles() {
  const section = $('#admRoles'), picker = $('#admRoleSelect'), form = $('#admRoleForm');
  const name = form.elements.namedItem('roleName'), feedback = $('#admRoleStatus');
  const remove = $('#admRoleDelete'), copy = $('#admRoleCopy'), create = $('#admRoleNew');
  const submit = form.querySelector('[type=submit]');
  let editing = null, pending = false;
  $('#admPermissions').innerHTML = PERMISSION_GROUPS.map(([group, entries]) => `<fieldset>
    <legend>${group}</legend>
    ${entries.map(([key, title]) => `<label class="chk"><input type="checkbox" name="permissions" value="${key}">${title}</label>`).join('')}
  </fieldset>`).join('');

  const say = (text, error = false) => {
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
  };
  function show(role, asCopy = false) {
    editing = asCopy ? null : role?.id ?? null;
    picker.innerHTML = (editing ? '' : '<option value="">Новая роль</option>') + roleOptions(editing);
    picker.value = editing || '';
    name.value = asCopy ? `${role.name.slice(0, 72)} (копия)` : role?.name ?? '';
    form.querySelectorAll('[name=permissions]').forEach((input) => {
      input.checked = role?.permissions.includes(input.value) ?? false;
    });
    remove.hidden = !editing || DEFAULT_ROLES.some(({ id }) => id === editing);
    $('#admAdminRoleNote').hidden = editing !== 'admin';
    copy.disabled = !editing;
    say('');
  }
  picker.onchange = () => show(roles.find(({ id }) => id === picker.value));
  create.onclick = () => { show(); name.focus(); };
  copy.onclick = () => { show(roles.find(({ id }) => id === editing), true); name.focus(); };
  async function change(action) {
    if (pending) return;
    pending = true;
    const controls = [picker, create, copy, remove, submit];
    controls.forEach((element) => { element.disabled = true; });
    try { await action(); }
    catch (error) { say(error.message, true); }
    finally {
      pending = false;
      controls.forEach((element) => { element.disabled = false; });
      copy.disabled = !editing;
    }
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const payload = { name: name.value.trim(), permissions: data.getAll('permissions') };
    if (!payload.name) { say('Укажите название роли.', true); name.focus(); return; }
    return change(async () => {
      const path = editing ? 'admin/roles/' + editing : 'admin/roles';
      roles = await authRequest(path, editing ? 'PUT' : 'POST', payload);
      show(roles.find(({ id, name }) => editing ? id === editing : name === payload.name));
      renderUsers();
      say('Роль сохранена.');
    });
  };
  remove.onclick = () => {
    if (!confirm(`Удалить роль «${name.value}»?`)) return;
    return change(async () => {
      roles = await authRequest('admin/roles/' + editing, 'DELETE');
      show(roles[0]);
      say('Роль удалена.');
    });
  };
  show(roles[0]);
  section.hidden = false;
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function fillSettingsForm() {
  const s = getSiteSettings();
  $('#admSamoletPath').value = s.samoletPath || '';
  $('#admUserCatalogPath').value = s.userCatalogPath || '';
  $('#admFurniturePath').value = s.furniturePath || '';
  const L = s.lighting || {};
  $('#admLtAmbient').value = L.ambient ?? 0.55;
  $('#admLtSun').value = L.sun ?? 1.2;
  $('#admLtAz').value = L.sunAzimuth ?? 35;
  $('#admLtEl').value = L.sunElevation ?? 55;
  $('#admLtFill').value = L.fill ?? 0.35;
  $('#admLtCeil').checked = !!L.ceiling;
  const T = s.tabs || {};
  $('#admTabRoom').checked = T.room !== false;
  $('#admTabSam').checked = T.sam !== false;
  $('#admTabFix').checked = T.fix !== false;
  $('#admTabLib').checked = T.lib !== false;
  $('#admTabBrief').checked = T.brief !== false;
  const H = s.headerLinks || {};
  $('#admLinkM1').checked = H.module1 !== false;
  $('#admLinkM2').checked = H.module2 !== false;
  $('#admLinkM3').checked = H.module3 !== false;
}

function readSettingsForm() {
  return {
    samoletPath: $('#admSamoletPath').value.trim(),
    userCatalogPath: $('#admUserCatalogPath').value.trim(),
    furniturePath: $('#admFurniturePath').value.trim(),
    lighting: {
      ambient: +$('#admLtAmbient').value,
      sun: +$('#admLtSun').value,
      sunAzimuth: +$('#admLtAz').value,
      sunElevation: +$('#admLtEl').value,
      fill: +$('#admLtFill').value,
      ceiling: $('#admLtCeil').checked,
    },
    tabs: {
      room: $('#admTabRoom').checked,
      sam: $('#admTabSam').checked,
      fix: $('#admTabFix').checked,
      lib: $('#admTabLib').checked,
      brief: $('#admTabBrief').checked,
    },
    headerLinks: {
      module1: $('#admLinkM1').checked,
      module2: $('#admLinkM2').checked,
      module3: $('#admLinkM3').checked,
    },
  };
}

function wire() {
  const dialog = $('#admUserDialog'), form = $('#admUserForm');
  const fields = form.querySelector('fieldset'), submit = form.querySelector('[type=submit]');
  const cancel = $('#admUserCancel'), error = $('#admUserError'), created = $('#admUserCreated');
  const passwordMode = form.elements.namedItem('passwordMode'), password = form.elements.namedItem('password');
  function showPasswordField() {
    const manual = passwordMode.value === 'password';
    $('#admManualPassword').hidden = !manual;
    password.required = manual;
    if (!manual) password.value = '';
  }
  $('#admPasswordMode').hidden = onPublicPages;
  passwordMode.onchange = showPasswordField;
  $('#admCopyCode').onclick = async () => {
    const feedback = $('#admCodeFeedback');
    feedback.textContent = await copyTextFrom($('#admCodeValue'))
      ? 'Код скопирован.' : 'Код выделен. Нажмите Ctrl+C, чтобы скопировать.';
  };
  $('#admCodeDialog').onclose = () => { $('#admCodeValue').textContent = $('#admCodeFeedback').textContent = ''; };
  $('#admUserAdd').onclick = () => {
    created.textContent = '';
    form.reset();
    form.elements.namedItem('role').innerHTML = roleOptions('user');
    passwordMode.value = onPublicPages ? 'password' : 'code';
    showPasswordField();
    dialog.showModal();
  };
  cancel.onclick = () => dialog.close();
  dialog.oncancel = (event) => {
    if (submit.disabled) event.preventDefault();
  };
  dialog.onclose = () => { form.reset(); error.textContent = ''; };
  form.oninput = () => { error.textContent = ''; };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const data = new FormData(form);
    const login = data.get('login').trim().toLowerCase();
    if (!login || /[\s/\\]/.test(login)) {
      error.textContent = 'Укажите логин без пробелов и косых черт.';
      form.elements.namedItem('login').focus();
      return;
    }

    fields.disabled = submit.disabled = cancel.disabled = true;
    submit.textContent = 'Создаём…';
    error.textContent = '';
    try {
      const mode = data.get('passwordMode');
      const result = await authRequest('admin/users', 'POST', {
        login, passwordMode: mode, ...(mode === 'password' && { password: data.get('password') }),
        name: data.get('name').trim() || login,
        role: data.get('role'), active: true,
      });
      users = result.users || result;
      renderUsers();
      dialog.close();
      if (result.code) {
        created.textContent = `Пользователь ${login} ожидает активации.`;
        showCode(login, result);
      } else created.textContent = `Пользователь ${login} создан и может войти.`;
    } catch (e) {
      error.textContent = String(e.message || e);
    } finally {
      fields.disabled = submit.disabled = cancel.disabled = false;
      submit.textContent = 'Создать';
    }
  };

  $('#admUsersExport').onclick = async () => {
    try {
      download('users.json', JSON.stringify(await authRequest('admin/users?backup=1'), null, 2));
      status('Резервная копия пользователей скачана');
    } catch (e) { status(e.message, false); }
  };

  $('#admUsersReload').onclick = async () => {
    try {
      users = await authRequest('admin/users');
      renderUsers();
      status('Список обновлён');
    } catch (e) { status(e.message, false); }
  };

  $('#admSettingsSave').onclick = () => {
    saveSiteSettingsOverride(readSettingsForm());
    status('Настройки сохранены локально');
  };

  $('#admSettingsExport').onclick = () => {
    // экспорт текущей формы (даже если не жали «Сохранить»)
    const merged = saveSiteSettingsOverride(readSettingsForm());
    download('site-settings.json', exportSiteSettingsJson(merged));
    status('site-settings.json скачан — положите в data/ на сервере');
  };

  $('#admSettingsReset').onclick = async () => {
    if (!confirm('Сбросить локальные настройки к data/site-settings.json?')) return;
    clearSiteSettingsOverride();
    await loadSiteSettings({ force: true });
    fillSettingsForm();
    status('Настройки сброшены к файлу');
  };
}

(async () => {
  try {
    if (!await gatePage({ requireAdmin: true })) return;
    users = await authRequest('admin/users');
    if (!onPublicPages) {
      roles = await authRequest('admin/roles');
      wireRoles();
    }
    await loadSiteSettings();
    wire();
    renderUsers();
    fillSettingsForm();
    status('Готово');
  } catch (e) { status(e.message, false); }
})();
