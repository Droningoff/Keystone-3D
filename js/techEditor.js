import { techDownloadLink, techJson, techRequest, techOrder, TECH_STATUSES } from './techApi.js?v=20261207d';
import { ekkdScenes, projectFromEkkd } from './ekkd.js?v=20261204h';
import { bindAuthChrome, canAccessOrders, currentUser, requireAuth } from './auth.js?v=20261207d';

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
      link.href = 'tech.html';
      link.textContent = 'К заказам';
      document.body.append(link);
    }
    return false;
  }

  const $ = (id) => document.getElementById(id);
  const order = details.order;
  const dialog = $('techSources');
  const logoutDialog = $('techLogoutConfirm');
  const login = currentUser().login;
  let work = details.work;
  let selected = null;
  let pending = false;
  let fingerprint;
  let importRequest = 0;
  let reauth;
  const stateFields = ['techFiles', 'techSave', 'techExport', 'techAttach'];

  const isDirty = () => fingerprint !== JSON.stringify(editor.project());

  function display(text = '') {
    $('techWorkState').textContent = text || (isDirty() ? 'Есть несохранённые изменения'
      : work.sceneRevision ? `${TECH_STATUSES[work.status]} · сцена v${work.sceneRevision}` : 'Сцена ещё не сохранена');
  }
  const confirmReplace = () => !(work.sceneRevision || isDirty())
    || confirm('Заменить текущую сцену? Предыдущее состояние можно вернуть через Ctrl+Z.');

  function signInAgain() {
    if (!reauth) {
      const reopenFiles = dialog.open;
      if (reopenFiles) dialog.close();
      reauth = requireAuth({
        expectedLogin: login,
        notice: 'Сессия завершена. Войдите снова, чтобы продолжить работу с этой сценой.',
        accept: canAccessOrders,
      }).then(() => {
        display('Вход выполнен. Повторите действие.');
        if (reopenFiles) dialog.showModal();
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
    const snapshot = JSON.stringify(editor.project());
    work = await techJson(api + '/scene', 'PUT', { project: JSON.parse(snapshot), revision: work.revision });
    fingerprint = snapshot;
    display();
  }

  function showFileGroups() {
    const list = $('techSourceFiles');
    list.replaceChildren();
    for (const [group, label] of [['scan', 'Сканфайлы'], ['incoming', 'Входящие файлы']]) {
      const title = document.createElement('h3');
      title.textContent = label;
      const ul = document.createElement('ul');
      list.append(title, ul);
      const files = details.files.filter((file) => file.group === group);
      if (details.fileErrors?.includes(group) || !files.length) {
        const li = document.createElement('li');
        li.textContent = details.fileErrors?.includes(group) ? 'Папка временно недоступна. Можно продолжить работу со сценой.' : 'Файлов нет';
        ul.append(li);
      }
      for (const file of files) {
        const li = document.createElement('li');
        const download = document.createElement('a');
        techDownloadLink(download, api + '/files/' + encodeURIComponent(file.id), file.name,
          (text) => { $('techImportMessage').textContent = text; });
        download.textContent = file.relativePath || file.name;
        li.append(download);
        if (/\.ekkd$/i.test(file.name)) {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = 'Импорт';
          button.onclick = async () => {
            const check = ++importRequest;
            $('techImportFields').hidden = true;
            $('techImportMessage').textContent = 'Чтение ' + file.name;
            try {
              const text = await (await techRequest(api + '/files/' + encodeURIComponent(file.id))).text();
              const variants = ekkdScenes(text);
              if (check !== importRequest) return;
              selected = { text, name: file.name, variants };
              const select = $('techVariant');
              select.replaceChildren(...variants.map(({ index, modules }) => new Option(
                `${index ? 'Дополнительная сцена' : 'Основная сцена'} · записей мебели: ${modules}`, index,
              )));
              select.value = String(variants.find((variant) => variant.modules)?.index ?? 0);
              $('techVariantLabel').hidden = variants.length < 2;
              $('techImportFields').hidden = false;
              $('techImportMessage').textContent = file.name;
            } catch (error) {
              if (check !== importRequest) return;
              if (error.status === 401) {
                await signInAgain();
                $('techImportMessage').textContent = 'Нажмите «Импорт» ещё раз.';
              } else $('techImportMessage').textContent = error.message;
            }
          };
          li.append(' ', button);
        }
        ul.append(li);
      }
    }
  }

  function importScene(withModules) {
    if (!selected || !confirmReplace()) return;
    try {
      const sceneIndex = Number($('techVariant').value);
      const { project, meta } = projectFromEkkd(selected.text, selected.name, { withModules, sceneIndex });
      project.name = `Заказ ${order.number}`;
      editor.replace(project);
      dialog.close();
      editor.log(`eKKD · ${meta.verts} вершин, ${meta.openings} проёмов, ${meta.modules} габаритов`, 'ok');
      if (meta.skippedModules.length) editor.log(
        'Пропущены габариты с неполными размерами или неподдерживаемым поворотом: ' + meta.skippedModules.join(', '), 'warn',
      );
    } catch (error) { $('techImportMessage').textContent = error.message; }
  }

  $('techFiles').onclick = () => { if (!dialog.open) dialog.showModal(); };
  $('techDraw').onclick = () => {
    if (!confirmReplace()) return;
    dialog.close();
    editor.newScene(order.number);
  };
  $('techRoomOnly').onclick = () => importScene(false);
  $('techRoomModules').onclick = () => importScene(true);
  $('techSave').onclick = () => run(save);
  $('techExport').onclick = () => run(async () => {
    if (!editor.verifyExport()) return;
    await save();
    if (isDirty()) throw new Error('Сцена изменилась во время сохранения. Повторите выгрузку.');
    editor.exportScene();
  });
  $('techAttach').onclick = () => {
    if (!work.sceneRevision || isDirty()) {
      display('Сначала сохраните сцену и выгрузите скрипт для этой версии.');
      return;
    }
    $('techBazisFile').click();
  };
  $('techBazisFile').onchange = (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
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
  showFileGroups();
  if (!work.project) dialog.showModal();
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
  return true;
}
