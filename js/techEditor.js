import { techJson, techRequest, techOrder, TECH_STATUSES } from './techApi.js?v=20261207e';
import { ekkdScenes, parseEkkd, projectFromEkkd } from './ekkd.js?v=20261210c';
import { bindAuthChrome, currentUser, hasPermission, requireAuth } from './auth.js?v=20261208';

export async function setupTechEditor(orderId, editor) {
  const api = techOrder(orderId);
  let details;
  try {
    details = await techJson(api);
  } catch (error) {
    if (error.status === 401) location.reload();
    else {
      document.body.textContent = error.message + ' ';
      const link = document.createElement('a');
      link.href = `tech.html?${new URLSearchParams({ order: orderId })}`;
      link.textContent = 'К заказам';
      document.body.append(link);
    }
    return false;
  }

  const $ = (id) => document.getElementById(id);
  const order = details.order;
  const logoutDialog = $('techLogoutConfirm');
  const login = currentUser().login;
  const allowed = (key) => hasPermission(currentUser(), key);
  let work = details.work;
  let pending = false;
  let fingerprint;
  let reauth;
  const stateFields = ['techSave', 'techExport', 'techAttach'];

  const isDirty = () => fingerprint !== JSON.stringify(editor.project());

  function display(text = '') {
    $('techWorkState').textContent = text || (isDirty() ? 'Есть несохранённые изменения'
      : work.sceneRevision ? `${TECH_STATUSES[work.status]} · сцена v${work.sceneRevision}` : 'Сцена ещё не сохранена');
  }
  const confirmReplace = () => !(work.sceneRevision || isDirty())
    || confirm('Заменить текущую сцену? Предыдущее состояние можно вернуть через Ctrl+Z.');

  function signInAgain() {
    if (!reauth) {
      reauth = requireAuth({
        expectedLogin: login,
        notice: 'Сессия завершена. Войдите снова, чтобы продолжить работу с этой сценой.',
        accept: (user) => hasPermission(user, 'orders') && hasPermission(user, 'orderScene'),
      }).then(() => {
        display('Вход выполнен. Повторите действие.');
      }).finally(() => { reauth = null; });
    }
    return reauth;
  }

  async function run(action) {
    if (pending) return;
    pending = true;
    for (const id of stateFields) $(id).disabled = true;
    try { await action(); }
    catch (error) {
      if (error.status === 401) await signInAgain();
      else { display(error.message); editor.log(error.message, 'err'); }
    }
    finally {
      for (const id of stateFields) $(id).disabled = false;
      pending = false;
    }
  }

  async function save() {
    if (!allowed('orderSave')) throw new Error('Ваша роль может редактировать сцену только для просмотра');
    const snapshot = JSON.stringify(editor.project());
    work = await techJson(api + '/scene', 'PUT', { project: JSON.parse(snapshot), revision: work.revision });
    fingerprint = snapshot;
    display();
  }

  const fileText = async (file) => (await techRequest(api + '/files/' + encodeURIComponent(file.id))).text();

  async function importScene(fileId, withModules, sceneIndex) {
    if (!allowed('orderFiles')) throw new Error('У вашей роли нет доступа к файлам заказа');
    const file = details.files.find((entry) => entry.id === fileId && /\.ekkd$/i.test(entry.name));
    if (!file) throw new Error('Файл eKKD не найден в заказе');
    const text = await fileText(file);
    const { project, meta } = projectFromEkkd(text, file.name, { withModules, sceneIndex });
    project.name = `Заказ ${order.number}`;
    project.settings.sourceEkkdId = file.id;
    project.settings.sourceEkkdScene = meta.sceneIndex;
    editor.replace(project);
    const countertopText = withModules ? `, столешниц: ${project.countertops.length}` : '';
    editor.log(`eKKD · ${meta.verts} вершин, ${meta.openings} проёмов, ${meta.modules} габаритов${countertopText}`, 'ok');
    if (meta.skippedModules.length) editor.log(
      'Пропущены габариты с неполными размерами или неподдерживаемым поворотом: ' + meta.skippedModules.join(', '), 'warn',
    );
  }

  async function restoreCornerTransitions() {
    const saved = editor.project();
    if (!saved.settings?.sourceEkkd || saved.settings.fittedEkkdCorners || !allowed('orderFiles')) return;
    const legacy = saved.modules.filter((m) => m.ekkdLabelNumber && (m.p.corner || /углов.*переход/iu.test(m.name)));
    if (!legacy.length) return;
    const sameCorner = (a, b) => ['side', 'width', 'offset', 'depth'].every((key) => a?.[key] === b?.[key]);
    const { sourceEkkd, sourceEkkdId, sourceEkkdScene } = saved.settings;
    const files = details.files.filter((file) => sourceEkkdId ? file.id === sourceEkkdId : file.name === sourceEkkd);
    if (!files.length) return;
    const matches = new Map(legacy.map((m) => [m.id, new Map()]));
    for (const file of files) {
      const text = await fileText(file);
      for (const { index, modules } of ekkdScenes(text)) {
        if (!modules || (sourceEkkdScene != null && index !== sourceEkkdScene)) continue;
        const { modules: source, previousCorners } = parseEkkd(text, { withModules: true, sceneIndex: index });
        for (const m of legacy) {
          for (const candidate of source) {
            if (candidate.ekkdLabelNumber !== m.ekkdLabelNumber || candidate.name !== m.name || candidate.type !== m.type
              || candidate.p.width !== m.p.width || candidate.p.depth !== m.p.depth) continue;
            const corner = candidate.p.corner;
            const previous = previousCorners.get(candidate.id);
            const canRestore = corner && (!m.p.corner || sameCorner(m.p.corner, previous));
            const result = canRestore ? corner : m.p.corner;
            matches.get(m.id).set(JSON.stringify(result ?? null), result);
          }
        }
      }
    }
    if (isDirty() || editor.project() !== saved) return;
    const updated = structuredClone(saved);
    let restored = 0;
    for (const m of updated.modules) {
      const options = matches.get(m.id);
      if (options?.size !== 1) continue;
      const [corner] = options.values();
      if (!corner || sameCorner(m.p.corner, corner)) continue;
      m.p.corner = corner;
      restored++;
    }
    if (restored) {
      updated.settings.fittedEkkdCorners = true;
      editor.replace(updated);
      editor.log(`Уточнены переходные уголки из eKKD: ${restored}. Сохраните сцену для записи изменений.`, 'ok');
    }
  }

  const orderQuery = new URLSearchParams({ order: orderId });
  const ordersUrl = `tech.html?${orderQuery}`;
  const checklistButton = $('techChecklist');
  const checklistUrl = `checklist.html?${orderQuery}`;
  checklistButton.hidden = Boolean(currentUser().preview);

  function leaveScene(href, title) {
    if (pending) {
      display('Дождитесь завершения операции перед переходом.');
      return;
    }
    const go = () => {
      window.removeEventListener('beforeunload', protectDraft);
      location.assign(href);
    };
    if (!isDirty()) {
      go();
      return;
    }
    const dialog = $('techLeaveConfirm');
    if (dialog.open) return;
    $('techLeaveTitle').textContent = title;
    dialog.onsubmit = (submitEvent) => {
      submitEvent.preventDefault();
      const choice = submitEvent.submitter?.value;
      dialog.close();
      if (choice === 'discard') go();
      if (choice === 'save') run(async () => {
        await save();
        if (isDirty()) throw new Error('Сцена изменилась во время сохранения. Повторите переход.');
        go();
      });
    };
    dialog.showModal();
  }
  $('techBackToOrders').onclick = () => leaveScene(ordersUrl, 'Вернуться к заказам?');
  document.querySelector('[data-act="importEkkd"]').onclick = () => {
    if (allowed('orderFiles')) leaveScene(`${ordersUrl}&view=files`, 'Перейти к файлам заказа?');
  };
  checklistButton.onclick = () => leaveScene(checklistUrl, 'Перейти к чек-листу?');
  $('techSave').onclick = () => run(save);
  $('techExport').onclick = () => run(async () => {
    if (!allowed('orderExport')) return;
    if (!editor.verifyExport()) return;
    if (allowed('orderSave')) {
      await save();
      if (isDirty()) throw new Error('Сцена изменилась во время сохранения. Повторите выгрузку.');
    }
    editor.exportScene();
  });
  $('techAttach').onclick = () => {
    if (!allowed('orderAttach')) return;
    if (!work.sceneRevision || isDirty()) {
      display('Сначала сохраните сцену и выгрузите скрипт для этой версии.');
      return;
    }
    $('techBazisFile').click();
  };
  $('techBazisFile').onchange = (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file || !allowed('orderAttach')) return;
    run(async () => {
      if (isDirty()) throw new Error('Сцена изменилась. Сначала сохраните и выгрузите её.');
      const response = await techRequest(api + '/bazis', {
        method: 'PUT', body: file, headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
          'X-Order-Revision': String(work.revision),
        },
      });
      work = await response.json();
      display(`Прикреплена ${file.name} · сцена v${work.sceneRevision}`);
    });
  };

  if (work.project) editor.load(work.project);
  else editor.load(editor.blank(order.number));
  fingerprint = JSON.stringify(editor.project());
  document.body.classList.add('tech-order-mode');
  document.body.classList.remove('auth-locked');
  $('techOrderTitle').textContent = `Заказ ${order.number}`;
  $('techEditorBar').hidden = false;
  display();
  function protectDraft(event) {
    if (!isDirty()) return;
    event.preventDefault();
    event.returnValue = '';
  }
  window.addEventListener('beforeunload', protectDraft);
  bindAuthChrome(undefined, {
    confirmLogout: () => {
      if (pending) {
        display('Дождитесь завершения операции перед выходом.');
        return false;
      }
      if (!isDirty()) return true;
      logoutDialog.returnValue = '';
      return new Promise((resolve) => {
        logoutDialog.addEventListener('close', () => resolve(logoutDialog.returnValue === 'logout'), { once: true });
        logoutDialog.showModal();
      });
    },
    onLogout: () => window.removeEventListener('beforeunload', protectDraft),
  });
  editor.onChange(display);
  const selection = new URLSearchParams(location.search);
  const file = selection.get('file');
  const mode = selection.get('import');
  const draw = selection.get('draw') === '1';
  if (draw || (file && ['room', 'modules'].includes(mode))) {
    history.replaceState(null, '', `index.html?${new URLSearchParams({ order: orderId })}`);
    if (confirmReplace()) {
      if (draw) editor.newScene(order.number);
      else await run(() => importScene(file, mode === 'modules',
        selection.has('scene') ? Number(selection.get('scene')) : undefined));
    }
  } else if (work.project) {
    try { await restoreCornerTransitions(); }
    catch (error) { editor.log('Не удалось восстановить переходные уголки из исходного eKKD: ' + error.message, 'warn'); }
  }
  return true;
}
