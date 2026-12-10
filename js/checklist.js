import { getSession, bindAuthChrome, hasPermission, homePage } from './auth.js?v=20261208';
import { techJson, techOrder, techRequest } from './techApi.js?v=20261207e';

const $ = (id) => document.getElementById('checklist' + id);
const order = new URLSearchParams(location.search).get('order');
const path = techOrder(order) + '/checklist';
const draftPath = path + '/draft';
const sheet = $('Sheet');
let model, payload, receipt;
let draftRevision = 0, selected = 0;
let dirty = false, busy = false, stale = false, canSend = false, hasDraft = false;
let timer, calculation, appliedChanges;
let draftTimer, draftWrite, savingDraft;
let backupKey, backupContents, draftConflict = false;
let sourceType, checkingSource = false;
const sourceValues = new Map();
const invalidFields = new Set();
const visibleCells = new Map();

function message(text, error = false) {
  $('Status').textContent = text;
  $('Status').classList.toggle('error', error);
}

function report(error) {
  if (error.status === 401) location.replace('index.html');
  else message(error.message, true);
}

function controls() {
  $('Type').disabled = busy || stale || payload?.pending || Boolean(model?.latest);
  $('Reload').disabled = busy;
  $('Draft').disabled = busy || payload?.pending || invalidFields.size > 0 || (stale && !dirty);
  $('Send').disabled = busy || draftConflict || !model?.sections.length || (stale && !payload?.pending) || invalidFields.size > 0;
  $('Prev').disabled = selected === 0;
  $('Next').disabled = selected >= (model?.sections.length ?? 0) - 1;
  for (const { input } of visibleCells.values()) if (input) input.disabled = busy || stale || !!payload?.pending;
  const source = $('Document');
  const savedDocument = receipt ?? model?.latest;
  const isDraft = dirty || hasDraft || draftConflict || payload?.pending;
  const sourceText = isDraft ? 'Открыт черновик Keystone'
    : savedDocument ? 'Открыта версия из 1С · № ' + savedDocument.number
    : 'Новый чек-лист · в 1С документа пока нет';
  source.hidden = !model;
  if (model && source.textContent !== sourceText) source.textContent = sourceText;
  const warning = $('Warning');
  const differs = payload && (payload.typeId !== sourceType
    || payload.changes.some(({ id, value }) => sourceValues.get(id) !== value));
  const warnings = [];
  if (stale) warnings.push('Версия чек-листа в 1С изменилась. Проверьте актуальные данные перед отправкой.');
  else if (differs) warnings.push('Черновик отличается от данных в 1С.');
  if (draftConflict) warnings.push('Есть другая версия черновика Keystone. Чтобы заменить её текущими правками, нажмите «Сохранить черновик».');
  const text = warnings.join(' ');
  warning.hidden = !text;
  if (warning.textContent !== text) warning.textContent = text;
}

function address(typeId) {
  return typeId ? path + '?' + new URLSearchParams({ typeId }) : path;
}

function checklistRequestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function newPayload(data) {
  return {
    revision: data.revision,
    documentId: data.latest?.id ?? null,
    typeId: data.typeId,
    requestId: checklistRequestId(),
    changes: [],
    pending: false,
  };
}

function rememberSource(data) {
  sourceValues.clear();
  for (const { cells } of data.sections) {
    for (const cell of cells) if (cell.id) sourceValues.set(cell.id, cell.value);
  }
}

async function checkSource() {
  if (!payload || (!hasDraft && !dirty) || busy || stale || checkingSource || document.hidden) return;
  const current = payload;
  checkingSource = true;
  try {
    const data = await techJson(path);
    if (busy || payload.revision !== current.revision || data.revision === current.revision) return;
    stopCalculation();
    stale = true;
    controls();
  } catch (error) {
    if (error.status === 401) report(error);
  } finally { checkingSource = false; }
}

const coordinates = ({ row, col }) => row + ':' + col;

function visualCells(section) {
  const rows = Array.from({ length: section.rowCount }, () => []);
  for (const cell of section.cells) {
    for (let row = cell.row; row < cell.row + cell.rowSpan; row++) rows[row - 1].push(cell);
  }
  return section.cells.map((cell) => {
    // В табличном документе 1С текст может продолжаться по свободным ячейкам строки.
    if (cell.id || cell.background || !cell.text.trim() || /^[+−-]?[\d\s.,]+$/.test(cell.text.trim())) {
      return { cell, span: cell.colSpan };
    }
    const end = cell.col + cell.colSpan;
    let stop = section.columns.length + 1;
    for (let row = cell.row; row < cell.row + cell.rowSpan; row++) {
      for (const next of rows[row - 1]) {
        if (next.col >= end) stop = Math.min(stop, next.col);
      }
    }
    return { cell, span: stop - cell.col };
  });
}

function columnWidths(section, cells) {
  const widths = section.columns.map((width) => Math.max(12, Math.min(120, (Number(width) || 3) * 5)));
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return widths;
  const font = getComputedStyle(sheet);
  for (const { cell, span } of cells) {
    const start = cell.col - 1;
    const end = start + span;
    let minimum = cell.kind === 'checkbox' ? 22 : 0;
    if (cell.id && cell.kind !== 'checkbox') minimum = 44;
    if (!cell.id && cell.text) {
      context.font = `${cell.bold ? 650 : 400} ${font.fontSize} ${font.fontFamily}`;
      const longestWord = Math.max(...cell.text.split(/\s+/).map((word) => context.measureText(word).width));
      minimum = Math.min(180, Math.ceil(longestWord) + 10);
    }
    const available = widths.slice(start, end).reduce((total, width) => total + width, 0);
    if (minimum <= available) continue;
    const increase = Math.ceil((minimum - available) / span);
    for (let column = start; column < end; column++) widths[column] += increase;
  }
  return widths;
}

function describeCell(section, cell) {
  if (cell.kind === 'checkbox') {
    const right = section.cells.find((other) => !other.id && other.text
      && other.row === cell.row && other.col === cell.col + cell.colSpan);
    if (right) return right.text.trim();
  }
  const label = section.cells
    .filter((other) => !other.id && other.text && other.row === cell.row && other.col < cell.col)
    .at(-1)?.text;
  return label || cell.id;
}

function paintCell(cell, element, input) {
  const color = cell.background;
  if (Array.isArray(color) && color.length === 3 && color.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    element.style.backgroundColor = 'rgb(' + color.join(',') + ')';
  } else element.style.removeProperty('background-color');
  if (!input) element.textContent = cell.text;
  else if (input !== document.activeElement) {
    if (cell.kind === 'checkbox') input.checked = cell.value === true;
    else input.value = cell.value ?? '';
  }
}

function renderSection() {
  const section = model.sections[selected];
  const navigation = [...$('Sections').children];
  navigation.forEach((button, index) => {
    if (index === selected) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });
  $('SectionTitle').textContent = section ? section.title : 'Для этого вида нет разделов';
  sheet.replaceChildren();
  visibleCells.clear();
  if (section) {
    const pending = appliedChanges === payload.changes
      ? new Map() : new Map(payload.changes.map(({ id, value }) => [id, value]));
    const cells = visualCells(section);
    const widths = columnWidths(section, cells);
    sheet.style.gridTemplateColumns = widths.map((width) => 'minmax(' + width + 'px, ' + width + 'fr)').join(' ');
    sheet.style.minWidth = widths.reduce((total, width) => total + width, 20) + 'px';
    sheet.style.gridTemplateRows = 'repeat(' + section.rowCount + ', minmax(25px, auto))';
    const fragment = document.createDocumentFragment();
    for (const { cell, span } of cells) {
      const element = document.createElement('div');
      element.className = 'checklist-cell';
      element.style.gridArea = cell.row + ' / ' + cell.col + ' / span ' + cell.rowSpan + ' / span ' + span;
      if (cell.bold) element.style.fontWeight = '650';
      let input;
      if (cell.id) {
        input = document.createElement('input');
        input.type = cell.kind === 'checkbox' ? 'checkbox' : 'text';
        input.maxLength = cell.kind === 'number' ? 18 : 4000;
        if (cell.kind === 'number') input.inputMode = 'decimal';
        input.setAttribute('aria-label', describeCell(section, cell));
        input.oninput = () => updateCell(cell, input);
        element.append(input);
      }
      paintCell(pending.has(cell.id) ? { ...cell, value: pending.get(cell.id) } : cell, element, input);
      visibleCells.set(coordinates(cell), { element, input });
      fragment.append(element);
    }
    sheet.append(fragment);
  }
  controls();
}

function render() {
  $('Title').textContent = 'Чек-лист по заказу ' + model.order.number;
  document.title = $('Title').textContent + ' · Keystone 3D';
  $('Back').href = 'tech.html?' + new URLSearchParams({ order });
  $('Type').replaceChildren(...model.types.map((type) => new Option(type.name, type.id)));
  $('Type').value = model.typeId;
  $('Sections').replaceChildren(...model.sections.map((section, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = index + 1;
    button.title = section.title;
    button.setAttribute('aria-label', (index + 1) + '. ' + section.title);
    button.onclick = () => showSection(index);
    return button;
  }));
  $('Editor').hidden = false;
  $('Send').hidden = !canSend;
  renderSection();
}

function showSection(index) {
  if (index < 0 || index >= model.sections.length || invalidFields.size) return;
  selected = index;
  try { sessionStorage.setItem(sectionKey(), String(index)); } catch { /* Хранилище браузера ограничено. */ }
  $('Scroll').scrollTo(0, 0);
  renderSection();
}

const sectionKey = () => `ks3d-checklist-section:${order}:${model.typeId}`;

function stopCalculation() {
  clearTimeout(timer);
  calculation?.abort();
  calculation = null;
}

function updateCell(cell, input) {
  stopCalculation();
  let value = cell.kind === 'checkbox' ? input.checked : input.value;
  if (cell.kind === 'number') {
    const raw = value.trim().replace(',', '.');
    value = Number(raw);
    if ((raw && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw)) || !Number.isFinite(value) || Math.abs(value) > 1_000_000) {
      input.setAttribute('aria-invalid', 'true');
      invalidFields.add(cell.id);
      message('Введите число в выделенной ячейке', true);
      controls();
      return;
    }
  }
  input.removeAttribute('aria-invalid');
  invalidFields.delete(cell.id);
  payload = {
    ...payload, changes: [...payload.changes.filter((change) => change.id !== cell.id), { id: cell.id, value }],
  };
  markDraftChanged();
  if (!invalidFields.size) timer = setTimeout(recalculate, 350);
}

async function recalculate() {
  stopCalculation();
  const request = new AbortController();
  calculation = request;
  try {
    const updated = await techJson(path + '/calculate', 'POST', payload, request.signal);
    if (request.signal.aborted) return;
    model = updated;
    appliedChanges = payload.changes;
    for (const cell of model.sections[selected]?.cells ?? []) {
      const visible = visibleCells.get(coordinates(cell));
      if (visible) paintCell(cell, visible.element, visible.input);
    }
  } catch (error) {
    if (!request.signal.aborted) {
      if (error.status === 409) {
        // Черновик можно сохранить и после изменения документа в УПП.
        stale = true;
        controls();
      }
      report(error);
    }
  } finally { if (calculation === request) calculation = null; }
}

function writeBackup() {
  backupContents = null;
  try {
    const contents = JSON.stringify({ revision: draftRevision, draft: payload, saving: savingDraft });
    localStorage.setItem(backupKey, contents);
    backupContents = contents;
  } catch { /* При недоступном хранилище закрытие страницы требует подтверждения. */ }
}

function clearBackup() {
  try {
    if (backupContents && localStorage.getItem(backupKey) === backupContents) localStorage.removeItem(backupKey);
  } catch { /* Хранилище браузера ограничено. */ }
  backupContents = null;
}

function sameDraft(a, b) {
  return Boolean(a && b && a.revision === b.revision && a.typeId === b.typeId
    && a.documentId === b.documentId && a.requestId === b.requestId && a.pending === b.pending
    && JSON.stringify(a.changes) === JSON.stringify(b.changes));
}

function restoreDraft(saved) {
  let backup;
  try {
    backupContents = localStorage.getItem(backupKey);
    backup = JSON.parse(backupContents);
  } catch { /* Хранилище браузера ограничено. */ }
  if (!backup?.draft) return saved.draft;
  if (sameDraft(backup.draft, saved.draft)) {
    clearBackup();
    return saved.draft;
  }
  dirty = true;
  const savedDuringClose = saved.revision === backup.revision + 1 && sameDraft(backup.saving, saved.draft);
  draftConflict = saved.revision !== backup.revision && !savedDuringClose;
  return backup.draft;
}

async function persistDraft(draft, keepalive = false) {
  while (draftWrite) await draftWrite.catch(() => {});
  const body = JSON.stringify({ revision: draftRevision, draft });
  if (keepalive && new Blob([body]).size > 60 * 1024) return;
  const current = payload;
  savingDraft = draft;
  if (dirty) writeBackup();
  draftWrite = (async () => {
    const response = await techRequest(draftPath, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body, keepalive,
    });
    const saved = await response.json();
    draftRevision = saved.revision;
    hasDraft = Boolean(saved.draft);
    if (payload === current) {
      dirty = false;
      clearBackup();
    }
  })();
  try { await draftWrite; }
  catch (error) {
    if (error.status === 409) draftConflict = true;
    throw error;
  } finally {
    draftWrite = savingDraft = null;
    if (dirty) writeBackup();
  }
}

function scheduleDraft() {
  clearTimeout(draftTimer);
  if (dirty && !draftConflict) draftTimer = setTimeout(saveAutomatically, 650);
}

function markDraftChanged() {
  dirty = true;
  writeBackup();
  message('Сохраняем черновик…');
  controls();
  scheduleDraft();
}

async function saveAutomatically() {
  if (!dirty || busy || draftWrite || draftConflict) return;
  try {
    await persistDraft(payload);
    if (dirty) scheduleDraft();
    else if (!invalidFields.size) message('Черновик сохранён');
  } catch (error) {
    if (error.status === 401 || !backupContents) report(error);
    else message('Черновик сохранён в этом браузере. Сохранение на сервере недоступно.', true);
  } finally { controls(); }
}

function decide(title, text, proceed) {
  const dialog = $('Decision');
  $('DecisionTitle').textContent = title;
  $('DecisionText').textContent = text;
  $('DecisionContinue').textContent = proceed;
  return new Promise((resolve) => {
    const finish = (choice) => {
      dialog.onsubmit = null;
      dialog.oncancel = null;
      dialog.close();
      resolve(choice);
    };
    dialog.onsubmit = (event) => {
      event.preventDefault();
      finish(event.submitter?.value ?? 'cancel');
    };
    dialog.oncancel = (event) => {
      event.preventDefault();
      finish('cancel');
    };
    dialog.showModal();
  });
}

const hasUnsavedInput = () => dirty || invalidFields.size > 0;

async function load(typeId, clearDraft = false) {
  stopCalculation();
  clearTimeout(draftTimer);
  busy = true;
  controls();
  try {
    const data = await techJson(address(typeId));
    if (draftWrite) await draftWrite.catch(() => {});
    if (clearDraft && hasDraft) await persistDraft(null);
    if (clearDraft) clearBackup();
    model = data;
    if (!typeId) sourceType = data.typeId;
    rememberSource(data);
    selected = 0;
    receipt = null;
    payload = newPayload(data);
    appliedChanges = payload.changes;
    invalidFields.clear();
    stale = dirty = draftConflict = false;
    message('');
    render();
    if (typeId && typeId !== sourceType) markDraftChanged();
  } catch (error) { report(error); }
  finally {
    if (model) $('Type').value = model.typeId;
    busy = false;
    controls();
    scheduleDraft();
  }
}

$('Prev').onclick = () => showSection(selected - 1);
$('Next').onclick = () => showSection(selected + 1);
$('Type').onchange = async () => {
  const typeId = $('Type').value;
  $('Type').value = model.typeId;
  if (typeId === model.typeId) return;
  if (hasUnsavedInput() || hasDraft) {
    const choice = await decide('Сменить вид проверки?', 'Заполненные значения текущего вида будут сброшены.', 'Сменить вид');
    if (choice !== 'continue') return;
  }
  await load(typeId, true);
};
$('Reload').onclick = async () => {
  if (hasUnsavedInput() || hasDraft || stale || payload?.pending) {
    const choice = await decide('Загрузить чек-лист из 1С?', 'Текущие правки и черновик будут заменены данными из 1С.', 'Загрузить из 1С');
    if (choice !== 'continue') return;
  }
  await load(undefined, true);
};
async function flushBeforeLeaving() {
  if (busy) {
    message('Дождитесь завершения операции перед переходом.');
    return false;
  }
  if (invalidFields.size) {
    const choice = await decide('Перейти из чек-листа?', 'Некорректное число не войдёт в черновик. Остальные правки сохранятся.', 'Перейти');
    if (choice !== 'continue') return false;
  }
  clearTimeout(draftTimer);
  busy = true;
  controls();
  try {
    if (draftWrite) await draftWrite.catch(() => {});
    if (dirty && !draftConflict) await persistDraft(payload);
  } catch (error) {
    if (!backupContents) { report(error); return false; }
  } finally { busy = false; controls(); }
  if (dirty && !backupContents) return false;
  invalidFields.clear();
  return true;
}

async function leaveChecklist(event) {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  if (!busy && !hasUnsavedInput()) return;
  event.preventDefault();
  const href = event.currentTarget.href;
  if (await flushBeforeLeaving()) location.assign(href);
}

$('Back').onclick = $('Scene').onclick = leaveChecklist;
$('Draft').onclick = async () => {
  if (draftConflict && await decide('Заменить черновик Keystone?', 'В Keystone сохранится текущая версия из этого окна.', 'Заменить') !== 'continue') return;
  clearTimeout(draftTimer);
  busy = true;
  controls();
  try {
    if (draftWrite) await draftWrite.catch(() => {});
    if (draftConflict) draftRevision = (await techJson(draftPath)).revision;
    await persistDraft(payload);
    draftConflict = false;
    message('Черновик сохранён');
  } catch (error) { report(error); }
  finally { busy = false; controls(); }
};

$('Send').onclick = async () => {
  if (busy || draftConflict || !canSend || invalidFields.size || (stale && !payload.pending)) return;
  stopCalculation();
  clearTimeout(draftTimer);
  receipt = null;
  busy = true;
  controls();
  message('Передаём чек-лист в 1С…');
  try {
    if (draftWrite) await draftWrite;
    if (!payload.pending) {
      const sending = { ...payload, pending: true };
      await persistDraft(sending);
      payload = sending;
    }
    receipt = await techJson(path, 'PUT', payload);
    await persistDraft(null);
    model = await techJson(path);
    sourceType = model.typeId;
    rememberSource(model);
    payload = newPayload(model);
    appliedChanges = payload.changes;
    selected = Math.min(selected, Math.max(0, model.sections.length - 1));
    stale = false;
    render();
    message('Чек-лист записан в 1С · № ' + receipt.number);
  } catch (error) {
    if (receipt) {
      message('Чек-лист записан в 1С · № ' + receipt.number + '. Не удалось обновить страницу проверки.', true);
    } else {
      if (error.status === 409) stale = true;
      // При отказе 400/422 сервер подтвердил, что запись по этому запросу не произошла.
      if (payload.pending && [400, 422].includes(error.status)) {
        try {
          await persistDraft({ ...payload, pending: false });
          payload.pending = false;
        } catch (draftError) { report(draftError); return; }
      }
      report(error);
    }
  } finally { busy = false; controls(); }
};

window.addEventListener('beforeunload', (event) => {
  if (!invalidFields.size && (!dirty || backupContents)) return;
  event.preventDefault();
  event.returnValue = '';
});

window.addEventListener('pagehide', () => {
  if (dirty && !busy && !draftWrite && !draftConflict) persistDraft(payload, true).catch(() => {});
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saveAutomatically();
  else checkSource();
});
window.addEventListener('focus', checkSource);

try {
  const user = await getSession();
  if (!user || !hasPermission(user, 'orders') || !hasPermission(user, 'orderChecklist')) {
    location.replace(user ? homePage(user) : 'index.html');
  } else {
    bindAuthChrome(user, { confirmLogout: flushBeforeLeaving });
    canSend = hasPermission(user, 'orderChecklistSend');
    if (!order) throw new Error('Выберите заказ в очереди техменеджера');
    backupKey = 'ks3d-checklist-draft:' + JSON.stringify([user.login, order]);
    $('Scene').href = 'index.html?' + new URLSearchParams({ order });
    $('Scene').hidden = !hasPermission(user, 'orderScene');
    const [data, saved] = await Promise.all([techJson(path), techJson(draftPath)]);
    model = data;
    sourceType = data.typeId;
    draftRevision = saved.revision;
    const restored = restoreDraft(saved);
    payload = restored ?? newPayload(data);
    hasDraft = Boolean(saved.draft);
    if (restored) {
      if (payload.fresh === true) {
        // Черновики, созданные прежней командой «Начать заново», нельзя отправлять поверх сохранённого документа.
        if (data.latest) payload.pending = false;
        delete payload.fresh;
        stale = Boolean(data.latest);
      }
      stale ||= data.revision !== payload.revision;
      if (!stale && payload.typeId !== model.typeId) {
        model = await techJson(address(payload.typeId));
        stale = model.revision !== payload.revision;
      }
      rememberSource(model);
      if (!stale && payload.changes.length) {
        try { model = await techJson(path + '/calculate', 'POST', payload); }
        catch (error) {
          stale = error.status === 409 || error.status === 422;
          if (!stale) throw error;
        }
      }
    } else rememberSource(data);
    appliedChanges = stale ? undefined : payload.changes;
    try {
      const previous = Number(sessionStorage.getItem(sectionKey()));
      if (Number.isInteger(previous) && previous > 0 && previous < model.sections.length) selected = previous;
    } catch { /* Хранилище браузера ограничено. */ }
    render();
    if (stale) message(payload.pending
      ? 'Чек-лист изменился в 1С. Можно повторить отправку для проверки её результата или загрузить актуальную версию.'
      : 'Чек-лист изменился в 1С. Черновик сохранён. Загрузите актуальную версию, чтобы продолжить.', true);
    else if (payload.pending) message('Предыдущая отправка не подтверждена. Повторите отправку, чтобы получить результат.');
    else if (restored) message('Черновик восстановлен');
    else message('');
    scheduleDraft();
    setInterval(checkSource, 45_000);
  }
} catch (error) { report(error); }
