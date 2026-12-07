// Привязка техники, моек и смесителей к модулю под курсором.
// Объект хранит moduleId и локальное смещение (lx, ly, lz) в СК модуля; мировая позиция вычисляется заново
// при каждой сборке, поэтому объект следует за модулем при перемещении и повороте.

import { FIXTURE_CATALOG, resolveFixtureType, isWallPlateKind, fixtureDims } from './fixtures.js?v=20261204b';
import { moduleGen, frontT, isLib, localToWorld, worldToLocal, th } from './model.js?v=20261204d';
import { ceilingHeightAt, planAtHeight, levelsWithPlans, pointInRoom, footprintInsideRoom, roomWallSegments } from './roomGeom.js?v=20261127n';

/** Центр по X/Z, низ по Y. Стыковка вычисляет позицию без постоянной привязки. */
export function surfacePose(room, size, hit, rot, side = 'back') {
  const { w, h, d } = size;
  const point = hit.point;
  const heightAt = (x, z) => room.ceiling?.mode === 'samples'
    ? ceilingHeightAt(room, x, z)
    : +room.height || 2700;
  let x = point.x, z = point.z;
  let bottom = size.bottom;

  if (hit.kind === 'wall') {
    if (size.followCursorY) {
      const maxBottom = heightAt(point.x, point.z) - h;
      if (maxBottom < 0) return null;
      bottom = Math.min(maxBottom, Math.max(0, point.y - h / 2));
    }
    const height = bottom + h / 2;
    const edgeAt = (y) => {
      const plan = planAtHeight(room, y);
      return [plan[hit.edgeIndex], plan[(hit.edgeIndex + 1) % plan.length]];
    };
    const [a, b] = edgeAt(height);
    if (!a || !b) return null;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    const sideFace = side === 'left' || side === 'right';
    const alongSize = sideFace ? d : w;
    if (length < alongSize) return null;
    const tx = (b.x - a.x) / length, tz = (b.z - a.z) / length;
    let nx = -tz, nz = tx;
    if (nx * hit.nx + nz * hit.nz > 0) { nx = -nx; nz = -nz; }
    const along = Math.max(alongSize / 2, Math.min(length - alongSize / 2,
      (point.x - a.x) * tx + (point.z - a.z) * tz));
    const contactX = a.x + tx * along, contactZ = a.z + tz * along;
    // Учитываем уровни замера внутри высоты детали, чтобы наклон стены не пересекал габарит.
    const levels = [bottom, bottom + h, ...levelsWithPlans(room)
      .map((l) => l.h).filter((y) => y > bottom && y < bottom + h)];
    let gap = 0;
    for (const y of levels) {
      const [p, q] = edgeAt(y);
      const ex = q.x - p.x, ez = q.z - p.z, edgeLen = Math.hypot(ex, ez);
      if (edgeLen < 1) continue;
      const sign = (-ez * nx + ex * nz) < 0 ? -1 : 1;
      const inX = -ez / edgeLen * sign, inZ = ex / edgeLen * sign;
      const dot = inX * nx + inZ * nz;
      if (dot <= 0) continue;
      const distance = (contactX - p.x) * inX + (contactZ - p.z) * inZ;
      const span = Math.abs(tx * inX + tz * inZ) * alongSize / 2;
      gap = Math.max(gap, (span - distance) / dot);
    }
    const inset = (sideFace ? w : d) / 2 + gap;
    x = contactX + nx * inset;
    z = contactZ + nz * inset;
    const turns = { back: 0, left: -90, right: 90, front: 180 };
    rot = Math.atan2(nx, nz) * 180 / Math.PI + turns[side];
  } else if (hit.kind === 'floor') {
    if (!pointInRoom(room, x, z)) return null;
    bottom = 0;
  } else if (hit.kind === 'ceiling') {
    const corners = [[-w / 2, -d / 2], [-w / 2, d / 2], [w / 2, -d / 2], [w / 2, d / 2]]
      .map(([dx, dz]) => localToWorld({ x, z, rot }, dx, 0, dz));
    if (!footprintInsideRoom(room, corners)) return null;
    const height = Math.min(heightAt(x, z), ...corners.map((p) => heightAt(p.x, p.z)));
    if (height < h) return null;
    bottom = height - h;
  }
  return { x, z, bottom, rot: ((rot % 360) + 360) % 360 };
}

/** Подсказка при Alt: ближайшая подходящая стена и грань, требующая наименьшего поворота. */
export function nearbyWallPose(room, size, point, rot) {
  const reach = 150;
  const y = size.bottom + size.h / 2;
  const plan = planAtHeight(room, y);
  const angle = rot * Math.PI / 180;
  const faces = ['back', 'right', 'front', 'left'];
  let best = null;
  for (const wall of roomWallSegments(room)) {
    const { edgeIndex } = wall;
    const a = plan[edgeIndex], b = plan[(edgeIndex + 1) % plan.length];
    if (!a || !b) continue;
    const length = Math.hypot(b.x - a.x, b.z - a.z);
    if (length < 1) continue;
    const tx = (b.x - a.x) / length, tz = (b.z - a.z) / length;
    let nx = -tz, nz = tx;
    if (nx * wall.nx + nz * wall.nz > 0) { nx = -nx; nz = -nz; }
    const signed = (point.x - a.x) * nx + (point.z - a.z) * nz;
    const along = (point.x - a.x) * tx + (point.z - a.z) * tz;
    const halfSpan = (Math.abs(nx * Math.cos(angle) - nz * Math.sin(angle)) * size.w
      + Math.abs(nx * Math.sin(angle) + nz * Math.cos(angle)) * size.d) / 2;
    if (signed < -reach || signed > halfSpan + reach || along < -reach || along > length + reach) continue;
    const backAngle = Math.atan2(nx, nz) * 180 / Math.PI;
    const side = faces[((Math.round((rot - backAngle) / 90) % 4) + 4) % 4];
    const target = { ...wall, nx: -nx, nz: -nz, kind: 'wall', point: { x: point.x, y, z: point.z } };
    const pose = surfacePose(room, { ...size, followCursorY: false }, target, rot, side);
    if (!pose) continue;
    target.point.x = a.x + tx * Math.max(0, Math.min(length, along));
    target.point.z = a.z + tz * Math.max(0, Math.min(length, along));
    const distance = Math.hypot(pose.x - point.x, pose.z - point.z);
    if (!best || distance < best.distance) best = { ...pose, target, distance };
  }
  return best;
}

/** Отступ до центра пластины измеряется от начала стены на плане пола. */
export function wallMountAt(room, edgeIndex, point) {
  const wallId = room.wallIds?.[edgeIndex];
  const s = roomWallSegments(room).find((seg) => seg.edgeIndex === edgeIndex);
  if (!wallId || !s) return null;
  const along = ((point.x - s.x1) * (s.x2 - s.x1) + (point.z - s.z1) * (s.z2 - s.z1)) / s.len;
  return { wallId, offset: Math.max(0, Math.min(s.len, Math.round(along))) };
}

export function wallMountedFixturePose(room, f) {
  const edgeIndex = room.wallIds?.indexOf(f.wallMount.wallId) ?? -1;
  const s = roomWallSegments(room).find((seg) => seg.edgeIndex === edgeIndex);
  if (!s) return null;
  const size = fixtureDims(f);
  const elev = Math.max(size.h / 2, Math.min(+f.elev || 0, (+room.height || 2700) - size.h / 2));
  const along = Math.max(0, Math.min(s.len, +f.wallMount.offset || 0)) / s.len;
  const point = { x: s.x1 + (s.x2 - s.x1) * along, z: s.z1 + (s.z2 - s.z1) * along };
  const hit = { kind: 'wall', edgeIndex, point, nx: s.nx, nz: s.nz };
  const pose = surfacePose(room, { ...size, bottom: elev - size.h / 2 }, hit, 0);
  if (!pose) return null;
  return { x: pose.x, z: pose.z, elev, rot: pose.rot, edgeIndex, nx: s.nx, nz: s.nz };
}

const TOP_T = (prj) => th(prj.settings.topMat);

function moduleDims(m) {
  return { W: +m.p.width, H: +m.p.height, D: +m.p.depth, TF: frontT(m), elev: +m.p.elev || 0, plinth: +m.p.plinth || 0 };
}

// Какие модули подходят для типа объекта
function acceptsModule(def, type, m) {
  const gen = moduleGen(m);
  if (def.kind === 'sink' || def.kind === 'mixer' || type === 'hob_60') return gen === 'base';
  if (type === 'oven_60' || type === 'dishwasher_60') return gen === 'base' || gen === 'tall';
  if (type === 'microwave') return gen === 'wall' || gen === 'tall';
  if (type === 'hood_60') return gen === 'wall' || gen === 'base';
  return false;
}

export function findModuleAt(prj, type, x, z, preferId = null) {
  const def = FIXTURE_CATALOG[type];
  const cands = prj.modules.filter((m) => acceptsModule(def, type, m));
  if (preferId) {
    const m = cands.find((q) => q.id === preferId);
    if (m) return m;
  }
  // Попадание точки в план модуля (с учётом свеса столешницы)
  for (const m of cands) {
    const { W, D, TF } = moduleDims(m);
    const { lx, lz } = worldToLocal(m, x, z);
    if (lx >= 0 && lx <= W && lz >= -20 && lz <= D + TF + (prj.settings.topOverhang ?? 30) + 20) return m;
  }
  // Для вытяжки и СВЧ — модуль, в чьём интервале вдоль стены находится курсор
  for (const m of cands) {
    const { W } = moduleDims(m);
    const { lx } = worldToLocal(m, x, z);
    if (lx >= 0 && lx <= W) return m;
  }
  return null;
}

// Локальное положение объекта внутри модуля
export function localPlacement(prj, type, m) {
  const def = FIXTURE_CATALOG[type];
  const { W, H, D, TF, elev, plinth } = moduleDims(m);
  const ctDepth = D + TF + (prj.settings.topOverhang ?? 30);
  const top = elev + H + (prj.settings.countertop ? TOP_T(prj) : 0);
  const cx = W / 2;
  switch (def.kind === 'appliance' ? type : def.kind) {
    case 'sink':          return { lx: cx, ly: top, lz: ctDepth / 2 + 10 };
    case 'mixer':         return { lx: cx, ly: top, lz: Math.max(50, ctDepth / 2 - def.d / 2 - 230) };
    case 'hob_60':        return { lx: cx, ly: top, lz: (ctDepth - def.d) / 2 };
    case 'oven_60':
    case 'dishwasher_60': return { lx: cx, ly: elev + plinth, lz: D + TF - def.d };
    case 'microwave':     return { lx: cx, ly: elev + Math.max(0, (H - def.h) / 2), lz: D + TF - def.d };
    case 'hood_60':       return moduleGen(m) === 'wall'
      ? { lx: cx, ly: elev - def.h, lz: 0 }
      : { lx: cx, ly: top + 650, lz: 0 };
    default:              return { lx: cx, ly: top, lz: ctDepth / 2 };
  }
}

// Как модуль меняется при встройке техники
export function adaptModule(type, m) {
  const P = m.p;
  if (isLib(m)) return null;
  if (type === 'oven_60') { P.doors = 0; P.drawers = 0; P.shelves = 0; return 'у модуля убраны двери, ящики и полки под духовку'; }
  if (type === 'dishwasher_60') { P.shelves = 0; P.drawers = 0; if (P.doors === 0) P.doors = 1; P.back = false; return 'у модуля убраны полки и задняя стенка под посудомойку'; }
  if (type === 'microwave') { P.shelves = 0; return 'у модуля убраны полки под СВЧ'; }
  return null;
}

// Мировая позиция объекта (для привязанных — через модуль)
export function resolveFixture(prj, f, build) {
  if (!f.moduleId) return f;
  const m = prj.modules.find((q) => q.id === f.moduleId);
  if (!m) return { ...f, moduleId: null };
  const w = localToWorld(m, +f.lx, +f.ly, +f.lz);
  const rot = ((+m.rot || 0) + (+f.lrot || 0)) % 360;
  const kind = FIXTURE_CATALOG[f.type]?.kind;
  const hob = f.type === 'hob_60';
  if (hob || kind === 'sink' || kind === 'mixer') {
    const center = hob ? localToWorld({ ...w, rot }, 0, 0, fixtureDims(f).d / 2) : w;
    const surface = build?.items.find(({ countertop: top }) => {
      if (!top || (top.moduleIds?.length && !top.moduleIds.includes(m.id))) return false;
      const { lx, lz } = worldToLocal(top, center.x, center.z);
      return lx >= 0 && lz >= 0 && lx <= top.width && lz <= top.depth;
    })?.countertop;
    if (surface) w.y = surface.elev + surface.thickness + (+f.countertopOffset || 0);
  }
  return { ...f, x: w.x, z: w.z, elev: w.y, rot };
}

export const resolveFixtures = (prj, build) => prj.fixtures.map((f) => resolveFixture(prj, f, build));

// Предпросмотр и постановка: возвращает поля для объекта
export function snapFixture(prj, type, point, hit, copy = null, build = null) {
  const t = resolveFixtureType(type);
  const def = FIXTURE_CATALOG[t];
  if (!def) {
    return {
      moduleId: null,
      x: Math.round(+point?.x || 0),
      z: Math.round(+point?.z || 0),
      elev: Math.max(0, Math.round(+point?.y || 0)),
      rot: hit?.rot ?? 0,
    };
  }
  if (isWallPlateKind(def.kind)) {
    const wallMount = wallMountAt(prj.room, hit?.edgeIndex, point);
    if (!wallMount) return null;
    const elev = copy?.elev ?? point.y;
    const pose = wallMountedFixturePose(prj.room, { ...copy, type: t, elev, wallMount });
    if (copy && pose && Math.abs(elev - pose.elev) > 0.001) return null;
    return pose && { ...pose, wallMount, moduleId: null };
  }
  const m = findModuleAt(prj, t, point.x, point.z, hit?.moduleId);
  // розетки / решётки / трубы / свои объекты — только на стену/пол, не в модуль
  if (m && !isWallPlateKind(def.kind) && def.kind !== 'pipe' && def.kind !== 'userobj' && t !== 'fridge_60') {
    const lp = localPlacement(prj, t, m);
    const w = localToWorld(m, lp.lx, lp.ly, lp.lz);
    const binding = { moduleId: m.id, lx: lp.lx, ly: lp.ly, lz: lp.lz, lrot: 0,
      x: w.x, z: w.z, elev: w.y, rot: +m.rot || 0, module: m };
    if (copy && Number.isFinite(+copy.elev)) {
      binding.ly = binding.elev = +copy.elev;
      const placed = resolveFixture(prj, { ...copy, ...binding, type: t, countertopOffset: 0 }, build);
      binding.countertopOffset = binding.elev - placed.elev;
    }
    return binding;
  }
  // Свободная постановка: стена или пол
  const room = prj.room;
  let x = point.x, z = point.z, rot = hit?.rot ?? 0, elev = def.elev ?? 0;
  const isUserObj = def.kind === 'userobj';
  const objPlace = hit?.objPlace || def.place;
  const objAsWall = isUserObj && objPlace === 'wall';
  const objH = +(hit?.objH || def.h || 100);
  const onWall = !!(hit?.wall || hit?.edgeIndex != null || (hit?.nx != null && hit?.nz != null));
  if (isUserObj && !onWall) {
    // напольный — на поверхность под курсором (пол, столешница); настенный без стены — не ниже пола
    elev = objAsWall ? Math.max(objH / 2, +point.y || 0) : Math.max(0, +point.y || 0);
  }
  if (onWall) {
    if (def.kind === 'pipe') elev = def.elev ?? 0;
    else if (isWallPlateKind(def.kind) || objAsWall) elev = Math.round(point.y); // середина по высоте
    else if (isUserObj) elev = 0; // напольный у стены — прижат к стене, стоит на полу
    else elev = Math.round(point.y - (def.h || 100) / 2);
    // сначала нормаль — работает и на косых стенах (A/B/…), не только AABB back/front/left/right
    if (hit.nx != null && hit.nz != null && Number.isFinite(+hit.nx) && Number.isFinite(+hit.nz)) {
      const nl = Math.hypot(+hit.nx, +hit.nz) || 1;
      const nx = +hit.nx / nl, nz = +hit.nz / nl;
      rot = Math.round((Math.atan2(-nx, -nz) * 180) / Math.PI);
      // чуть внутрь комнаты от плоскости стены (локальный +Z смотрит внутрь)
      const depth = +(hit?.objD ?? def.d) || 20;
      const inset = Math.max(2, Math.round(depth * 0.5));
      x = point.x - nx * inset;
      z = point.z - nz * inset;
    } else if (hit.wall === 'back') { rot = 0; z = 0; }
    else if (hit.wall === 'front') { rot = 180; z = room.depth; }
    else if (hit.wall === 'left') { rot = 90; x = 0; }
    else if (hit.wall === 'right') { rot = 270; x = room.length; }
  }
  return {
    moduleId: null,
    x: Math.round(x),
    z: Math.round(z),
    elev: copy?.elev ?? Math.max(0, Math.round(elev)),
    rot,
    edgeIndex: hit?.edgeIndex != null ? +hit.edgeIndex : null,
    nx: hit?.nx != null ? +hit.nx : null,
    nz: hit?.nz != null ? +hit.nz : null,
  };
}

