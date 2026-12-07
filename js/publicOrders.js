import { failPreview, previewSession } from './publicPreview.js?v=20261207d';

const orders = [
  { id: 'demo-1', number: 'ДЕМО-001', kdNumber: 'Прямая кухня', scene: 'straight' },
  { id: 'demo-2', number: 'ДЕМО-002', kdNumber: 'Кухня с выступом', scene: 'corner' },
];
const workDefaults = () => ({ status: 'new', revision: 0, sceneRevision: 0, project: null, bazis: null });
const asJson = (value) => Response.json(value);

function documentFor({ scene }) {
  const points = scene === 'straight' ? ['0 0', '4 0', '4 3.5', '0 3.5']
    : ['0 0', '4.2 0', '4.2 2.4', '3.55 2.4', '3.55 3.2', '0 3.5'];
  const modules = [
    ['Тумба', 4, 600, 870, 560, '0.5 0 0.28', '0 1 0 0'],
    ['Верхний шкаф', 6, 800, 720, 300, '1.2 1.45 0.15', '0 1 0 0'],
    scene === 'straight' ? ['Пенал', 5, 600, 2170, 560, '2.1 0 0.28', '0 1 0 0']
      : ['Пенал', 5, 600, 2170, 560, '3.92 0 1.1', '0 -1 0 1.57079633'],
  ];
  return `<Scene><Room><RoomHeight>2.7</RoomHeight><RoomTck>0.14</RoomTck>
    <Points>${points.map((point) => `<point>${point}</point>`).join('')}</Points></Room>
    <DW><Door><WallInd>2</WallInd><K>0.35</K><W>0.8</W><H>2.1</H></Door></DW>
    <Objects>${modules.map(([name, type, w, h, d, pos, rotation]) => `<KITCHENITEM><ITEMNAME>${name}</ITEMNAME>
      <ObjectType>${type}</ObjectType><WIDTH>${w}</WIDTH><HEIGHT>${h}</HEIGHT><DEPTH>${d}</DEPTH>
      <translation>${pos}</translation><rotation>${rotation}</rotation></KITCHENITEM>`).join('')}</Objects></Scene>`;
}

function workFor(id, update) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('keystone-pages-demo', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('orders');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('orders', update ? 'readwrite' : 'readonly');
      const store = tx.objectStore('orders');
      const read = store.get(id);
      let work;
      let error;
      read.onsuccess = () => {
        work = read.result || workDefaults();
        if (update) {
          try { work = update(work); store.put(work, id); }
          catch (e) { error = e; tx.abort(); }
        }
      };
      tx.oncomplete = () => { db.close(); resolve(work); };
      tx.onabort = tx.onerror = () => { db.close(); reject(error || tx.error); };
    };
  });
}

function summary({ project, model, ...work }) { return work; }

export async function previewTech(path, options) {
  await previewSession('admin', 'tech');
  const [resource, id, operation, file] = path.split('?')[0].split('/').map(decodeURIComponent);
  const method = options.method || 'GET';
  if (resource !== 'orders') failPreview(404, 'Запрос не найден');
  if (!id && method === 'GET') return asJson({
    items: await Promise.all(orders.map(async (order) => ({
      ...order, work: summary(await workFor(order.id)),
    }))),
    nextOffset: null,
  });
  const order = orders.find((candidate) => candidate.id === id);
  if (!order) failPreview(404, 'Заказ не найден');
  if (method === 'GET') {
    if (operation === 'files' && file === 'room') {
      return new Response(documentFor(order), { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
    }
    const work = await workFor(id);
    if (!operation) {
      const name = `${order.number}.ekkd`;
      return asJson({ order, files: [{ id: 'room', group: 'scan', name }], work: { ...summary(work), project: work.project } });
    }
    if (operation === 'bazis' && work.model) return new Response(work.model);
  }
  if (method !== 'PUT' || !['scene', 'status', 'bazis'].includes(operation)) failPreview(404, 'Запрос не найден');
  const body = operation === 'bazis' ? null : JSON.parse(options.body);
  const revision = body?.revision ?? Number(options.headers?.['X-Order-Revision']);
  const result = await workFor(id, (work) => {
    if (work.revision !== revision) failPreview(409, 'Заказ уже изменился. Откройте свежую версию.');
    if (operation === 'scene') {
      if (JSON.stringify(body.project) === JSON.stringify(work.project)) return work;
      return { ...work, project: body.project, sceneRevision: work.sceneRevision + 1,
        status: work.status === 'deferred' ? 'deferred' : 'working', revision: work.revision + 1 };
    }
    if (operation === 'status') {
      if (!['new', 'working', 'deferred', 'done'].includes(body.status)) failPreview(400, 'Неизвестный статус');
      if (body.status === 'done' && (!work.project || work.bazis?.sceneRevision !== work.sceneRevision)) {
        failPreview(409, 'Сохраните сцену и прикрепите модель .b3d для этой версии');
      }
      return { ...work, status: body.status, revision: work.revision + 1 };
    }
    if (!work.project) failPreview(409, 'Сначала сохраните сцену');
    const name = decodeURIComponent(options.headers?.['X-File-Name'] || '');
    const model = options.body;
    if (!/\.b3d$/i.test(name) || !model?.size || model.size > 100 * 1024 * 1024) {
      failPreview(400, 'Выберите файл .b3d размером до 100 МБ');
    }
    return { ...work, model, bazis: { name, size: model.size, sceneRevision: work.sceneRevision }, revision: work.revision + 1 };
  });
  return asJson(summary(result));
}
