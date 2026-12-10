import { ShapeUtils, Vector2, Vector3 } from 'three';
import { buildProject, isOutlineModule, localToWorld, moduleLocalSize, moduleTransition } from './model.js?v=20261208a';
import { resolveFixtures } from './placement.js?v=20261204d';
import { ceilingHeightAt, planAtHeight, roomWallSegments3D, wallLabel } from './roomGeom.js?v=20261127n';
import { corniceSection, countertopBorders, countertopPlan, edgeStrips, moduleCornices, outlineSupports } from './sceneParts.js?v=20261210c';

const vec = (p, y) => new Vector3(p.x, y, p.z);
const round = (v) => Math.round(v * 1000) / 1000;
const coordinates = (v) => v.toArray().map(round);
const uniqueSorted = (values) => [...new Set(values)].sort((a, b) => a - b);
const within = (value, max) => Math.max(0, Math.min(max, value));

function contourRing(points, clockwise) {
  const ring = points.map(([x, z]) => [round(x), -round(z)])
    .filter(([x, y], i, a) => !i || x !== a[i - 1][0] || y !== a[i - 1][1]);
  if (ring.length > 1 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1]) ring.pop();
  if (ShapeUtils.isClockWise(ring.map(([x, y]) => new Vector2(x, y))) !== clockwise) ring.reverse();
  return ring;
}

function wallPoint(wall, distance, height) {
  const t = distance / wall.len;
  const sections = wall.belts.map((belt) => vec(belt.a, belt.yA).lerp(vec(belt.b, belt.yB), t));
  const upper = sections.findIndex((point, i) => i > 0 && height <= point.y);
  if (upper < 0) return sections.at(-1);
  const a = sections[upper - 1], b = sections[upper];
  return a.lerp(b, within((height - a.y) / (b.y - a.y || 1), 1));
}

export function bazisSceneBodies(project) {
  const bodies = [];
  let group = ['Помещение'];
  function profile(name, points, thickness, normal) {
    const origin = points[0];
    const x = points[1].clone().sub(origin).normalize();
    let z = new Vector3().crossVectors(x, points[2].clone().sub(origin)).normalize();
    if (z.lengthSq() < 0.9) return;
    if (z.dot(normal) < 0) z.negate();
    const y = new Vector3().crossVectors(z, x);
    if (points.length === 4 && Math.abs(points[3].clone().sub(origin).dot(z)) > 0.01) {
      profile(name, points.slice(0, 3), thickness, normal);
      profile(name, [origin, points[2], points[3]], thickness, normal);
      return;
    }
    const contour = points.map((p) => {
      const offset = p.clone().sub(origin);
      return [round(offset.dot(x)), round(offset.dot(y))];
    });
    bodies.push({ name, group, origin: coordinates(origin), z: coordinates(z), y: coordinates(y), contour, thickness });
  }

  function strip(name, host, part) {
    const rot = (host.rot || 0) + part.rot;
    const center = localToWorld(host, part.x, part.elev, part.z);
    const corner = localToWorld({ ...center, rot }, -part.width / 2, part.elev, -part.depth / 2);
    box(name, corner.x, corner.y, corner.z, part.width, part.height, part.depth, rot);
  }

  function cornice(name, host, part) {
    const rot = (host.rot || 0) + part.rot;
    const angle = rot * Math.PI / 180;
    const center = { ...localToWorld(host, part.x, part.elev, part.z), rot };
    const points = corniceSection(part).map(([z, y]) =>
      vec(localToWorld(center, -part.width / 2, part.elev + y, z), part.elev + y));
    profile(name, points, part.width, new Vector3(Math.cos(angle), 0, -Math.sin(angle)));
  }

  function box(name, x, bottom, z, width, height, depth, rot) {
    const angle = rot * Math.PI / 180;
    const origin = new Vector3(x, bottom, z);
    const front = new Vector3(Math.sin(angle), 0, Math.cos(angle));
    const right = new Vector3(front.z, 0, -front.x);
    const a = origin.clone().addScaledVector(right, width);
    const b = a.clone().add(new Vector3(0, height, 0));
    const c = origin.clone().add(new Vector3(0, height, 0));
    profile(name, [origin, a, b, c], depth, front);
  }

  const { room } = project;
  const thickness = +room.wallThick || 140;
  const floor = planAtHeight(room, 0);
  const ceiling = planAtHeight(room, +room.height || 2700);
  for (const [name, plan, up, height] of [
    ['Пол', floor, -1, () => 0],
    ['Потолок', ceiling, 1, (p, i) => ceilingHeightAt(room, floor[i]?.x ?? p.x, floor[i]?.z ?? p.z)],
  ]) {
    group = ['Помещение', name];
    const points = plan.map((p, i) => vec(p, height(p, i)));
    const plane = new Vector3(0, up, 0);
    const flat = points.every((p) => Math.abs(p.y - points[0].y) < 0.01);
    if (flat && points.length >= 3 && new Vector3().crossVectors(points[1].clone().sub(points[0]), points[2].clone().sub(points[0])).lengthSq() > 0.001) {
      profile(name, points, 30, plane);
    } else {
      for (const triangle of ShapeUtils.triangulateShape(plan.map((p) => new Vector2(p.x, p.z)), [])) {
        profile(name, triangle.map((i) => points[i]), 30, plane);
      }
    }
  }

  for (const wall of roomWallSegments3D(room)) {
    if (wall.len < 1) continue;
    const maxY = Math.max(wall.hA, wall.hB);
    const openings = room.openings.filter((op) => op.edgeIndex === wall.edgeIndex)
      .map((op) => ({
        start: within(+op.offset || 0, wall.len), end: within((+op.offset || 0) + +op.width, wall.len),
        bottom: within(+op.sill || 0, maxY), top: within((+op.sill || 0) + +op.height, maxY),
      }));
    const sections = uniqueSorted([0, wall.len, ...openings.flatMap((op) => [op.start, op.end])]);
    const heights = uniqueSorted([0, maxY, ...wall.belts.flatMap((b) => [b.yA, b.yB]),
      ...openings.flatMap((op) => [op.bottom, op.top])]);
    const normal = new Vector3(wall.nx, 0, wall.nz);
    const name = `Стена ${wallLabel(room, wall.edgeIndex)}`;
    group = ['Помещение', name];
    let panelNumber = 0;
    for (let i = 1; i < sections.length; i++) {
      const l = sections[i - 1], r = sections[i], mid = (l + r) / 2;
      for (let j = 1; j < heights.length; j++) {
        const bottom = heights[j - 1], top = heights[j], y = (bottom + top) / 2;
        if (openings.some((op) => mid > op.start && mid < op.end && y > op.bottom && y < op.top)) continue;
        const corners = [wallPoint(wall, l, bottom), wallPoint(wall, r, bottom),
          wallPoint(wall, r, top), wallPoint(wall, l, top)];
        const polygon = corners.filter((p, k) => !corners.slice(0, k).some((q) => p.distanceToSquared(q) < 0.000001));
        if (polygon.length >= 3) profile(`${name} · участок ${++panelNumber}`, polygon, thickness, normal);
      }
    }
  }
  group = ['Помещение', 'Конструкции'];
  for (const ob of room.obstacles || []) {
    const w = +ob.w, d = +ob.d, rot = +ob.rot || 0;
    const a = rot * Math.PI / 180;
    // У препятствия x/z — начало без поворота, вращение выполняется вокруг центра.
    const x = +ob.x + w / 2 - (w * Math.cos(a) + d * Math.sin(a)) / 2;
    const z = +ob.z + d / 2 - (-w * Math.sin(a) + d * Math.cos(a)) / 2;
    box(ob.name || 'Конструкция', x, +ob.y0, z, w, +ob.y1 - +ob.y0, d, rot);
  }
  const build = buildProject(project);
  for (const { module: m, number, title } of build.items.filter(({ module }) => isOutlineModule(module))) {
    const { w, h, d, elev } = moduleLocalSize(m);
    group = ['Мебель', `Модуль ${number} · ${title}`];
    const { legs, plinth, lift } = outlineSupports(m);
    box('Корпус', +m.x, elev + lift, +m.z, w, h - lift, d, +m.rot || 0);
    const transition = moduleTransition(m);
    if (transition) {
      const origin = localToWorld(m, transition.x, elev + lift, transition.z);
      box('Переходной уголок', origin.x, origin.y, origin.z, transition.w, h - lift, transition.d, +m.rot || 0);
    }
    legs.forEach(({ x, z, radius, height }, i) => {
      const center = localToWorld(m, x, elev, z);
      bodies.push({ name: `Ножка ${i + 1}`, group, origin: [round(center.x), round(center.y), round(center.z)],
        z: [0, 1, 0], y: [0, 0, -1], radius, thickness: height });
    });
    if (plinth) {
      const corner = localToWorld(m, 0, elev, plinth.z);
      box('Цоколь', corner.x, corner.y, corner.z, w, plinth.height, plinth.depth, +m.rot || 0);
    }
    for (const part of moduleCornices(m)) cornice(part.name, m, part);
  }

  const fixtures = resolveFixtures(project, build);
  for (const [i, { countertop: top }] of build.items.filter((item) => item.countertop).entries()) {
    group = ['Столешницы и бортики', `${i + 1}. ${top.name || 'Столешница'}`];
    const { outline, holes } = countertopPlan(top, fixtures);
    const angle = top.rot * Math.PI / 180;
    bodies.push({ name: 'Столешница', group, origin: [round(top.x), round(top.elev), round(top.z)],
      z: [0, 1, 0], y: [round(-Math.sin(angle)), 0, round(-Math.cos(angle))],
      contour: contourRing(outline, false), holes: holes.map((ring) => contourRing(ring, true)).filter((ring) => ring.length >= 3),
      thickness: top.thickness });
    countertopBorders(top).forEach((part, j) => strip(`Бортик ${j + 1}`, top, part));
  }
  for (const [i, run] of build.cornices.entries()) {
    group = ['Карнизы', `${i + 1}. ${run.name || 'Карниз'}`];
    edgeStrips(run.paths, run.elev, run.height, run.depth)
      .forEach((part, j) => cornice(`Карниз · участок ${j + 1}`, run, part));
  }
  return bodies;
}

export function toBazisSceneScript(project) {
  const bodies = bazisSceneBodies(project);
  const tree = [];
  for (const { group, ...part } of bodies) {
    let items = tree;
    for (const name of group) {
      let block = items.find((item) => item.items && item.name === name);
      if (!block) {
        block = { name, items: [], position: name.match(/^Модуль (\d+) ·/)?.[1] };
        items.push(block);
      }
      items = block.items;
    }
    items.push(part);
  }
  return `// Keystone-3D · помещение и габариты
// Запустите в пустой модели БАЗИС-Мебельщик, затем сохраните модель в .b3d.
var tree = ${JSON.stringify(tree).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')};
var errors = [];
var count = 0;
function vec(a) { return NewVector(a[0], a[1], a[2]); }
function ring(contour, points) {
  for (var k = 0; k < points.length; k++) {
    var a = points[k], b = points[(k + 1) % points.length];
    contour.AddLine(a[0], a[1], b[0], b[1]);
  }
}
function writeItems(items, path) {
  for (var i = 0; i < items.length; i++) {
    var d = items[i];
    var label = path ? path + ' / ' + d.name : d.name;
    try {
      if (d.items) {
        var block = BeginBlock(d.name);
        try {
          writeItems(d.items, label);
        } finally { EndBlock(); }
        block.Name = d.name;
        if (d.position) block.ArtPos = d.position;
        continue;
      }
      var obj = AddExtrusion(d.name);
      if (d.radius) obj.Contour.AddCircle(0, 0, d.radius);
      else {
        ring(obj.Contour, d.contour);
        var holes = d.holes || [];
        for (var j = 0; j < holes.length; j++) ring(obj.Contour, holes[j]);
      }
      obj.Thickness = d.thickness;
      obj.Build();
      obj.Orient(vec(d.z), vec(d.y));
      obj.Position = vec(d.origin);
      obj.Name = d.name;
      count++;
    } catch (error) {
      errors.push(label + ': ' + error);
    }
  }
}
writeItems(tree, '');
Action.Commit();
try { ViewAll(); } catch (_) {}
alert('Создано тел: ' + count + ' из ${bodies.length}' + (errors.length
  ? '\\nОшибки:\\n' + errors.slice(0, 12).join('\\n') : '\\nСохраните модель в .b3d'));
`;
}
