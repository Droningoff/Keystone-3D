import { techDownloadLink, techJson, techOrder, TECH_STATUSES } from './techApi.js?v=20261207d';
import { getSession, bindAuthChrome, canAccessOrders } from './auth.js?v=20261207d';

const $ = (id) => document.getElementById(id);
let nextOffset = null;
let loading = false;

function message(text, error = false) {
  $('techMessage').textContent = text;
  $('techMessage').classList.toggle('error', error);
}

function renderOrder(order) {
  const row = $('techOrders').insertRow();
  const link = document.createElement('a');
  link.href = `index.html?order=${encodeURIComponent(order.id)}`;
  link.textContent = order.number;
  row.insertCell().append(link);
  row.insertCell().textContent = order.kdNumber || '—';
  row.insertCell().textContent = order.date?.slice(0, 10) || '—';
  row.insertCell().textContent = order.work.sceneRevision ? `Версия ${order.work.sceneRevision}` : '—';
  const bazis = row.insertCell();
  if (order.work.bazis) {
    const model = document.createElement('a');
    techDownloadLink(model, techOrder(order.id) + '/bazis', order.work.bazis.name, (text) => message(text, true));
    model.textContent = order.work.bazis.sceneRevision === order.work.sceneRevision ? 'Скачать .b3d' : 'Предыдущая .b3d';
    bazis.append(model);
  } else bazis.textContent = '—';
  const select = document.createElement('select');
  select.setAttribute('aria-label', `Статус Keystone-3D заказа ${order.number}`);
  for (const [value, text] of Object.entries(TECH_STATUSES)) select.add(new Option(text, value));
  select.value = order.work.status;
  select.onchange = async () => {
    select.disabled = true;
    try {
      order.work = await techJson(techOrder(order.id) + '/status', 'PUT', {
        status: select.value, revision: order.work.revision,
      });
      message('Статус сохранён');
    } catch (error) {
      select.value = order.work.status;
      message(error.message, true);
    } finally { select.disabled = false; }
  };
  row.insertCell().append(select);
}

async function load(reset) {
  if (loading) return;
  loading = true;
  $('techReload').disabled = $('techMore').disabled = true;
  message('Загрузка заказов…');
  try {
    const data = await techJson('orders?offset=' + (reset ? 0 : nextOffset));
    if (reset) $('techOrders').replaceChildren();
    data.items.forEach(renderOrder);
    nextOffset = data.nextOffset;
    $('techMore').hidden = nextOffset === null;
    message($('techOrders').rows.length ? '' : 'Заказов в обработке нет');
  } catch (error) {
    message(error.message, true);
    if (error.status === 401 || error.status === 403) location.replace('index.html');
  } finally {
    loading = false;
    $('techReload').disabled = $('techMore').disabled = false;
  }
}

function showQueue(user) {
  bindAuthChrome(user);
  $('techSceneLink').hidden = user.role !== 'admin';
  $('techQueue').hidden = false;
  $('techNotice').hidden = !user.preview;
  if (user.preview) $('techNotice').textContent = user.publicPreview
    ? 'Здесь показаны вымышленные заказы. Сцены, модели и статусы сохраняются в этом браузере.'
    : 'Проверочная очередь из выбранных заказов УПП. Рабочие статусы сохраняются в Keystone-3D.';
  return load(true);
}

$('techReload').onclick = () => load(true);
$('techMore').onclick = () => load(false);

try {
  const user = await getSession();
  if (canAccessOrders(user)) await showQueue(user);
  else location.replace('index.html');
} catch (error) { message(error.message, true); }
