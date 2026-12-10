import { techDownloadLink, techJson, techOrder, techRequest, TECH_STATUSES } from './techApi.js?v=20261207e';
import { getSession, bindAuthChrome, canAccessOrders, currentUser, hasPermission, homePage } from './auth.js?v=20261208';

const $ = (id) => document.getElementById(id);
let loading = false;
let queue = null;
const params = new URLSearchParams(location.search);
let orderId = params.get('order');
let fileId = params.get('file'), previewRequest, previewUrl;
const showFiles = params.get('view') === 'files' && !!orderId;
const allowed = (key) => hasPermission(currentUser(), key);
const imageTypes = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
const textTypes = new Set(['txt', 'csv', 'xml', 'json', 'md', 'log']);

function message(text, error = false) {
  $('techMessage').textContent = text;
  $('techMessage').classList.toggle('error', error);
}

function handleError(error) {
  message(error.message, true);
  if (error.status === 401) location.replace('index.html');
}

function node(tag, label, className) {
  const element = document.createElement(tag);
  if (label) element.textContent = label;
  if (className) element.className = className;
  return element;
}

const byName = (a, b) => a.localeCompare(b, 'ru', { numeric: true });
const statusOrder = Object.keys(TECH_STATUSES);
const normalizedNumber = (value) => String(value ?? '').toLocaleLowerCase('ru').replace(/\s+/g, '');
const sceneAddress = (id, fields) => 'index.html?' + new URLSearchParams({ order: id, ...fields });

function filesLink(id, file, files = true) {
  const query = new URLSearchParams();
  if (id) query.set('order', id);
  if (files) query.set('view', 'files');
  if (file) query.set('file', file);
  return 'tech.html' + (query.size ? '?' + query : '');
}

function sceneLink(label, id, fields = {}, button = false) {
  const link = node('a', label, button ? 'tech-button' : undefined);
  link.href = sceneAddress(id, fields);
  return link;
}

function compactAction(link, shortLabel) {
  const label = link.textContent;
  link.title = label;
  link.setAttribute('aria-label', label);
  link.replaceChildren(node('span', label, 'tech-action-full'), node('span', shortLabel, 'tech-action-short'));
  return link;
}

const sceneMenu = $('techSceneMenu');
const sceneTrigger = $('techSelectedScene');
const filesTrigger = $('techSelectedFiles');
let sceneMenuTrigger;

function closeSceneMenu() {
  sceneMenuTrigger?.setAttribute('aria-expanded', 'false');
  sceneMenuTrigger = null;
  if (sceneMenu.matches(':popover-open')) sceneMenu.hidePopover();
}

function toggleSceneMenu(trigger, order, file) {
  const alreadyOpen = sceneMenuTrigger === trigger && sceneMenu.matches(':popover-open');
  closeSceneMenu();
  if (alreadyOpen) return;
  sceneMenu.replaceChildren();
  if (file) sceneMenu.append(
    sceneLink('Только помещение', order.id, { file, import: 'room' }),
    sceneLink('Сцена с мебелью', order.id, { file, import: 'modules' }),
  );
  if (order.work.sceneRevision) sceneMenu.append(sceneLink('Продолжить сцену', order.id));
  sceneMenu.append(sceneLink('Новая сцена', order.id, { draw: '1' }));
  sceneMenuTrigger = trigger;
  trigger.setAttribute('aria-expanded', 'true');
  sceneMenu.showPopover({ source: trigger });
  const anchor = trigger.getBoundingClientRect();
  const { width, height } = sceneMenu.getBoundingClientRect();
  const gap = 4;
  sceneMenu.style.left = Math.max(gap, Math.min(anchor.left, innerWidth - width - gap)) + 'px';
  sceneMenu.style.top = (anchor.bottom + height + gap <= innerHeight
    ? anchor.bottom + gap : Math.max(gap, anchor.top - height - gap)) + 'px';
  sceneMenu.firstElementChild.focus({ preventScroll: true });
}

function renderOrder(order) {
  const row = $('techOrders').insertRow();
  row.dataset.order = order.id;
  row.onclick = (event) => {
    if (!event.target.closest('a, button, select')) selectOrder(order.id);
  };
  const pick = node('button', order.number, 'tech-pick-order');
  pick.type = 'button';
  pick.onclick = () => selectOrder(order.id);
  const caption = node('span', [order.kdNumber, order.date?.slice(0, 10)].filter(Boolean).join(' · '), 'tech-order-meta');
  caption.title = caption.textContent;
  const label = node('div', null, 'tech-order-label');
  label.append(pick, caption);
  row.insertCell().append(label);

  const status = document.createElement('select');
  status.className = 'tech-order-status';
  status.setAttribute('aria-label', `Статус Keystone-3D заказа ${order.number}`);
  for (const [value, text] of Object.entries(TECH_STATUSES)) status.add(new Option(text, value));
  status.value = order.work.status;
  status.onchange = async () => {
    selectOrder(order.id);
    status.disabled = true;
    try {
      const work = await techJson(techOrder(order.id) + '/status', 'PUT', {
        status: status.value, revision: order.work.revision,
      });
      order.work = work;
      const current = queue?.find((entry) => entry.order.id === order.id);
      if (current && current.order.work.revision <= work.revision) {
        current.order.work = work;
        current.row.querySelector('select').value = work.status;
        applyQueue();
      }
      message('Статус сохранён');
    } catch (error) {
      status.value = order.work.status;
      handleError(error);
    } finally { status.disabled = false; }
  };
  row.insertCell().append(allowed('orderStatus') ? status : node('span', TECH_STATUSES[order.work.status]));
  const source = row.insertCell();
  source.hidden = !allowed('orderFiles');
  if (!source.hidden) source.append(node('div', '…', 'tech-ekkd-cell'));
  const actions = node('div', null, 'tech-action-buttons');
  if (order.work.bazis && allowed('orderModel')) {
    const download = node('a', 'Модель Базиса');
    techDownloadLink(download, techOrder(order.id) + '/bazis', order.work.bazis.name, (text) => message(text, true));
    actions.append(compactAction(download, 'Базис'));
  }
  row.insertCell().append(actions);
  if (!source.hidden) fileObserver.observe(row);
  return row;
}

function resetPreview(text = 'Выберите файл заказа.') {
  previewRequest?.abort();
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  $('techPreviewContent').textContent = text;
}

async function showEkkd(text, preview, id, file, signal) {
  const [{ ekkdScenes, parseEkkd }, { moduleFootprint }] = await Promise.all([
    import('./ekkd.js?v=20261210c'), import('./model.js?v=20261208a'),
  ]);
  if (signal.aborted) return;
  const scenes = ekkdScenes(text);
  const variant = document.createElement('select');
  variant.setAttribute('aria-label', 'Вариант сцены eKKD');
  for (const scene of scenes) {
    variant.add(new Option(scene.index ? 'Дополнительная сцена' : 'Основная сцена', scene.index));
  }
  variant.value = String(scenes.find((scene) => scene.modules)?.index ?? 0);
  variant.hidden = scenes.length < 2;
  const actions = node('div', null, 'tech-action-buttons');
  const plan = node('div');
  preview.append(variant, actions, plan);
  function draw() {
    const scene = variant.value;
    const { room, modules } = parseEkkd(text, { withModules: true, sceneIndex: Number(scene) });
    const fields = { file: file.id, scene };
    actions.hidden = !allowed('orderScene');
    if (!actions.hidden) actions.replaceChildren(sceneLink('Только помещение', id, { ...fields, import: 'room' }),
      sceneLink('Помещение и габариты', id, { ...fields, import: 'modules' }));
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const floor = room.planFloor;
    const pad = 150;
    svg.setAttribute('viewBox', `${-pad} ${-pad} ${room.length + pad * 2} ${room.depth + pad * 2}`);
    svg.setAttribute('class', 'tech-floor-preview');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'План помещения из eKKD');
    for (const [poly, color] of [[floor, '#eff3f2'], ...modules.map((m) => [moduleFootprint(m), '#66b6ac'])]) {
      const shape = document.createElementNS(ns, 'polygon');
      shape.setAttribute('points', poly.map(({ x, z }) => `${x},${z}`).join(' '));
      shape.setAttribute('fill', color);
      shape.setAttribute('stroke', '#416c63');
      shape.setAttribute('stroke-width', '2');
      shape.setAttribute('vector-effect', 'non-scaling-stroke');
      svg.append(shape);
    }
    plan.replaceChildren(svg, node('p', `${room.length} × ${room.depth} мм, высота ${room.height} мм · модулей: ${modules.length}`));
  }
  draw();
  variant.onchange = () => {
    try { draw(); }
    catch (error) { actions.replaceChildren(); plan.textContent = error.message; }
  };
}

async function selectFile(id, file, button) {
  fileId = file.id;
  history.replaceState(null, '', filesLink(id, fileId));
  for (const option of $('techOrderFiles').querySelectorAll('button[data-file]')) {
    option.setAttribute('aria-pressed', String(option === button));
  }
  resetPreview('');
  const preview = $('techPreviewContent');
  const path = techOrder(id) + '/files/' + encodeURIComponent(file.id);
  const actions = node('div', null, 'tech-action-buttons');
  const download = node('a', 'Скачать', 'tech-button');
  techDownloadLink(download, path, file.name, (text) => message(text, true));
  actions.append(download);
  if (file.canOpen && allowed('orderOpenFile')) {
    const open = node('button', 'Открыть');
    open.type = 'button';
    open.title = 'Открыть временную копию в программе Windows по умолчанию';
    const feedback = node('span');
    feedback.setAttribute('role', 'status');
    open.onclick = async () => {
      open.disabled = true;
      feedback.textContent = 'Открытие файла…';
      try {
        await techJson(path + '/open', 'POST');
        feedback.textContent = 'Файл передан программе Windows.';
      } catch (error) {
        feedback.textContent = error.message;
      } finally { open.disabled = false; }
    };
    actions.append(open, feedback);
  }
  preview.append(node('p', file.name, 'tech-preview-file'), actions);
  const ext = file.name.split('.').at(-1).toLowerCase();
  const mime = ext === 'pdf' ? 'application/pdf' : imageTypes[ext];
  if (!mime && !textTypes.has(ext) && ext !== 'ekkd') {
    preview.append(node('p', 'Предпросмотр для этого формата недоступен.'));
    return;
  }
  const limit = (mime ? 64 : 8) * 1024 * 1024;
  if (file.size > limit) {
    preview.append(node('p', 'Файл слишком большой для предпросмотра.'));
    return;
  }
  const loadingText = node('p', 'Загрузка предпросмотра…');
  preview.append(loadingText);
  const { signal } = previewRequest = new AbortController();
  try {
    const response = await techRequest(path, { signal });
    const blob = await response.blob();
    if (signal.aborted) return;
    if (blob.size > limit) {
      loadingText.textContent = 'Файл слишком большой для предпросмотра.';
      return;
    }
    if (mime) {
      previewUrl = URL.createObjectURL(new Blob([blob], { type: mime }));
      const media = ext === 'pdf' ? node('iframe', null, 'tech-preview-frame') : node('img', null, 'tech-preview-image');
      if (ext === 'pdf') media.title = file.name;
      else media.alt = file.name;
      media.src = previewUrl;
      preview.append(media);
    } else {
      const contents = await blob.text();
      if (signal.aborted) return;
      if (ext === 'ekkd') await showEkkd(contents, preview, id, file, signal);
      else preview.append(node('pre', contents, 'tech-preview-text'));
    }
    loadingText.remove();
  } catch (error) {
    if (signal.aborted) return;
    loadingText.textContent = error.message;
    if ([401, 403].includes(error.status)) handleError(error);
  }
}


function folderTree(target, details, group, title, selectedFile, openFolders) {
  const root = { folders: new Map(), files: [] };
  function folderAt(parts) {
    let current = root;
    for (const part of parts) {
      if (!current.folders.has(part)) current.folders.set(part, { folders: new Map(), files: [] });
      current = current.folders.get(part);
    }
    return current;
  }
  for (const folder of details.uploadFolders ?? []) {
    if (folder.group === group && folder.path) folderAt(folder.path.split('/'));
  }
  for (const file of details.files) {
    if (file.group === group) folderAt((file.relativePath || file.name).split(/[\\/]/).slice(0, -1)).files.push(file);
  }

  let selected;
  function branch(label, data, path = '') {
    const detailsNode = node('details');
    detailsNode.dataset.folder = group + '/' + path;
    detailsNode.open = !path || openFolders.has(detailsNode.dataset.folder);
    detailsNode.append(node('summary', label));
    const list = node('ul', null, 'tech-order-files');
    detailsNode.append(list);
    for (const [name, folder] of [...data.folders].sort(([a], [b]) => byName(a, b))) {
      const row = node('li');
      const nested = branch(name, folder, path ? path + '/' + name : name);
      row.append(nested);
      list.append(row);
    }
    for (const file of [...data.files].sort((a, b) => byName(a.name, b.name))) {
      const button = node('button', file.name);
      button.type = 'button';
      button.dataset.file = file.id;
      button.title = file.relativePath || file.name;
      button.setAttribute('aria-pressed', 'false');
      button.onclick = () => selectFile(orderId, file, button);
      const li = node('li');
      li.append(button);
      list.append(li);
      if (file.id === selectedFile) selected = { file, button };
    }
    if (!list.childElementCount) list.append(node('li', !path && details.fileErrors?.includes(group)
      ? 'Папка временно недоступна.' : 'Файлов нет.'));
    return detailsNode;
  }

  target.append(branch(title, root));
  if (selected) {
    let parent = selected.button.parentElement;
    while (parent && parent !== target) {
      if (parent.tagName === 'DETAILS') parent.open = true;
      parent = parent.parentElement;
    }
  }
  return selected;
}

const groups = [['scan', 'Сканфайлы'], ['incoming', 'Входящие файлы']];
const uploadValue = ({ group, path }) => group + '/' + path;

async function loadFiles() {
  const reload = $('techReloadFiles');
  if (reload.disabled) return;
  reload.disabled = true;
  const target = $('techOrderFiles');
  const openFolders = new Set([...target.querySelectorAll('details[open]')].map((item) => item.dataset.folder));
  const folder = $('techUploadFolder');
  const currentFolder = folder.value;
  message('Загрузка файлов…');
  try {
    const details = await techJson(techOrder(orderId) + '?folders=1');
    $('techFilesTitle').textContent = 'Файлы заказа ' + details.order.number;
    $('techBackToOrders').href = filesLink(orderId, null, false);
    target.replaceChildren();
    let selected;
    for (const [group, label] of groups) {
      const match = folderTree(target, details, group, label, fileId, openFolders);
      if (match) selected = match;
    }
    if (selected) selectFile(orderId, selected.file, selected.button);
    else resetPreview(fileId ? 'Файл больше не доступен.' : undefined);
    folder.replaceChildren();
    const available = details.uploadFolders ?? [];
    for (const entry of available) {
      const title = groups.find(([group]) => group === entry.group)[1];
      folder.add(new Option(entry.path ? title + ' / ' + entry.path : title, uploadValue(entry)));
    }
    if (available.some((entry) => uploadValue(entry) === currentFolder)) folder.value = currentFolder;
    $('techUpload').hidden = !allowed('orderUpload') || !folder.options.length;
    message('');
  } catch (error) { handleError(error); }
  finally { reload.disabled = false; }
}

async function uploadFiles() {
  const input = $('techUploadInput');
  const folder = $('techUploadFolder');
  const add = $('techAddFiles');
  const [group, ...segments] = folder.value.split('/');
  const path = segments.join('/');
  const files = [...input.files];
  if (!files.length) return;
  folder.disabled = add.disabled = $('techReloadFiles').disabled = true;
  let uploaded = 0;
  const errors = [];
  try {
    for (const file of files) {
      message('Загрузка: ' + file.name);
      try {
        const query = new URLSearchParams({ group, path, name: file.name });
        await techRequest(techOrder(orderId) + '/files?' + query, {
          method: 'PUT', body: file, headers: { 'Content-Type': 'application/octet-stream' },
        });
        uploaded++;
      } catch (error) {
        if ([401, 403].includes(error.status)) { handleError(error); return; }
        errors.push(file.name + ' — ' + error.message);
      }
    }
  } finally {
    input.value = '';
    folder.disabled = add.disabled = $('techReloadFiles').disabled = false;
  }
  if (uploaded) await loadFiles();
  message([uploaded ? 'Добавлено файлов: ' + uploaded : '', ...errors].filter(Boolean).join('\n'), !!errors.length);
}

function selectOrder(id) {
  if (orderId !== id) closeSceneMenu();
  orderId = id;
  filesTrigger.disabled = sceneTrigger.disabled = !id;
  const href = filesLink(id, null, false);
  if (location.href !== new URL(href, location.href).href) history.replaceState(null, '', href);
  for (const row of $('techOrders').rows) {
    const selected = row.dataset.order === id;
    row.classList.toggle('active', selected);
    row.querySelector('button').setAttribute('aria-pressed', String(selected));
  }
}

function applyQueue(resetScroll = false) {
  closeSceneMenu();
  const search = normalizedNumber($('techOrderFilter').value);
  const status = $('techStatusFilter').value;
  const sort = $('techOrderSort').value;
  $('techResetFilters').disabled = !($('techOrderFilter').value || status || sort);
  if (!queue) return;
  const sorted = [...queue];
  if (sort) {
    const [field, direction] = sort.split('-');
    const sign = direction === 'desc' ? -1 : 1;
    sorted.sort(({ order: a }, { order: b }) => {
      const number = byName(a.number, b.number);
      if (field === 'number') return number * sign;
      const state = statusOrder.indexOf(a.work.status) - statusOrder.indexOf(b.work.status);
      return state * sign || number;
    });
  }
  const body = $('techOrders');
  if (sorted.some(({ row }, i) => body.rows[i] !== row)) body.append(...sorted.map(({ row }) => row));
  const visible = [];
  for (const { order, row } of sorted) {
    const matchesNumber = !search || [order.number, order.kdNumber].some((value) => normalizedNumber(value).includes(search));
    row.hidden = !matchesNumber || (!!status && order.work.status !== status);
    if (!row.hidden) visible.push(order.id);
  }
  const count = visible.length;
  $('techOrderCount').textContent = count === queue.length
    ? (count ? `Заказов: ${count}` : 'Заказов в обработке нет')
    : (count ? `Показано ${count} из ${queue.length}` : 'По фильтрам заказы не найдены');
  selectOrder(visible.includes(orderId) ? orderId : null);
  if (resetScroll) body.closest('.tech-table').scrollTop = 0;
}

const pendingRows = new Set();
const fileRequests = new WeakMap();
let checkingRows = 0;
const fileObserver = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting) pendingRows.add(target);
    else pendingRows.delete(target);
  }
  checkVisibleRows();
});

function checkVisibleRows() {
  while (checkingRows < 3 && pendingRows.size) {
    const row = pendingRows.values().next().value;
    pendingRows.delete(row);
    if (!row.isConnected || row.hidden) continue;
    fileObserver.unobserve(row);
    checkingRows++;
    ensureEkkdLinks(row).finally(() => {
      checkingRows--;
      checkVisibleRows();
    });
  }
}

function ensureEkkdLinks(row) {
  if (!fileRequests.has(row)) fileRequests.set(row, loadEkkdLinks(row));
  return fileRequests.get(row);
}

async function loadEkkdLinks(row) {
  const { order: id } = row.dataset;
  const cell = row.querySelector('.tech-ekkd-cell');
  try {
    const details = await techJson(techOrder(id));
    if (!row.isConnected) return;
    const files = details.files.filter((file) => /\.ekkd$/i.test(file.name))
      .sort((a, b) => byName(a.relativePath || a.name, b.relativePath || b.name));
    cell.replaceChildren();
    if (!files.length) {
      cell.textContent = details.fileErrors?.length ? 'Часть папок недоступна' : 'Нет eKKD';
      return;
    }
    const link = node('a');
    cell.append(link);
    function useFile(file) {
      link.href = filesLink(id, file.id);
      link.textContent = file.name;
      link.title = file.relativePath || file.name;
      row.dataset.file = file.id;
    }
    useFile(files[0]);
    if (files.length > 1) {
      const chooser = document.createElement('select');
      chooser.setAttribute('aria-label', 'Файл eKKD заказа ' + details.order.number);
      files.forEach((file, index) => chooser.add(new Option(file.relativePath || file.name, index)));
      chooser.onchange = () => {
        closeSceneMenu();
        useFile(files[Number(chooser.value)]);
        selectOrder(id);
      };
      cell.append(chooser);
    }
  } catch (error) {
    if (!row.isConnected) return;
    cell.textContent = error.message;
    if ([401, 403].includes(error.status)) handleError(error);
  }
}

async function load() {
  if (loading) return;
  loading = $('techReload').disabled = true;
  const table = $('techOrderTable'), indicator = $('techQueueLoading');
  indicator.classList.toggle('initial', !queue);
  indicator.hidden = false;
  table.setAttribute('aria-busy', 'true');
  message('');
  try {
    const orders = new Map();
    let offset = 0;
    while (offset != null) {
      const page = await techJson('orders?offset=' + offset);
      page.items.forEach((order) => orders.set(order.id, order));
      if (page.nextOffset != null && page.nextOffset <= offset) throw new Error('Сервис вернул неверную страницу');
      offset = page.nextOffset;
    }
    const sameOrder = orders.has(orderId);
    const ordersByNumber = [...orders.values()].filter((order) => order.number === orderId);
    const matchingId = ordersByNumber.length === 1 ? ordersByNumber[0].id : null;
    if (!sameOrder) orderId = matchingId;
    fileObserver.disconnect();
    pendingRows.clear();
    $('techOrders').replaceChildren();
    queue = [...orders.values()].map((order) => ({ order, row: renderOrder(order) }));
    applyQueue();
    table.hidden = false;
    $('techOrders').querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  } catch (error) { handleError(error); }
  finally {
    indicator.hidden = true;
    table.removeAttribute('aria-busy');
    loading = $('techReload').disabled = false;
  }
}

function bindSplitter() {
  const columns = $('techColumns');
  const splitter = $('techColumnSplitter');
  const orders = $('techOrderPane');
  const storageKey = 'ks3d-tech-file-tree-share';
  const minWidth = 230;
  const availableWidth = () => columns.clientWidth - splitter.offsetWidth;
  let share = 0.4;
  try {
    const saved = Number(localStorage.getItem(storageKey));
    if (saved > 0 && saved < 1) share = saved;
  } catch (_) { /* storage unavailable */ }

  function resize(requestedWidth) {
    const width = availableWidth();
    if (splitter.offsetWidth === 0 || width < minWidth * 2) return;
    const maximum = width - minWidth;
    const next = Math.max(minWidth, Math.min(requestedWidth, maximum));
    share = next / width;
    columns.style.setProperty('--orders', share + 'fr');
    columns.style.setProperty('--preview', (1 - share) + 'fr');
    splitter.setAttribute('aria-valuemin', String(Math.round(100 * minWidth / width)));
    splitter.setAttribute('aria-valuemax', String(Math.round(100 * maximum / width)));
    splitter.setAttribute('aria-valuenow', String(Math.round(100 * share)));
  }
  function persist() {
    try { localStorage.setItem(storageKey, String(share)); } catch (_) { /* storage unavailable */ }
  }
  resize(share * availableWidth());
  new ResizeObserver(() => resize(share * availableWidth())).observe(columns);
  let start;
  splitter.onpointerdown = (event) => {
    if (event.button !== 0) return;
    start = { x: event.clientX, width: orders.getBoundingClientRect().width };
    splitter.setPointerCapture(event.pointerId);
    columns.classList.add('resizing');
  };
  splitter.onpointermove = (event) => { if (start) resize(start.width + event.clientX - start.x); };
  splitter.onlostpointercapture = () => { start = null; columns.classList.remove('resizing'); persist(); };
  splitter.onkeydown = (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    resize(orders.getBoundingClientRect().width + (event.key === 'ArrowLeft' ? -20 : 20));
    persist();
  };
}

$('techReload').onclick = load;
filesTrigger.onclick = () => {
  if (orderId) location.assign(filesLink(orderId));
};
sceneTrigger.onclick = async () => {
  const entry = queue?.find(({ order }) => order.id === orderId);
  if (!entry || sceneTrigger.hasAttribute('aria-busy')) return;
  const { row, order } = entry;
  if (allowed('orderFiles') && !sceneMenu.matches(':popover-open')) {
    sceneTrigger.setAttribute('aria-busy', 'true');
    try { await ensureEkkdLinks(row); }
    finally { sceneTrigger.removeAttribute('aria-busy'); }
  }
  if (row.isConnected && orderId === order.id) toggleSceneMenu(sceneTrigger, order, row.dataset.file);
};
sceneMenu.addEventListener('toggle', () => {
  if (!sceneMenu.matches(':popover-open')) closeSceneMenu();
});
sceneMenu.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  const trigger = sceneMenuTrigger;
  closeSceneMenu();
  trigger?.focus({ preventScroll: true });
});
window.addEventListener('resize', closeSceneMenu);
$('techQueueFilters').onsubmit = (event) => event.preventDefault();
$('techQueueFilters').oninput = () => applyQueue(true);
$('techQueueFilters').onreset = (event) => {
  event.preventDefault();
  for (const id of ['techOrderFilter', 'techStatusFilter', 'techOrderSort']) $(id).value = '';
  applyQueue(true);
};
for (const [value, label] of Object.entries(TECH_STATUSES)) $('techStatusFilter').add(new Option(label, value));
$('techReloadFiles').onclick = loadFiles;
$('techUpload').onsubmit = (event) => event.preventDefault();
$('techAddFiles').onclick = () => $('techUploadInput').click();
$('techUploadInput').onchange = uploadFiles;
try {
  const user = await getSession();
  if (!canAccessOrders(user)) location.replace(homePage(user));
  else if (showFiles && !hasPermission(user, 'orderFiles')) location.replace(filesLink(orderId, null, false));
  else {
    bindAuthChrome(user);
    $('techSceneLink').hidden = !hasPermission(user, 'constructor');
    $('techQueue').hidden = showFiles;
    $('techFilesView').hidden = !showFiles;
    $('techNotice').hidden = !user.preview;
    if (user.preview) $('techNotice').textContent = user.publicPreview
      ? 'Здесь показаны вымышленные заказы. Сцены, модели и статусы сохраняются в этом браузере.'
      : 'Проверочная очередь из выбранных заказов УПП. Рабочие статусы сохраняются в Keystone-3D.';
    if (showFiles) {
      bindSplitter();
      await loadFiles();
    } else await load();
  }
} catch (error) { handleError(error); }
