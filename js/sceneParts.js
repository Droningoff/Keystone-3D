import { localToWorld, moduleLocalSize, worldToLocal } from './model.js?v=20261207j';
import { FIXTURE_CATALOG, SINK_RIM, fixtureDims } from './fixtures.js?v=20261204b';
import { pointInPolygon } from './roomGeom.js?v=20261127n';

export const DEFAULT_CORNICE_DEPTH = 24;

export function outlineSupports(module) {
  const { w, h, d } = moduleLocalSize(module);
  const legHeight = Math.min(Math.max(0, h - 1), Math.max(0, +module.p.legHeight || 0));
  const plinthHeight = Math.min(Math.max(0, h - 1), Math.max(0, +module.p.plinth || 0));
  const legs = [];
  if (legHeight) {
    const radius = Math.min(20, w / 6, d / (plinthHeight ? 12 : 6));
    const inset = Math.min(55, w / 3), back = Math.min(55, d / 3);
    const front = d - Math.min(plinthHeight ? 95 : 55, d / 3);
    for (const x of [inset, w - inset]) for (const z of [back, front]) {
      legs.push({ x, z, radius, height: legHeight });
    }
  }
  const depth = Math.min(16, d / 4);
  const plinth = plinthHeight ? { z: d - Math.min(60, d / 4) - depth, depth, height: plinthHeight } : null;
  return { legs, plinth, lift: legHeight || plinthHeight };
}

export function countertopPlan(top, fixtures = []) {
  const { width, depth } = top;
  const rect = [[0, 0], [width, 0], [width, depth], [0, depth]];
  if (top.ekkd) {
    const source = top.ekkd;
    const sx = width / source.width, sz = depth / source.depth;
    const outline = source.outline.map(([x, z]) => [x * sx, z * sz]);
    const shrunk = sx < 1 || sz < 1;
    const polygon = outline.map(([x, z]) => ({ x, z }));
    const holes = shrunk ? source.holes.filter((hole) => hole.every(([x, z]) => pointInPolygon(x, z, polygon))) : source.holes;
    return { outline, holes };
  }
  const holes = [];
  for (const fixture of fixtures) {
    const hob = fixture.type === 'hob_60';
    if (!hob && FIXTURE_CATALOG[fixture.type]?.kind !== 'sink') continue;
    if (Math.abs(+fixture.elev - (top.elev + top.thickness)) > 5) continue;
    const { w, d } = fixtureDims(fixture);
    const hw = w / 2 - (hob ? 11 : SINK_RIM), hd = d / 2 - (hob ? 11 : SINK_RIM);
    if (hw <= 0 || hd <= 0) continue;
    const corners = [[-hw, -hd], [-hw, hd], [hw, hd], [hw, -hd]].map(([x, z]) => {
      const world = localToWorld(fixture, x, 0, z + (hob ? d / 2 : 0));
      const { lx, lz } = worldToLocal(top, world.x, world.z);
      return [lx, lz];
    });
    if (corners.every(([x, z]) => x > 0 && x < width && z > 0 && z < depth)) holes.push(corners);
  }
  return { outline: rect, holes };
}

export function edgeStrips(paths, elev, height, depth, sx = 1, sz = 1) {
  const strips = [];
  for (const path of paths) for (let i = 1; i < path.length; i++) {
    const [ax, az] = path[i - 1], [bx, bz] = path[i];
    const dx = (bx - ax) * sx, dz = (bz - az) * sz;
    const length = Math.hypot(dx, dz);
    if (length < 0.01) continue;
    strips.push({ x: (ax + bx) * sx / 2, z: (az + bz) * sz / 2, elev, height, depth,
      width: length, rot: -Math.atan2(dz, dx) * 180 / Math.PI });
  }
  return strips;
}

export function countertopBorders(top) {
  if (!top.ekkd?.borders?.length) return [];
  const { ekkd } = top;
  return ekkd.borders.flatMap(({ height, width, offset, paths }) =>
    edgeStrips(paths, top.elev + top.thickness + offset, height, width, top.width / ekkd.width, top.depth / ekkd.depth));
}

export function moduleCorniceProfiles(module) {
  return module.p.cornices ?? (module.ekkdCornices ?? []).map(({ bottom, height, depth }) => ({
    bottom, height, depth: depth === height ? Math.min(DEFAULT_CORNICE_DEPTH, height) : depth,
  }));
}

export function corniceSection({ height, depth, bottom }) {
  const back = -depth / 2, front = depth / 2;
  const profile = [[back, 0], [front * 0.18, 0], [front * 0.18, height * 0.2],
    [front, height * 0.76], [front, height], [back, height]];
  return bottom ? profile.map(([z, y]) => [z, height - y]) : profile;
}

export function moduleCornices(module) {
  const { w, h, d, elev } = moduleLocalSize(module);
  return moduleCorniceProfiles(module).filter(({ height, depth }) => height > 0 && depth > 0).map(({ bottom, height, depth }) => ({
    x: w / 2, z: d, elev: bottom ? elev - height : elev + h, width: w, height, depth, rot: 0,
    bottom, name: bottom ? 'Нижний карниз' : 'Верхний карниз',
  }));
}
