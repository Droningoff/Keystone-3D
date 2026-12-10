/**
 * Импорт помещения из бланка eKitchen (.ekkd / XML Scene).
 * Берёт Room (контур, высота, толщина стен), DW (двери/окна) и «Короб» из Objects.
 * Координаты eKKD — метры; у нас — мм. Ось плана: X / Z (вторая координата point).
 */
import { createModule, defaultRoom, localToWorld, moduleTransition, newId, newProject, worldToLocal } from './model.js?v=20261208a';
import { newOpening, newObstacle, ensureAdvancedFields, syncSimpleAABB } from './roomGeom.js?v=20261127n';
import { DEFAULT_CORNICE_DEPTH } from './sceneParts.js?v=20261210c';

const m2mm = (v) => Math.round((+v || 0) * 1000);
const roundMm = (v) => Math.round(v * 1000) / 1000;

function xmlText(el, sel) {
  if (!el) return '';
  const n = sel ? el.querySelector(sel) : el;
  return (n?.textContent || '').trim();
}

function wallHint(dx, dz) {
  const len = Math.hypot(dx, dz) || 1;
  const nx = dz / len, nz = -dx / len;
  if (Math.abs(nx) > Math.abs(nz)) return nx > 0 ? 'right' : 'left';
  return nz > 0 ? 'front' : 'back';
}

/** Смещение проёма вдоль стены: K в метрах или доля 0..1. */
function openingOffsetMm(k, wallLenMm, widthMm) {
  const kk = +k || 0;
  const asFrac = kk >= 0 && kk <= 1.0001 && kk * wallLenMm + widthMm <= wallLenMm + 80;
  const off = asFrac ? kk * wallLenMm : kk * 1000;
  return Math.max(0, Math.round(off));
}

function parseRoomPoints(roomEl) {
  const ptsEl = [...roomEl.children].find((c) => c.tagName === 'Points');
  if (!ptsEl) return [];
  const pts = [];
  for (const p of ptsEl.children) {
    if (p.tagName !== 'point') continue;
    // контур комнаты: текст "x z"; вложенные point с атрибутами x/y — пропускаем
    if (p.hasAttribute('x')) continue;
    const parts = (p.textContent || '').trim().split(/\s+/).map(Number);
    if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) continue;
    pts.push({ x: m2mm(parts[0]), z: m2mm(parts[1]) });
  }
  // убрать дубль замыкания
  if (pts.length >= 2) {
    const a = pts[0], b = pts[pts.length - 1];
    if (Math.hypot(a.x - b.x, a.z - b.z) < 2) pts.pop();
  }
  return pts;
}

function normalizePlan(pts) {
  if (!pts.length) return pts;
  let x1 = Infinity, z1 = Infinity;
  for (const p of pts) {
    x1 = Math.min(x1, p.x);
    z1 = Math.min(z1, p.z);
  }
  return pts.map((p, i) => ({
    id: `v${i}`,
    x: Math.round(p.x - x1),
    z: Math.round(p.z - z1),
  }));
}

/** Площадь со знаком (CCW > 0 в XZ). */
function signedArea(pts) {
  let a = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    a += p.x * q.z - q.x * p.z;
  }
  return a / 2;
}

function parseDw(dwEl, plan) {
  if (!dwEl || plan.length < 3) return [];
  const n = plan.length;
  const openings = [];
  for (const node of dwEl.children) {
    const tag = node.tagName;
    if (tag !== 'Door' && tag !== 'Window') continue;
    const wi = +xmlText(node, 'WallInd');
    const k = +xmlText(node, 'K');
    const wMm = Math.max(100, m2mm(xmlText(node, 'W')));
    const hMm = Math.max(100, m2mm(xmlText(node, 'H') || (tag === 'Door' ? 2.1 : 1.4)));
    const sillMm = tag === 'Window' ? Math.max(0, m2mm(xmlText(node, 'H0'))) : 0;
    const i = ((Math.round(wi) % n) + n) % n;
    const a = plan[i], b = plan[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const offset = openingOffsetMm(k, len, wMm);
    openings.push(newOpening({
      type: tag === 'Door' ? 'door' : 'window',
      edgeIndex: i,
      wall: wallHint(b.x - a.x, b.z - a.z),
      offset,
      width: Math.round(wMm),
      sill: Math.round(sillMm),
      height: Math.round(hMm),
    }));
  }
  return openings;
}

/** Короб / вентшахта из gallery system\korob.wrl */
function parseKorobs(objectsEl, roomH) {
  if (!objectsEl) return [];
  const out = [];
  for (const item of objectsEl.querySelectorAll(':scope > Item, :scope > ADDITIONALITEM')) {
    const url = (xmlText(item, 'URL') || '').replace(/\\/g, '/').toLowerCase();
    const name = xmlText(item, 'ITEMNAME') || 'Короб';
    if (!url.includes('korob') && !/шахт|короб/i.test(name)) continue;
    const tr = (xmlText(item, 'translation') || '0 0 0').trim().split(/\s+/).map(Number);
    const sc = (xmlText(item, 'scale') || '1 1 1').trim().split(/\s+/).map(Number);
    const rotRaw = (xmlText(item, 'rotation') || '0 1 0 0').trim().split(/\s+/).map(Number);
    // VRML: axis + angle; Y-up → угол вокруг (0,1,0) ≈ наш rot
    let rotDeg = 0;
    if (rotRaw.length >= 4) {
      const [ax, ay, az, ang] = rotRaw;
      if (Math.abs(ay) >= Math.abs(ax) && Math.abs(ay) >= Math.abs(az)) {
        rotDeg = Math.round(((ang || 0) * 180) / Math.PI) * Math.sign(ay || 1);
      } else if (Math.abs(az) >= Math.abs(ax)) {
        rotDeg = Math.round(((ang || 0) * 180) / Math.PI) * Math.sign(az || 1);
      }
    }
    const w = Math.max(50, m2mm(sc[0] || 1));
    const h = Math.max(50, m2mm(sc[1] || 1));
    const d = Math.max(50, m2mm(sc[2] || 1));
    const cx = m2mm(tr[0] || 0);
    const cy = m2mm(tr[1] || 0);
    const cz = m2mm(tr[2] || 0);
    let y0 = Math.max(0, Math.round(cy - h / 2));
    let y1 = Math.min(roomH || 2700, Math.round(cy + h / 2));
    if (y1 <= y0) y1 = Math.min(roomH || 2700, y0 + h);
    out.push(newObstacle({
      name: name.trim() || 'Короб',
      x: Math.round(cx - w / 2),
      z: Math.round(cz - d / 2),
      w, d, y0, y1,
      rot: ((rotDeg % 360) + 360) % 360,
      color: 0xb0a090,
    }));
  }
  return out;
}

/**
 * @param {string} xmlTextStr
 * @returns {{ room: object, name: string, orderNum: string, meta: object }}
 */
const OUTLINE_TYPES = new Map([
  ['4', 'outline_base'], ['5', 'outline_tall'], ['6', 'outline_wall'],
]);

function readScene(xmlTextStr) {
  const doc = new DOMParser().parseFromString(xmlTextStr, 'text/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Файл не является корректным XML / eKKD');
  }
  return doc.documentElement?.tagName === 'Scene' ? doc.documentElement : doc.querySelector('Scene') || doc.documentElement;
}

function field(node, name) {
  return Array.from(node.children).find((child) => child.tagName === name)?.textContent.trim() || '';
}

function itemPose(node, ox, oz) {
  const translation = field(node, 'translation').split(/\s+/).map(Number);
  const rotation = field(node, 'rotation').split(/\s+/).map(Number);
  const [, ay, , radians] = rotation;
  if (translation.length !== 3 || !translation.every(Number.isFinite)
    || rotation.length !== 4 || !rotation.every(Number.isFinite)
    || (Math.abs(radians) > 0.00001 && Math.abs(ay) < 0.999)) return null;
  const [x, y, z] = translation;
  return { x: x * 1000 - ox, z: z * 1000 - oz, elev: roundMm(y * 1000),
    rot: roundMm(radians * Math.sign(ay) * 180 / Math.PI) };
}

function moduleSupport(node, kitchen, type, elev) {
  if (type === 'outline_wall') return {};
  const feet = node.querySelector(':scope > LEGS');
  const feetHeight = +xmlText(feet, 'HEIGHT');
  const ownSocle = field(node, 'SocleHeight');
  const model = field(node, 'SocleModelId') || xmlText(kitchen, 'SocleId');
  const legHeight = xmlText(feet, 'URL') && feetHeight > 0 ? feetHeight : 0;
  const plinth = model && model !== '0' && (legHeight || +ownSocle > 0)
    ? +(ownSocle || xmlText(kitchen, 'SocleHeight') || feetHeight) : 0;
  const height = legHeight || Math.max(0, plinth);
  // eKKD сохраняет заводские параметры опор и у секций, поставленных на другой корпус.
  if (height <= 0 || !Number.isFinite(height) || elev > height) return {};
  return { legHeight, plinth: Number.isFinite(plinth) ? Math.max(0, plinth) : 0, supportHeight: height };
}

function sceneObjects(scene) {
  return Array.from(scene.querySelectorAll(':scope > Objects > KITCHENITEM'))
    .filter((node) => OUTLINE_TYPES.has(field(node, 'ObjectType')));
}

export function ekkdScenes(xmlTextStr) {
  const root = readScene(xmlTextStr);
  return [root, ...root.querySelectorAll(':scope > Scene2')].map((scene, index) => ({
    index, modules: sceneObjects(scene).length,
  }));
}

function frontDimension(text, width, facadeWidth) {
  const expression = text.replace(/\s/g, '');
  const match = /^(Width|Fas1Width|\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)*$/i.exec(expression);
  if (!match) return NaN;
  const base = match[1].toLowerCase();
  const initial = base === 'width' ? width : base === 'fas1width' ? facadeWidth : Number(base);
  return (expression.slice(match[1].length).match(/[+-]\d+(?:\.\d+)?/g) || [])
    .reduce((sum, term) => sum + Number(term), initial);
}

function parseCornerTransition(node, width) {
  const fronts = [...node.querySelectorAll(':scope > FRONTITEMS > FRONT')];
  for (const front of fronts) {
    // ra*.wrl — профиль переходного уголка. Число в имени служит запасным вылетом.
    const url = field(front, 'URL').split(/[/\\]/).at(-1);
    const profile = /^ra[\p{L}_-]*(\d+)\.wrl$/iu.exec(url);
    if (!profile) continue;
    const facadeWidth = frontDimension(field(fronts[0], 'WIDTH'), width);
    const stripWidth = frontDimension(field(front, 'WIDTH'), width, facadeWidth);
    const nominalDepth = Number(profile[1]);
    if (!(stripWidth > 0 && stripWidth <= width && nominalDepth > 0)) continue;
    const sideCode = field(node, 'CornerSxDx') || field(node, 'SxDx');
    const side = sideCode === '22' || (sideCode !== '21' && node.querySelector(':scope > MIRROR')) ? 'left' : 'right';
    const explicit = frontDimension(field(front, 'LEFT'), width, facadeWidth);
    const point = field(front, 'BottomLeftPoint').split(/\s+/);
    const drawnX = point.length === 3 ? Number(point[0]) * 1000 + width / 2 : NaN;
    const offset = Number.isFinite(explicit) ? explicit
      : side === 'left' ? width - drawnX - stripWidth : drawnX;
    if (!Number.isFinite(offset) || offset < -1 || offset + stripWidth > width + 1) continue;
    return { side, offset: Math.max(0, Math.min(roundMm(offset), width - stripWidth)), width: stripWidth, depth: nominalDepth };
  }
  return null;
}

function matchCornerReturns(modules) {
  const previousCorners = new Map();
  const returnThickness = 16;
  for (const module of modules) {
    const transition = moduleTransition(module);
    if (!transition) continue;
    const { width, depth, elev, height, corner } = module.p;
    const onLeft = corner.side === 'left';
    const from = transition.x, to = from + transition.w;
    let previousGap = Infinity;
    let fitted;
    for (const neighbor of modules) {
      if (neighbor === module) continue;
      const angle = (module.rot - neighbor.rot) * Math.PI / 180;
      if (Math.abs(Math.cos(angle)) > 0.01) continue;
      const other = neighbor.p;
      if (Math.abs(elev - other.elev) > 5 || Math.min(height, other.height) <= 0) continue;
      const points = [[0, 0], [other.width, 0], [0, other.depth], [other.width, other.depth]]
        .map(([x, z]) => localToWorld(neighbor, x, 0, z))
        .map(({ x, z }) => worldToLocal(module, x, z));
      const xs = points.map(({ lx }) => lx);
      const left = Math.min(...xs), right = Math.max(...xs);
      const edge = onLeft ? right : left;
      if (edge < from - returnThickness || edge > to + returnThickness || right < 0 || left > width) continue;
      const gap = Math.min(...points.map(({ lz }) => lz)) - depth;
      const rounded = Math.round(gap);
      if (rounded < -1 || rounded > corner.depth + 25) continue;
      if (edge >= from - 2 && edge <= to + 2) previousGap = Math.min(previousGap, Math.max(0, rounded));

      const [backA, backB, frontA, frontB] = xs;
      const frontEdge = onLeft ? Math.min(frontA, frontB) : Math.max(frontA, frontB);
      if (onLeft ? frontEdge <= Math.max(backA, backB) : frontEdge >= Math.min(backA, backB)) continue;
      if (fitted && gap >= fitted.gap) continue;
      // Ограничиваем добор фасадом перпендикулярного ряда по всей его длине.
      const insideLeft = Math.max(0, onLeft ? Math.max(backA, backB) : frontEdge);
      const insideRight = Math.min(width, onLeft ? frontEdge : Math.min(backA, backB));
      let start = Math.max(from, insideLeft), end = Math.min(to, insideRight);
      if (end - start < 1) {
        // При стыке по кромке схематичная полоса идёт от линии фасада внутрь соседнего ряда.
        const thickness = Math.min(returnThickness, transition.w, insideRight - insideLeft);
        if (thickness < 1) continue;
        start = onLeft ? insideRight - thickness : insideLeft;
        end = start + thickness;
      }
      fitted = { gap, corner: {
        side: corner.side,
        offset: roundMm(onLeft ? width - end : start),
        width: roundMm(end - start),
        depth: roundMm(Math.max(0, gap)),
      } };
    }
    previousCorners.set(module.id, { ...corner, depth: Number.isFinite(previousGap) ? previousGap : corner.depth });
    module.p.corner = fitted?.corner ?? { ...corner, depth: 0 };
  }
  return previousCorners;
}

function parseOutlineModules(scene, ox, oz) {
  const modules = [], skipped = [];
  const kitchen = scene.querySelector(':scope > KitchenParameters');
  for (const [index, node] of sceneObjects(scene).entries()) {
    const type = OUTLINE_TYPES.get(field(node, 'ObjectType'));
    const name = field(node, 'ITEMNAME');
    const labelNumber = Number(field(node, 'LabelNum'));
    const hasLabelNumber = Number.isSafeInteger(labelNumber) && labelNumber > 0;
    const [width, height, depth] = ['WIDTH', 'HEIGHT', 'DEPTH'].map((key) => Number(field(node, key)));
    const pose = itemPose(node, ox, oz);
    if (![width, height, depth].every((v) => Number.isFinite(v) && v > 0) || !pose) {
      skipped.push(name || `Модуль ${hasLabelNumber ? labelNumber : index + 1}`);
      continue;
    }
    // В eKitchen X/Z указывают на центр основания. В Keystone опора — задний левый угол.
    const corner = localToWorld(pose, -width / 2, 0, -depth / 2);
    const x = roundMm(corner.x), z = roundMm(corner.z);
    const { legHeight, plinth, supportHeight = 0 } = moduleSupport(node, kitchen, type, pose.elev);
    const module = createModule(type, x, { width, height: height + supportHeight, depth, elev: pose.elev }, {}, { x, z, rot: pose.rot });
    if (supportHeight) Object.assign(module.p, { legHeight, plinth });
    const transition = parseCornerTransition(node, width);
    if (transition) module.p.corner = transition;
    module.name = name;
    if (hasLabelNumber) module.ekkdLabelNumber = labelNumber;
    modules.push(module);
  }
  return { modules, skipped, previousCorners: matchCornerReturns(modules) };
}

function countertopArc(a, b, c) {
  const dx = b.x - a.x, dz = b.z - a.z, ex = c.x - a.x, ez = c.z - a.z;
  const cross = 2 * (dx * ez - dz * ex);
  if (Math.abs(cross) < 0.0001) return [a, b, c];
  const b2 = dx * dx + dz * dz, c2 = ex * ex + ez * ez;
  const x = a.x + (b2 * ez - c2 * dz) / cross;
  const z = a.z + (dx * c2 - ex * b2) / cross;
  const start = Math.atan2(a.z - z, a.x - x);
  const end = Math.atan2(c.z - z, c.x - x);
  const turn = 2 * Math.PI;
  const ccw = (end - start + turn) % turn;
  const sweep = cross > 0 ? ccw : ccw - turn;
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 36)));
  const radius = Math.hypot(a.x - x, a.z - z);
  const points = [a];
  for (let i = 1; i < steps; i++) {
    const angle = start + sweep * i / steps;
    points.push({ x: x + radius * Math.cos(angle), z: z + radius * Math.sin(angle) });
  }
  points.push(c);
  return points;
}

function countertopEdges(element) {
  const points = [...(element?.children ?? [])].filter((point) => point.tagName === 'point').map((point) => ({
    x: Number(point.getAttribute('x') ?? NaN) * 1000, z: Number(point.getAttribute('y') ?? NaN) * 1000,
    arc: point.getAttribute('type') === 'arc',
  }));
  if (points.length < 3 || !points.every(({ x, z }) => Number.isFinite(x) && Number.isFinite(z))) return [];
  return points.flatMap((a, i) => {
    if (a.arc) return [];
    const b = points[(i + 1) % points.length];
    return [b.arc ? countertopArc(a, b, points[(i + 2) % points.length]) : [a, b]];
  });
}

function parseCountertops(scene, ox, oz) {
  const countertops = [];
  for (const node of scene.querySelectorAll(':scope > Objects > KITCHENITEM')) {
    if (field(node, 'ObjectType') !== '7') continue;
    const pose = itemPose(node, ox, oz);
    const thickness = Number(field(node, 'Tickness'));
    if (!pose || !(thickness > 0 && Number.isFinite(thickness))) continue;
    const rings = [...node.querySelectorAll(':scope > DATA > contours > contour')];
    const points = (ring) => countertopEdges(ring.querySelector(':scope > points')).flatMap((edge) => edge.slice(0, -1));
    const outer = rings.find((ring) => ring.getAttribute('hole') !== 'true');
    let outline = outer ? points(outer) : [];
    if (outline.length < 3) {
      const length = Number(field(node, 'Length')), width = Number(field(node, 'Width'));
      if (!(length > 0 && width > 0)) continue;
      outline = [{ x: -length / 2, z: 0 }, { x: length / 2, z: 0 },
        { x: length / 2, z: width }, { x: -length / 2, z: width }];
    }
    const xs = outline.map(({ x }) => x), zs = outline.map(({ z }) => z);
    const minX = Math.min(...xs), minZ = Math.min(...zs);
    const width = roundMm(Math.max(...xs) - minX), depth = roundMm(Math.max(...zs) - minZ);
    if (width <= 0 || depth <= 0) continue;
    const corner = localToWorld(pose, minX, 0, minZ);
    const relative = ({ x, z }) => [roundMm(x - minX), roundMm(z - minZ)];
    const holes = rings.filter((ring) => ring.getAttribute('hole') === 'true')
      .map((ring) => points(ring).map(relative)).filter((ring) => ring.length >= 3);
    const borders = [];
    for (const border of node.querySelectorAll(':scope > children > KITCHENITEM')) {
      if (field(border, 'ObjectType') !== '9') continue;
      const borderPose = itemPose(border, 0, 0);
      const height = +field(border, 'Height'), borderWidth = +field(border, 'Width');
      if (!borderPose || !(height > 0 && borderWidth > 0)) continue;
      const flags = xmlText(border, 'DATA > flags').split(/\s+/);
      const edges = countertopEdges(border.querySelector(':scope > DATA > points'));
      const distinct = edges.filter(([a, ...rest]) => rest.some((b) => Math.hypot(b.x - a.x, b.z - a.z) > 0.01));
      const paths = (flags.length === edges.length ? edges : distinct)
        .filter((_, i) => Number(flags[i]) > 0)
        .map((edge) => edge.map(({ x, z }) => relative(localToWorld(borderPose, x, 0, z))));
      if (paths.length) borders.push({ height, width: borderWidth, offset: borderPose.elev - thickness, paths });
    }
    countertops.push({ id: '__top_' + newId(), x: roundMm(corner.x), z: roundMm(corner.z), rot: pose.rot,
      width, depth, thickness, elev: pose.elev, mat: 'top38_oak', name: field(node, 'ITEMNAME') || 'Столешница',
      moduleIds: [], ekkd: { width, depth, outline: outline.map(relative), holes, borders } });
  }
  return countertops;
}

function parseCornices(scene, modules, ox, oz) {
  const kitchen = scene.querySelector(':scope > KitchenParameters');
  const height = +xmlText(kitchen, 'CorniceHeight');
  const cornices = [];
  for (const node of scene.querySelectorAll(':scope > Objects > KITCHENITEM')) {
    if (field(node, 'ObjectType') !== '12') continue;
    const pose = itemPose(node, ox, oz);
    const profileHeight = +field(node, 'Height') || +field(node, 'HEIGHT') || height;
    const depth = +field(node, 'Depth') || +field(node, 'DEPTH') || Math.min(DEFAULT_CORNICE_DEPTH, profileHeight);
    if (!pose || !(profileHeight > 0) || !(depth > 0)) continue;
    const flags = xmlText(node, 'DATA > flags').split(/\s+/).map(Number);
    const paths = countertopEdges(node.querySelector(':scope > DATA > points')).filter((_, i) => flags[i] > 0);
    if (!paths.length) continue;
    const extensions = [Math.max(0, +field(node, 'AddWidthLeft') || 0), Math.max(0, +field(node, 'AddWidthRight') || 0)];
    const first = paths[0], last = paths.at(-1);
    const reverse = last.at(-1).x < first[0].x;
    if (reverse) extensions.reverse();
    for (const [path, index, neighbor, distance] of [
      [first, 0, 1, extensions[0]], [last, last.length - 1, last.length - 2, extensions[1]],
    ]) {
      if (!distance) continue;
      const a = path[index], b = path[neighbor];
      const length = Math.hypot(a.x - b.x, a.z - b.z);
      if (length > 0) path[index] = { x: a.x + (a.x - b.x) * distance / length, z: a.z + (a.z - b.z) * distance / length };
    }
    cornices.push({ ...pose, name: field(node, 'ITEMNAME').split(';').slice(0, 2).join(' · ').replace('Мод: ', '') || 'Карниз',
      height: profileHeight, depth, paths: paths.map((path) => path.map(({ x, z }) => [roundMm(x), roundMm(z)])) });
  }
  if (!cornices.length && height > 0) {
    const upper = +xmlText(kitchen, 'CorniceId');
    const lower = +xmlText(kitchen, 'CorniceDownId');
    const depth = Math.min(DEFAULT_CORNICE_DEPTH, height);
    for (const module of modules) {
      if (module.type !== 'outline_wall' && module.type !== 'outline_tall') continue;
      const profiles = [];
      if (upper > 0) profiles.push({ bottom: false, height, depth });
      if (lower > 0 && module.type === 'outline_wall') profiles.push({ bottom: true, height, depth });
      if (profiles.length) module.ekkdCornices = profiles;
    }
  }
  return cornices;
}

export function parseEkkd(xmlTextStr, { withModules = false, sceneIndex } = {}) {
  const root = readScene(xmlTextStr);
  const scenes = [root, ...root.querySelectorAll(':scope > Scene2')];
  const index = sceneIndex ?? (withModules && !sceneObjects(root).length ? Math.max(0, scenes.findIndex((scene) => sceneObjects(scene).length)) : 0);
  const scene = scenes[index];
  if (!scene) throw new Error('Выбранная сцена отсутствует в eKKD');
  let roomEl = null;
  for (const c of scene.children || []) {
    if (c.tagName === 'Room') { roomEl = c; break; }
  }
  if (!roomEl && scene !== root) roomEl = root.querySelector(':scope > Room');
  if (!roomEl) throw new Error('В файле нет блока <Room>');

  const rawPts = parseRoomPoints(roomEl);
  if (rawPts.length < 3) throw new Error('В <Room><Points> меньше 3 вершин');

  let ox = Infinity, oz = Infinity;
  for (const p of rawPts) {
    ox = Math.min(ox, p.x);
    oz = Math.min(oz, p.z);
  }
  let plan = normalizePlan(rawPts);
  const H = Math.max(2000, m2mm(xmlText(roomEl, 'RoomHeight') || 2.7));
  const thick = Math.max(50, m2mm(xmlText(roomEl, 'RoomTck') || 0.1));

  let dwEl = null;
  for (const c of scene.children || []) {
    if (c.tagName === 'DW') { dwEl = c; break; }
  }
  // WallInd относится к порядку Points в файле — парсим до разворота контура
  let openings = parseDw(dwEl, plan);

  // контур CCW для нормалей стен; рёбра проёмов перенумеровываем
  if (signedArea(plan) < 0) {
    const n = plan.length;
    const [first, ...rest] = plan;
    plan = [first, ...rest.reverse()].map((p, i) => ({ ...p, id: `v${i}` }));
    openings = openings.map((op) => {
      const i = +op.edgeIndex || 0;
      const ni = ((n - i - 1) % n + n) % n;
      const a = plan[ni], b = plan[(ni + 1) % n];
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const offset = Math.max(0, Math.round(len - (+op.offset || 0) - (+op.width || 0)));
      return {
        ...op,
        edgeIndex: ni,
        offset,
        wall: wallHint(b.x - a.x, b.z - a.z),
      };
    });
  }

  let objectsEl = null;
  for (const c of scene.children || []) {
    if (c.tagName === 'Objects') { objectsEl = c; break; }
  }
  const obstacles = parseKorobs(objectsEl, H).map((ob) => ({
    ...ob,
    x: Math.round(+ob.x - ox),
    z: Math.round(+ob.z - oz),
  }));
  const { modules, skipped, previousCorners } = withModules
    ? parseOutlineModules(scene, ox, oz) : { modules: [], skipped: [], previousCorners: new Map() };
  const countertops = withModules ? parseCountertops(scene, ox, oz) : [];
  const cornices = withModules ? parseCornices(scene, modules, ox, oz) : [];

  const xs = plan.map((p) => p.x), zs = plan.map((p) => p.z);
  const room = {
    ...defaultRoom(),
    height: H,
    wallThick: thick,
    length: Math.max(...xs) - Math.min(...xs),
    depth: Math.max(...zs) - Math.min(...zs),
    planFloor: plan.map((p) => ({ ...p })),
    planAtRef: plan.map((p) => ({ ...p, id: p.id.replace(/^v/, 'r') })),
    planCeiling: plan.map((p) => ({ ...p, id: p.id.replace(/^v/, 'c') })),
    levels: [
      { id: 'floor', name: 'Пол', h: 0 },
      { id: 'ceil', name: 'Потолок', h: H },
    ],
    ceiling: { mode: 'flat', height: H, samples: [] },
    openings,
    obstacles,
    features: [],
  };
  ensureAdvancedFields(room);
  syncSimpleAABB(room);

  const orderNum = xmlText(scene, 'AdditionalInfo > OrderNum')
    || xmlText(root, 'OrderNum');
  const customer = xmlText(scene, 'AdditionalInfo > CustomerName')
    || xmlText(root, 'CustomerName');
  const sceneName = xmlText(scene, 'SceneName') || xmlText(root, 'SceneName');
  const base = sceneName.split(/[/\\]/).pop()?.replace(/\.ekkd$/i, '') || '';
  const name = orderNum || customer || base || 'Импорт eKKD';

  return {
    room,
    modules,
    previousCorners,
    countertops,
    cornices,
    name,
    orderNum,
    meta: {
      customer,
      roomHeightMm: H,
      wallThickMm: thick,
      verts: plan.length,
      openings: openings.length,
      obstacles: obstacles.length,
      modules: modules.length,
      skippedModules: skipped,
      sceneIndex: index,
    },
  };
}

/** Новый проект Keystone из текста .ekkd */
export function projectFromEkkd(xmlTextStr, fileName = '', options) {
  const parsed = parseEkkd(xmlTextStr, options);
  const p = newProject();
  p.name = parsed.name || fileName.replace(/\.ekkd$/i, '') || p.name;
  p.room = parsed.room;
  p.modules = parsed.modules;
  p.countertops = parsed.countertops;
  p.cornices = parsed.cornices;
  p.fixtures = [];
  p.settings = { ...p.settings, sourceEkkd: fileName || null, fittedEkkdCorners: true };
  return { project: p, meta: parsed.meta };
}
