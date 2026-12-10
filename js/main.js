import { EDGES, matsByKind } from './catalog.js?v=20261028m';
import {
  MODULE_TYPES, BUTT_SIDES, createModule, newId, newProject, buildProject, snapPos, nextFreeX,
  moduleTitle, panelSize, resolveDoors, migrateProject, toggleFront, setAllFronts,
  createLibModule, isLib, moduleRow, listDockSockets, applyDock, nearestDockSide, moduleLocalSize, DEFAULT_MATS,
  localToWorld, th, DEFAULT_EDGE_WIDTH, moduleWallClearance, moduleLocalFootprint, isOutlineModule,
} from './model.js?v=20261210b';
import { loadSamoletIndex, samoletIndex, libGeomTried, libGeom, libPreview, ensureLibGeoms, loadLibGeom, libSpec, findLib } from './samolet.js?v=20261029j';
import { ExplodeView } from './explode.js?v=20261028m';
import { WALL_BY_ID, placeOnWall } from './walls.js?v=20261110a';
import {
  newObstacle, newOpening, ensureAdvancedFields, unifyRoomPlan, syncSimpleAABB,
  ensureCtorIds,
  rectPlan, wallSurvey, setWallLengthAt, roomWallSegments, wallLabel,
  planByLayer, planLayerLabel, insertVertexOnEdge, resetPlanLayerToRect,
  newFeature, featureTitle,
  levelsWithPlans, wallEdgeCount, isOpenRoom, setWallLengthAtLevel, setRoomHeight, applyDrawnRoom,
} from './roomGeom.js?v=20261207b';
import { chainFromPoints, wallPose } from './roomPlan.js?v=20261127n';
import { openPlanEditorGraph } from './planEditorGraph.js?v=20261204e';
const roomWallLabel = (i) => wallLabel(project.room, i);
import { validateFit } from './roomFit.js?v=20261208a';
import {
  showRoomPrompt, renderWallPropsHtml, CONSTRUCTION_CATALOG, CTOR_ICONS, outlinePreview, renderPlanSvg,
} from './roomEdit.js?v=20261210c';
import { DEFAULT_CORNICE_DEPTH, moduleCorniceProfiles } from './sceneParts.js?v=20261210c';
import { loadBrief, saveBrief, buildAiPrompt } from './brief.js?v=20261028m';
import { copyTextFrom } from './copyText.js';
import { loadLlmSettings, saveLlmSettings, listModels } from './llm.js?v=20261028m';
import { planKitchenWithLlm } from './planner.js?v=20261028m';
import { toBazisScript, bazisSmokeTest, bazisExportCheck, resolveSamoletBase, resolveUserCatalogBase } from './bazis.js?v=20261028m';
import { computeSpec, specToCSV, specTo1C } from './report.js?v=20261028m';
import { runCommand } from './commands.js?v=20261028m';
import { loadLibrary, addToLibrary, removeFromLibrary, exportLibraryJSON, importLibraryJSON, libraryByCategory } from './library.js?v=20261028m';
import {
  FIXTURE_CATALOG, FIXTURE_ICONS, createFixture, fixtureTitle, fixtureDims,
  fixturesByCategory, communicationsCatalog, socketBlockCount, socketBlockWidth,
  isWallPlateKind, resolveFixtureType,
} from './fixtures.js?v=20261204b';
import { Viewer } from './viewer.js?v=20261210c';
import { projectFromEkkd } from './ekkd.js?v=20261210c';
import { setupTechEditor } from './techEditor.js?v=20261210f';
import { toBazisSceneScript } from './bazisScene.js?v=20261210c';
import { snapFixture, resolveFixtures, resolveFixture, adaptModule, wallMountAt, wallMountedFixturePose } from './placement.js?v=20261204d';
import {
  loadUserCatalog, userCatalogItems, userCatalogAll, addUserB3dFiles,
  archiveCatalogEntry, deleteUserEntry, isCatalogArchived, catalogArchivedCount,
} from './userCatalog.js?v=20261028m';
import {
  loadHwCatalog, autoFittingsForModule, enrichFitting,
} from './hwCatalog.js?v=20261028m';
import {
  initUserObjects, purgeLegacyFragments, listUserObjects, archivedUserObjectsCount,
  getUserObject, addUserObject, replaceUserObjectMesh, setUserObjectArchived, deleteUserObject,
  readObjSources, exportUserObjectsBlob, importUserObjectsFile,
} from './userObjects.js?v=20261127k';
import { openUserObjectDialog, pickFiles } from './userObjectsUi.js?v=20261127k';
import { gatePage } from './authGate.js?v=20261209';
import { currentUser, hasPermission } from './auth.js?v=20261208';
import {
  loadSiteSettings, applySiteSettingsToDom, applySiteSettingsToProject, getSiteSettings,
} from './siteSettings.js?v=20261127h';

const $ = (s) => document.querySelector(s);
const STORE = 'furniture-constructor-project';
const techId = new URLSearchParams(location.search).get('order');
if (techId) document.querySelector('[data-act="importEkkd"]').dataset.permission = 'orderFiles';
let onTechChange;

let project = migrateProject(techId ? newProject() : load() || demoProject());
let sel = { moduleId: null, panelKey: null, fixtureId: null, obstacleId: null, openingId: null };
let build = null;
let placeEntry = null;
let fixtureCopy = null;
let _selPaintTimer = 0;
const undo = [];
const redo = [];

const emptySel = () => ({ moduleId: null, panelKey: null, fixtureId: null, obstacleId: null, openingId: null });
const viewer = new Viewer($('#viewport'), {
  onPick: (mid, key, fid) => {
    if (fid) { sel = { ...emptySel(), fixtureId: fid }; }
    else if (!mid) { sel = emptySel(); }
    else if (mid !== sel.moduleId) { sel = { ...emptySel(), moduleId: mid }; }
    else { sel = { ...emptySel(), moduleId: mid, panelKey: sel.panelKey === key ? null : key }; }
    softSelect();
  },
  onPickCtor: (kind, id) => {
    sel = {
      ...emptySel(),
      obstacleId: kind === 'obstacle' ? id : null,
      openingId: kind === 'opening' ? id : null,
    };
    softSelect();
  },
  onMoveOpening: (id, offset, sill) => {
    commit();
    const op = (project.room.openings || []).find((q) => q.id === id);
    if (op) {
      if (offset != null) op.offset = offset;
      if (sill != null) op.sill = sill;
    }
    sel = { ...emptySel(), openingId: id };
    refresh();
  },
  onDraggingCtor: (kind, id, fields) => {
    const set = (nid, v) => {
      const el = $('#' + nid);
      if (el && v != null && Number.isFinite(+v)) el.value = Math.round(+v);
    };
    if (kind === 'obstacle') {
      set('ctor_x', fields.x);
      set('ctor_z', fields.z);
      set('ctor_w', fields.w);
      set('ctor_d', fields.d);
      set('ctor_y0', fields.y0);
      set('ctor_y1', fields.y1 ?? (fields.y0 != null && fields.h != null ? +fields.y0 + +fields.h : null));
      set('ctor_rot', fields.rot);
    } else if (kind === 'opening') {
      set('ctor_offset', fields.offset);
      set('ctor_sill', fields.sill);
      set('ctor_width', fields.width);
      set('ctor_height', fields.height);
    }
  },
  onDraggingFixture: (id, fields) => {
    if (!fields) return;
    const set = (nid, v) => {
      const el = $('#' + nid);
      if (el && v != null && Number.isFinite(+v)) el.value = Math.round(+v);
    };
    set('fx_x', fields.x);
    set('fx_z', fields.z);
    set('fx_elev', fields.elev);
    set('fx_rot', fields.rot);
    set('fx_w', fields.w);
    set('fx_h', fields.h);
    set('fx_d', fields.d);
    if (fields.w != null && fields.d != null && Math.abs(+fields.w - +fields.d) < 1) {
      set('fx_diam', Math.max(+fields.w, +fields.d));
    }
  },
  onRotateObstacle: (id, d) => {
    commit();
    const ob = (project.room.obstacles || []).find((q) => q.id === id);
    if (ob) ob.rot = ((+ob.rot || 0) + d) % 360;
    sel = { ...emptySel(), obstacleId: id };
    refresh();
  },
  onPatchObstacle: (id, patch) => {
    commit();
    const ob = (project.room.obstacles || []).find((q) => q.id === id);
    if (!ob || !patch) return;
    if (patch.x != null) ob.x = +patch.x;
    if (patch.z != null) ob.z = +patch.z;
    if (patch.w != null) ob.w = +patch.w;
    if (patch.d != null) ob.d = +patch.d;
    if (patch.y0 != null) ob.y0 = +patch.y0;
    if (patch.y1 != null) ob.y1 = +patch.y1;
    if (patch.rot != null) ob.rot = +patch.rot;
    if (patch.h != null && patch.y1 == null) ob.y1 = (+ob.y0 || 0) + +patch.h;
    sel = { ...emptySel(), obstacleId: id };
    refresh();
  },
  onPatchOpening: (id, patch) => {
    commit();
    const op = (project.room.openings || []).find((q) => q.id === id);
    if (!op || !patch) return;
    if (patch.offset != null) op.offset = +patch.offset;
    if (patch.sill != null) op.sill = +patch.sill;
    if (patch.width != null) op.width = +patch.width;
    if (patch.height != null) op.height = +patch.height;
    sel = { ...emptySel(), openingId: id };
    refresh();
  },
  snap: (id, x, z) => snapPos(project, id, x, z),
  // excludeId = двигаемый модуль; prefer {x,z,elev} — выбор top/bottom/front/back
  dockSockets: (moverId, prefer = null) => listDockSockets(project, {
    excludeId: moverId || sel.moduleId,
    moverId: moverId || sel.moduleId,
    prefer: prefer || null,
  }),
  onDock: (id, socket) => dockModule(id, socket),
  onDockToHost: (moverId, hostId, wx, wz) => {
    const sock = nearestDockSide(project, moverId, hostId, wx, wz);
    if (!sock) {
      log('Нет свободного бока для привязки (другой ряд/поворот или оба бока заняты)', 'err');
      return;
    }
    dockModule(moverId, sock);
  },
  onDockMode: () => {
    $('#btnDock')?.classList.toggle('active', !!viewer.dockMode);
  },
  onDragging: (id, x, z) => {
    const elx = $('#f_x') || $('#outline_x'), elz = $('#f_z') || $('#outline_z');
    if (elx) elx.value = x;
    if (elz) elz.value = z;
  },
  onDraggingCountertop: (patch) => {
    for (const [field, value] of Object.entries(patch)) {
      const input = $(`#top_${field}`);
      if (input) input.value = Math.round(value * 10) / 10;
    }
  },
  onPatchCountertop: (id, patch) => patchCountertop(id, patch),
  onMove: (id, x, z) => {
    commit();
    const m = mod(id);
    if (m) { m.x = x; m.z = z; }
    sel = { moduleId: id, panelKey: null, fixtureId: null };
    refresh();
  },
  onPatchModule: (id, patch) => {
    const m = mod(id);
    if (!m || !patch) return;
    commit();
    if (patch.x != null) m.x = +patch.x;
    if (patch.z != null) m.z = +patch.z;
    if (patch.rot != null) m.rot = ((+patch.rot) % 360 + 360) % 360;
    if (patch.elev != null) m.p.elev = Math.max(0, +patch.elev);
    if (patch.w != null) m.p.width = Math.max(150, +patch.w);
    if (patch.d != null) m.p.depth = Math.max(150, +patch.d);
    if (patch.h != null) m.p.height = Math.max(200, +patch.h);
    sel = { ...emptySel(), moduleId: id };
    refresh();
  },
  /** Двойной клик по размеру на сцене → объект подтягивается к новому значению. */
  onEditDim: (edit, value) => {
    if (!edit) return;
    const v = Math.max(0, Math.round(+value));
    if (!Number.isFinite(v)) return;
    const room = project.room;

    if (edit.kind === 'moduleWallGap') {
      const m = mod(edit.moduleId);
      if (!m) return;
      const gap = moduleWallClearance(room, m, edit.edgeIndex);
      if (!gap) return;
      const free = Math.max(0, gap.length - (gap.end - gap.left));
      const next = Math.min(free, v);
      const target = edit.side === 'left' ? next : free - next;
      const delta = target - gap.left;
      if (Math.abs(delta) >= 0.001) {
        commit();
        m.x = Math.round((+m.x + gap.tx * delta) * 1000) / 1000;
        m.z = Math.round((+m.z + gap.tz * delta) * 1000) / 1000;
      }
      refresh();
      return;
    }

    commit();
    if (edit.kind === 'wallLen') {
      const len = Math.max(50, v);
      if (edit.levelId) setWallLengthAtLevel(room, edit.edgeIndex, edit.levelId, len);
      else setWallLengthAt(room, edit.edgeIndex, 0, len);
      refresh();
      return;
    }

    if (edit.kind === 'roomHeight') {
      setRoomHeight(room, Math.max(2000, v));
      refresh();
      return;
    }

    if (edit.kind === 'modDim') {
      const m = mod(edit.moduleId);
      if (!m) return;
      if (edit.axis === 'w') m.p.width = Math.max(150, v);
      else if (edit.axis === 'd') m.p.depth = Math.max(150, v);
      else if (edit.axis === 'h') m.p.height = Math.max(200, v);
      sel = { ...emptySel(), moduleId: edit.moduleId };
      refresh();
      return;
    }

    if (edit.kind === 'clearH' && edit.move) {
      const mv = edit.move;
      const anchor = +edit.anchorT || 0;
      if (mv.type === 'opening') {
        const op = (room.openings || []).find((q) => q.id === mv.id);
        if (!op) return;
        const w = +op.width || 900;
        if (mv.edge === 'start') op.offset = Math.max(0, Math.round(anchor + v));
        else op.offset = Math.max(0, Math.round(anchor - v - w));
        sel = { ...emptySel(), openingId: op.id };
      } else if (mv.type === 'obstacle') {
        const ob = (room.obstacles || []).find((q) => q.id === mv.id);
        if (!ob) return;
        try {
          const segs = roomWallSegments(room);
          const s = segs.find((seg) => seg.edgeIndex === edit.edgeIndex) || segs[edit.edgeIndex];
          if (!s) return;
          const len = Math.max(1, s.len || Math.hypot(s.x2 - s.x1, s.z2 - s.z1));
          const half = Math.max(+ob.w || 0, +ob.d || 0) * 0.5;
          let along = mv.edge === 'start' ? anchor + v + half : anchor - v - half;
          along = Math.max(half, Math.min(len - half, along));
          const t = along / len;
          const cx = s.x1 + (s.x2 - s.x1) * t;
          const cz = s.z1 + (s.z2 - s.z1) * t;
          const inset = 40;
          const nx = s.nx || 0, nz = s.nz || 0;
          ob.x = Math.round(cx - (+ob.w || 0) / 2 - nx * inset);
          ob.z = Math.round(cz - (+ob.d || 0) / 2 - nz * inset);
          sel = { ...emptySel(), obstacleId: ob.id };
        } catch (_) { /* */ }
      }
      refresh();
      return;
    }

    if (edit.kind === 'clearV') {
      if (edit.type === 'opening') {
        const op = (room.openings || []).find((q) => q.id === edit.id);
        if (!op) return;
        if (edit.edge === 'sill') {
          op.sill = Math.max(0, Math.round((+edit.fixedY || 0) + v));
        } else if (edit.edge === 'top') {
          const sill = +op.sill || 0;
          op.height = Math.max(100, Math.round((+edit.fixedY || 0) - v - sill));
        }
        sel = { ...emptySel(), openingId: op.id };
      } else if (edit.type === 'obstacle') {
        const ob = (room.obstacles || []).find((q) => q.id === edit.id);
        if (!ob) return;
        if (edit.edge === 'sill') {
          const h = Math.max(10, (+ob.y1 || 0) - (+ob.y0 || 0));
          ob.y0 = Math.max(0, Math.round((+edit.fixedY || 0) + v));
          ob.y1 = ob.y0 + h;
        } else if (edit.edge === 'top') {
          ob.y1 = Math.max((+ob.y0 || 0) + 10, Math.round((+edit.fixedY || 0) - v));
        }
        sel = { ...emptySel(), obstacleId: ob.id };
      }
      refresh();
    }
  },
  onPlace: (x, z, wall, y, rot, edgeIndex) => placeModuleAt(x, z, wall, y, rot, edgeIndex),
  previewModule: (x, z, wall, y, rot, edgeIndex) => {
    if (!placeEntry) return null;
    const { pos, params } = modulePlacement(x, z, wall, y, rot, edgeIndex);
    const mat = { ...DEFAULT_MATS, ...placeEntry.mat };
    const module = { type: placeEntry.type, p: params, mat };
    return { ...pos, ...moduleLocalSize(module), ...(params.corner && { outline: moduleLocalFootprint(module) }) };
  },
  onPlaceFixture: (hit, rot) => placeFixtureAt(hit, rot),
  previewFixture: (type, hit, rot) => {
    const pose = snapFixture(project, type, hit.point, { ...hit, rot }, fixtureCopy, build);
    return pose && resolveFixture(project, { ...fixtureCopy, id: '__ghost', type, ...pose }, build);
  },
  onToggleFront: (id, key) => {
    commit();
    const m = mod(id);
    if (!m) return;
    clearTimeout(_selPaintTimer); // не пересобирать сцену во время открытия
    const v = toggleFront(m, key);
    sel = { moduleId: id, panelKey: key, fixtureId: null };
    viewer.sel = sel;
    syncFrontAnim();
    log(`${moduleTitle(m)} · ${key}: ${v > 0.5 ? 'открыт' : 'закрыт'}`, 'ok');
  },
  onRotate: (id, d) => { commit(); const m = mod(id); if (m) m.rot = ((+m.rot || 0) + d) % 360; refresh(); },
  onRotateFixture: (id, d) => {
    const f = project.fixtures.find((q) => q.id === id);
    if (!f || f.wallMount) return;
    commit();
    if (f?.moduleId) f.lrot = ((+f.lrot || 0) + d) % 360;
    else if (f) f.rot = ((+f.rot || 0) + d) % 360;
    refresh();
  },
  onMoveFixture: (id, patch) => {
    const f = project.fixtures.find((q) => q.id === id);
    if (!f || !patch) return;
    commit();
    if (f.wallMount) {
      if (patch.elev != null) f.elev = +patch.elev;
      if (patch.x != null || patch.z != null) {
        const edgeIndex = project.room.wallIds.indexOf(f.wallMount.wallId);
        const mount = wallMountAt(project.room, edgeIndex, { x: patch.x ?? f.x, z: patch.z ?? f.z });
        if (mount) f.wallMount = mount;
      }
      refresh();
      return;
    }
    if (patch.x != null) f.x = +patch.x;
    if (patch.z != null) f.z = +patch.z;
    if (patch.elev != null) f.elev = +patch.elev;
    if (patch.rot != null) f.rot = +patch.rot;
    if (patch.rx != null) f.rx = +patch.rx;
    if (patch.rz != null) f.rz = +patch.rz;
    refresh();
  },
  onResizeFixture: (id, patch) => {
    const f = project.fixtures.find((q) => q.id === id);
    if (!f || !patch) return;
    commit();
    if (f.type === 'userobj' && f.keepRatio !== false) {
      // одна ось задаёт масштаб — берём ту, что изменилась сильнее
      let k = 1, best = 0;
      for (const ax of ['w', 'h', 'd']) {
        if (patch[ax] == null || !(+f[ax] > 0)) continue;
        const r = +patch[ax] / +f[ax];
        if (Math.abs(Math.log(r)) > best) { best = Math.abs(Math.log(r)); k = r; }
      }
      f.w = Math.max(8, Math.round(+f.w * k));
      f.h = Math.max(10, Math.round(+f.h * k));
      f.d = Math.max(4, Math.round(+f.d * k));
    } else {
      if (patch.w != null) f.w = +patch.w;
      if (patch.d != null) f.d = +patch.d;
      if (patch.h != null) f.h = +patch.h;
    }
    if (patch.elev != null) f.elev = +patch.elev;
    if (patch.x != null) f.x = +patch.x;
    if (patch.z != null) f.z = +patch.z;
    if (patch.rot != null) f.rot = +patch.rot;
    if (patch.rx != null) f.rx = +patch.rx;
    if (patch.rz != null) f.rz = +patch.rz;
    refresh();
  },
  onCancelPlace: () => { placeEntry = null; fixtureCopy = null; viewer.setMode('select'); updateModeBadge(); },
});
window.__viewer = viewer;

function demoProject() {
  const p = newProject();
  p.name = 'Кухня (пример)';
  p.room.length = 4000; p.room.depth = 3200;
  let x = 0;
  for (const [t, w] of [['tall', 600], ['base_drawers', 600], ['sink', 800], ['base', 600], ['base', 400]]) {
    p.modules.push(createModule(t, x, { width: w }, {}, { x, z: 0, rot: 0 }));
    x += w;
  }
  [[600, 600], [1200, 800], [2000, 600], [2600, 400]].forEach(([ox, w]) => {
    p.modules.push(createModule('wall', ox, { width: w }, {}, { x: ox, z: 0, rot: 0 }));
  });
  const bind = (type, mod) => {
    const s = snapFixture(p, type, { x: mod.x + mod.p.width / 2, y: 0, z: 200 }, { moduleId: mod.id });
    p.fixtures.push({ ...createFixture(type), ...s, module: undefined });
  };
  bind('sink_single', p.modules[2]);
  bind('mixer_chrome', p.modules[2]);
  bind('hob_60', p.modules[3]);
  p.fixtures.push(createFixture('socket_block', 2300, 0, 0, 1100));
  p.fixtures.push(createFixture('pipe_water', 1300, 30, 0, 0));
  return p;
}

function load() { try { return JSON.parse(localStorage.getItem(STORE)); } catch { return null; } }
function save() {
  if (techId) onTechChange?.();
  else localStorage.setItem(STORE, JSON.stringify(project));
}
/** Снимок сцены перед изменением. Любое действие на сцене через commit() попадает в Ctrl+Z / Ctrl+Y. */
function commit() {
  undo.push(JSON.stringify(project));
  if (undo.length > 80) undo.shift();
  redo.length = 0;
}
function restoreSnapshot(s) {
  project = migrateProject(JSON.parse(s));
  sel = emptySel();
  placeEntry = null;
  fixtureCopy = null;
  placeCtorEntry = null;
  viewer.setMode?.('select');
  refresh();
}
function doUndo() {
  if (!undo.length) { log('Нечего отменять', 'warn'); return; }
  redo.push(JSON.stringify(project));
  if (redo.length > 80) redo.shift();
  restoreSnapshot(undo.pop());
  log('Отменено (Ctrl+Z)');
}
function doRedo() {
  if (!redo.length) { log('Нечего повторять', 'warn'); return; }
  undo.push(JSON.stringify(project));
  if (undo.length > 80) undo.shift();
  restoreSnapshot(redo.pop());
  log('Повторено (Ctrl+Y)');
}
const mod = (id) => project.modules.find((m) => m.id === id);
const fix = (id) => project.fixtures.find((f) => f.id === id);

function log(text, cls = '') {
  const d = document.createElement('div');
  d.className = cls; d.textContent = text;
  $('#log').appendChild(d);
  $('#log').scrollTop = 1e9;
}

function updateModeBadge() {
  const el = $('#modeBadge');
  if (viewer.mode === 'place') el.textContent = `Постановка: ${placeEntry?.name || ''} · R поворот`;
  else if (viewer.mode === 'placeFixture') {
    const title = FIXTURE_CATALOG[viewer.placeFixture]?.title || '';
    el.textContent = `Объект: ${title} · R поворот`;
  } else if (viewer.mode === 'placeSurface') {
    const data = viewer.surfacePlacement;
    const tip = !data.newObject ? '' : data.surface === 'wall' ? ' · Клик по стене'
      : data.kind === 'countertop' ? '' : ' · Alt — стыковка к стене';
    el.textContent = data.title + tip;
  } else if (viewer.mode === 'placeCtor') {
    const c = placeCtorEntry || viewer.placeCtor;
    el.textContent = 'Конструкция: ' + (c?.title || '') + ' · Esc';
  } else el.textContent = '';
}

function modulePlacement(x, z, wall, y, rot, edgeIndex) {
  const params = { ...MODULE_TYPES[placeEntry.type]?.p, ...placeEntry.p };
  let r = rot ?? 0;
  const center = localToWorld({ x, z, rot: r }, params.width / 2, 0, 0);
  let px = x - (center.x - x), pz = z - (center.z - z);
  const seg = edgeIndex != null ? roomWallSegments(project.room).find((s) => s.edgeIndex === +edgeIndex) : null;
  if (seg) {
    const p = wallPose(seg, x, z, +params.width);
    px = p.x; pz = p.z; r = p.rot;
  } else if (wall === 'back') { r = 0; pz = 0; }
  else if (wall === 'front') { r = 180; pz = project.room.depth - (+params.depth); }
  else if (wall === 'left') { r = 90; px = x; pz = z - params.width / 2; }
  else if (wall === 'right') { r = 270; px = x - (+params.depth); pz = z - params.width / 2; }
  const row = placeEntry.type === 'lib' ? params.row : MODULE_TYPES[placeEntry.type]?.row;
  if (row === 'wall' && wall && !placeEntry.copy) {
    params.elev = Math.max(0, Math.round(y - params.height / 2));
  }
  const pos = { x: Math.round(px), z: Math.round(pz), rot: r };
  return { pos, params };
}

function placeModuleAt(x, z, wall, y, rot, edgeIndex = null) {
  if (!placeEntry) return;
  const { pos, params } = modulePlacement(x, z, wall, y, rot, edgeIndex);
  commit();
  const m = placeEntry.copy
    ? { ...placeEntry.copy, ...pos, id: newId(), p: params }
    : placeEntry.type === 'lib'
      ? createLibModule(placeEntry.entry, { ...pos, elev: params.elev })
      : createModule(placeEntry.type, pos.x, params, placeEntry.mat || {}, pos);
  if (!placeEntry.copy && params.corner) m.name = placeEntry.name;
  project.modules.push(m);
  sel = { moduleId: m.id, panelKey: null, fixtureId: null };
  viewer.setMode('select');
  placeEntry = null;
  updateModeBadge();
  log(`Поставлен: ${moduleTitle(m)}`, 'ok');
  refresh();
}

function placeFixtureAt(hit, rot) {
  const type = viewer.placeFixture;
  if (!type) return;
  const def = FIXTURE_CATALOG[type];
  const s = snapFixture(project, type, hit.point, { ...hit, rot }, fixtureCopy, build);
  if (!s) { log('Выберите стену, на которой помещается объект', 'warn'); return; }
  const needsModule = def.kind === 'sink' || def.kind === 'mixer' || ['hob_60', 'oven_60', 'dishwasher_60'].includes(type);
  if (needsModule && !s.moduleId) {
    log(`${def.title}: наведите курсор на подходящий модуль (нижний${type === 'oven_60' || type === 'dishwasher_60' ? ' или пенал' : ''})`, 'err');
    return;
  }
  commit();
  const { module: target, ...fields } = s;
  const created = createFixture(type);
  const f = { ...created, ...fixtureCopy, ...fields, id: created.id };
  if (!fields.wallMount) delete f.wallMount;
  project.fixtures.push(f);
  if (target) {
    const note = adaptModule(type, target);
    log(`${def.title} > модуль ${project.modules.indexOf(target) + 1} (${moduleTitle(target)}), по центру${note ? '; ' + note : ''}`, 'ok');
    if (def.w > +target.p.width) log(`Внимание: ${def.title} (${def.w} мм) шире модуля (${target.p.width} мм)`, 'err');
  } else {
    log(`Поставлен объект: ${fixtureTitle(f)}`, 'ok');
  }
  sel = { moduleId: null, panelKey: null, fixtureId: f.id };
  viewer.setMode('select');
  fixtureCopy = null;
  updateModeBadge();
  refresh();
  try { renderUserObjectsLib(); } catch (_) {}
}

/** Поля экземпляра своего объекта из записи каталога. */
function userObjFixtureFields(e) {
  if (!e) return {};
  return {
    objId: e.id,
    name: e.title,
    place: e.place === 'wall' ? 'wall' : 'floor',
    w: Math.round(+e.w) || 100,
    h: Math.round(+e.h) || 100,
    d: Math.round(+e.d) || 100,
    mirror: false,
    color: '',
    keepRatio: true,
  };
}

let geomLoading = false;
/** Обновить цели анимации фасадов без полной пересборки мешей (плавное открытие). */
function syncFrontAnim() {
  build = buildProject(project);
  viewer.syncOpenTargets(build);
  renderProps();
  save();
}

/** Смена выделения: props сразу; тяжёлый render — с задержкой (иначе срывается double-tap). */
function softSelect() {
  if (!build) { refresh(); return; }
  viewer.sel = sel;
  viewer._refreshHighlights?.();
  const m = sel.moduleId && mod(sel.moduleId);
  if (m && isLib(m) && !libGeom(m.lib.n)) {
    loadLibGeom(m.lib.n).then(() => { refresh(); });
    renderProps();
    return;
  }
  renderProps();
  clearTimeout(_selPaintTimer);
  _selPaintTimer = setTimeout(() => {
    if (!build) return;
    viewer.render(build, sel, resolveFixtures(project, build));
    viewer._refreshHighlights?.();
    viewer.syncOpenTargets(build);
    renderIssues();
  }, 320);
}

function refresh() {
  project = migrateProject(project);
  // импорт .fr3d упразднён — старые фрагменты убираем из проекта
  if (project.fixtures?.some((f) => f.type === 'fragment')) {
    project.fixtures = project.fixtures.filter((f) => f.type !== 'fragment');
  }
  ensureCtorIds(project.room);
  if (sel.moduleId && !mod(sel.moduleId) && !String(sel.moduleId).startsWith('__top')) {
    sel = { ...sel, moduleId: null, panelKey: null };
  }
  if (sel.obstacleId && !(project.room.obstacles || []).some((q) => q.id === sel.obstacleId)) {
    sel = { ...sel, obstacleId: null };
  }
  if (sel.openingId && !(project.room.openings || []).some((q) => q.id === sel.openingId)) {
    sel = { ...sel, openingId: null };
  }
  const orphans = project.fixtures.filter((f) => f.moduleId && !mod(f.moduleId));
  if (orphans.length) {
    project.fixtures = project.fixtures.filter((f) => !orphans.includes(f));
    log(`Удалены объекты удалённого модуля: ${orphans.map(fixtureTitle).join(', ')}`);
  }
  if (!geomLoading && project.modules.some((m) => isLib(m) && !libGeomTried(m.lib.n))) {
    geomLoading = true;
    ensureLibGeoms(project.modules).finally(() => { geomLoading = false; refresh(); });
  }
  for (const f of project.fixtures) {
    if (!f.wallMount) continue;
    const pose = wallMountedFixturePose(project.room, f);
    if (pose) Object.assign(f, pose);
    else if (!project.room.wallIds.includes(f.wallMount.wallId)) {
      delete f.wallMount;
      f.edgeIndex = null;
      f.nx = null;
      f.nz = null;
      log(`Стена удалена. «${fixtureTitle(f)}» оставлен на прежнем месте.`, 'warn');
    }
  }
  build = buildProject(project);
  viewer.setRoom(project.room);
  viewer.applyLighting(project.lighting);
  viewer.render(build, sel, resolveFixtures(project, build));
  viewer.setFixturesVisible(project.showFixtures !== false);
  $('#roomShow').value = project.room.show || 'auto';
  $('#fixShow').checked = project.showFixtures !== false;
  syncWallLabelsForm();
  syncWallViewButtons();
  if ($('#dimMode')) {
    $('#dimMode').value = project.room.dimMode || viewer.dimMode || 'basic';
    viewer.setDimMode($('#dimMode').value);
  }
  try { if (typeof renderPlanEditor === 'function') renderPlanEditor(); } catch(_){}
  try { if (typeof renderConstructionsLib === 'function') renderConstructionsLib(); } catch(_){}
  try { if (typeof renderCommLib === 'function') renderCommLib(); } catch(_){}
  try { if (typeof renderUserObjectsLib === 'function') renderUserObjectsLib(); } catch(_){}
  try { if (typeof syncLayersForm === 'function') syncLayersForm(); } catch(_){}
  try { if (typeof renderWallPropsPanel === 'function') renderWallPropsPanel(); } catch(_){}
  renderFeatures();
  viewer.syncOpenTargets(build);
  renderProps();
  renderIssues();
  renderOpenings();
  syncRoomForm();
  syncLightForm();
  const spec = computeSpec(project, build);
  const fixSum = project.fixtures.reduce((s, f) => s + (FIXTURE_CATALOG[f.type]?.price || 0), 0);
  $('#total').textContent = `${spec.panelCount} дет. · ${(spec.total + fixSum).toLocaleString('ru-RU')} ₽`;
  $('#prjName').value = project.name;
  $('#topOn').checked = !!project.settings.countertop;
  $('#topMat').value = project.settings.topMat;
  save();
}

// ---------- Вкладки ----------
document.querySelectorAll('.tab').forEach((t) => {
  t.onclick = () => {
    if (t.hidden || t.hasAttribute('data-denied') || getComputedStyle(t).display === 'none') return;
    document.querySelectorAll('.tab').forEach((x) => {
      x.classList.remove('active');
      x.setAttribute('aria-selected', 'false');
    });
    document.querySelectorAll('.tab-pane').forEach((x) => x.classList.remove('active'));
    t.classList.add('active');
    t.setAttribute('aria-selected', 'true');
    $('#tab-' + t.dataset.tab).classList.add('active');
    // план SVG рисуется с clientWidth — после показа вкладки пересчитать fit
    if (t.dataset.tab === 'room') {
      requestAnimationFrame(() => {
        try { renderPlanEditor(); } catch (_) {}
      });
    }
  };
});

// ---------- Библиотека ----------
function renderLibrary() {
  const lib = loadLibrary();
  const byCat = libraryByCategory(lib);
  const el = $('#library');
  el.innerHTML = '';
  for (const [cat, items] of byCat) {
    const h = document.createElement('h4');
    h.textContent = cat;
    el.appendChild(h);
    for (const e of items) {
      const b = document.createElement('button');
      b.textContent = (e.system ? '' : '? ') + e.name + (e.p?.width ? ` ${e.p.width}` : '');
      b.title = 'Клик — поставить по плоскости';
      b.onclick = () => {
        placeEntry = e;
        viewer.setMode('place');
        updateModeBadge();
        log(`Режим постановки: ${e.name}. Кликните по полу или стене.`, 'ok');
      };
      if (!e.system) {
        b.oncontextmenu = (ev) => {
          ev.preventDefault();
          if (confirm(`Удалить «${e.name}» из библиотеки?`)) {
            removeFromLibrary(e.id);
            renderLibrary();
          }
        };
      }
      el.appendChild(b);
    }
  }
}

function startPlaceFixture(e, copy = null) {
  fixtureCopy = copy;
  viewer.setMode('placeFixture', e.id);
  if (copy) viewer.placeRot = +copy.rot || 0;
  updateModeBadge();
  try { renderCommLib(); } catch (_) {}
  try { renderUserObjectsLib(); } catch (_) {}
  const intoModule = e.kind === 'sink' || e.kind === 'mixer'
    || ['hob_60', 'oven_60', 'dishwasher_60', 'microwave', 'hood_60'].includes(e.id);
  const onWall = e.kind === 'socket' || e.kind === 'vent' || e.place === 'wall';
  log(`Постановка: ${e.title}. ${intoModule ? 'Наведите на модуль — встанет по его центру (зелёный призрак).' : onWall ? 'Кликните по стене.' : e.kind === 'pipe' ? 'Кликните по полу.' : 'Кликните по полу/стене.'}`, 'ok');
}

function startPlaceUserObject(entry) {
  if (!entry) return;
  startObjPlacement({ type: 'userobj', ...userObjFixtureFields(entry) }, true);
}

let showArchivedUserObjects = false;

function renderUserObjectsLib() {
  const el = $('#userObjLib');
  if (!el) return;
  const items = listUserObjects({ archived: showArchivedUserObjects });
  const archN = archivedUserObjectsCount();
  const archBtn = $('#uoArchToggle');
  if (archBtn) {
    archBtn.textContent = showArchivedUserObjects ? '← К каталогу' : `Архив (${archN})`;
    archBtn.disabled = !showArchivedUserObjects && !archN;
  }
  const active = viewer.surfacePlacement?.source.objId;
  if (!items.length) {
    el.innerHTML = `<p class="muted" style="grid-column:1/-1">${showArchivedUserObjects ? 'Архив пуст.' : 'Каталог пуст — нажмите «Загрузить OBJ…».'}</p>`;
    return;
  }
  let lastCat = null;
  el.innerHTML = items.map((c) => {
    const cat = c.category || 'Без категории';
    const head = cat !== lastCat ? `<h4 class="uo-cat">${escHtml(cat)}</h4>` : '';
    lastCat = cat;
    return `${head}
    <div class="ctor-card uo-card${active === c.id ? ' active' : ''}" data-uo="${c.id}" role="button" tabindex="0"${showArchivedUserObjects ? '' : ' title="Клик — поставить на сцену"'}>
      <div class="ctor-ico">${c.thumb ? `<img alt="" src="${c.thumb}">` : ''}</div>
      <div class="ctor-title">${escHtml(c.title)}</div>
      <div class="muted">${c.w}×${c.h}×${c.d} · ${c.place === 'wall' ? 'стена' : 'пол'}</div>
      <div class="uo-card-actions">
        ${showArchivedUserObjects
          ? '<button type="button" data-uo-act="restore" title="Вернуть в каталог">Вернуть</button>'
          : `<button type="button" data-uo-act="replace" title="Заменить 3D-модель">Заменить</button>
             <button type="button" data-uo-act="archive" title="Убрать в архив">В архив</button>`}
        <button type="button" data-uo-act="delete" class="danger" title="Удалить навсегда">×</button>
      </div>
    </div>`;
  }).join('');
  el.querySelectorAll('[data-uo]').forEach((node) => {
    const id = node.dataset.uo;
    node.onclick = (e) => {
      const act = e.target.closest?.('[data-uo-act]')?.dataset.uoAct;
      if (act) { e.stopPropagation(); userObjectAction(act, id); return; }
      if (!showArchivedUserObjects) startPlaceUserObject(getUserObject(id));
    };
    node.onkeydown = (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && !showArchivedUserObjects) {
        e.preventDefault();
        startPlaceUserObject(getUserObject(id));
      }
    };
  });
}

const userObjUses = (id) => (project.fixtures || []).filter((f) => f.type === 'userobj' && f.objId === id);

async function userObjectAction(act, id) {
  const it = getUserObject(id);
  if (!it) return;
  try {
    if (act === 'archive') {
      await setUserObjectArchived(id, true);
      if (viewer.surfacePlacement?.source.objId === id) { viewer.setMode('select'); updateModeBadge(); }
      log(`«${it.title}» — в архиве. На сцене остаётся; вернуть — кнопка «Архив».`, 'ok');
    } else if (act === 'restore') {
      await setUserObjectArchived(id, false);
      log(`«${it.title}» возвращён в каталог`, 'ok');
    } else if (act === 'replace') {
      const files = await pickFiles('.obj,.mtl,.zip,.png,.jpg,.jpeg,.webp,.bmp');
      if (!files.length) return;
      const [src] = await readObjSources(files);
      const res = await openUserObjectDialog(src, it);
      if (!res) return;
      const { item, old } = await replaceUserObjectMesh(id, res.meta, res.meshRec);
      // экземпляры на сцене сохраняют свой масштаб относительно модели
      const uses = userObjUses(id);
      if (uses.length) commit();
      for (const f of uses) {
        f.w = Math.round(item.w * (+f.w || old.w) / (old.w || 1));
        f.h = Math.round(item.h * (+f.h || old.h) / (old.h || 1));
        f.d = Math.round(item.d * (+f.d || old.d) / (old.d || 1));
        if (!f.name || f.name === old.title) f.name = item.title;
      }
      log(`Модель «${item.title}» заменена${uses.length ? `, обновлено на сцене: ${uses.length}` : ''}`, 'ok');
    } else if (act === 'delete') {
      const uses = userObjUses(id);
      const msg = uses.length
        ? `Удалить «${it.title}» навсегда? Он стоит на сцене (${uses.length} шт.) — эти экземпляры тоже будут удалены.`
        : `Удалить «${it.title}» из каталога навсегда?`;
      if (!confirm(msg)) return;
      await deleteUserObject(id);
      if (uses.length) {
        commit();
        project.fixtures = project.fixtures.filter((f) => !uses.includes(f));
        if (sel.fixtureId && uses.some((f) => f.id === sel.fixtureId)) sel.fixtureId = null;
      }
      if (viewer.surfacePlacement?.source.objId === id) { viewer.setMode('select'); updateModeBadge(); }
      log(`«${it.title}» удалён из каталога`, 'ok');
    }
  } catch (err) {
    log('Мои объекты: ' + (err?.message || err), 'err');
  }
  renderUserObjectsLib();
  refresh();
}

async function uploadUserObjects(files) {
  if (!files.length) return;
  const sources = await readObjSources(files);
  let n = 0;
  for (const src of sources) {
    const res = await openUserObjectDialog(src);
    if (!res) continue;
    const item = await addUserObject(res.meta, res.meshRec);
    n++;
    log(`В каталог добавлен «${item.title}» (${item.w}×${item.h}×${item.d} мм)`, 'ok');
  }
  if (n) { showArchivedUserObjects = false; renderUserObjectsLib(); }
}

/** Ближайшая стена к точке: проекция на стену, нормаль внутрь помещения, поворот «лицом в комнату». */
function nearestWallPose(x, z) {
  const segs = roomWallSegments(project.room);
  if (!segs.length) return null;
  const cx = segs.reduce((s, q) => s + q.midX, 0) / segs.length;
  const cz = segs.reduce((s, q) => s + q.midZ, 0) / segs.length;
  let best = null;
  for (const s of segs) {
    const tx = (s.x2 - s.x1) / s.len, tz = (s.z2 - s.z1) / s.len;
    const t = Math.max(0, Math.min(s.len, (x - s.x1) * tx + (z - s.z1) * tz));
    const px = s.x1 + tx * t, pz = s.z1 + tz * t;
    const dist = Math.hypot(x - px, z - pz);
    if (!best || dist < best.dist) {
      let nx = -s.nx, nz = -s.nz;
      if ((cx - px) * nx + (cz - pz) * nz < 0) { nx = -nx; nz = -nz; }
      best = { dist, px, pz, nx, nz };
    }
  }
  best.rot = Math.round((Math.atan2(best.nx, best.nz) * 180) / Math.PI + 360) % 360;
  return best;
}

function renderFixturesLib() {
  const el = $('#fixturesLib');
  el.innerHTML = '';
  for (const [cat, items] of fixturesByCategory()) {
    if (cat === 'Коммуникации') continue; // превью во вкладке «Помещение»
    const h = document.createElement('h4');
    h.textContent = cat;
    el.appendChild(h);
    for (const e of items) {
      const b = document.createElement('button');
      b.textContent = e.title;
      b.onclick = () => startPlaceFixture(e);
      el.appendChild(b);
    }
  }
}

function renderCommLib() {
  const el = $('#commLib');
  if (!el) return;
  const items = communicationsCatalog();
  const activeId = viewer.mode === 'placeFixture' ? viewer.placeFixture : null;
  el.innerHTML = items.map((c) => `
    <button type="button" class="ctor-card${activeId === c.id ? ' active' : ''}" data-comm="${c.id}">
      <div class="ctor-ico">${FIXTURE_ICONS[c.id] || ''}</div>
      <div class="ctor-title">${c.title}</div>
      <div class="muted">${c.place === 'wall' ? 'на стену' : 'на пол'}</div>
    </button>`).join('');
  el.querySelectorAll('[data-comm]').forEach((node) => {
    node.onclick = () => {
      const c = items.find((q) => q.id === node.dataset.comm);
      if (c) startPlaceFixture(c);
    };
  });
  const outlines = $('#commOutlines');
  outlines.hidden = !techId;
  for (const card of outlines.querySelectorAll('[data-leg-outline]')) {
    card.onclick = () => {
      const input = $('#commLegHeight');
      if (!input.reportValidity() || !Number.isFinite(input.valueAsNumber)) return input.focus();
      const type = card.dataset.legOutline;
      const legHeight = input.valueAsNumber;
      startOutlinePlacement(type, card.textContent, { height: MODULE_TYPES[type].p.height + legHeight, legHeight });
    };
  }
}

// ---------- Библиотека «Самолет» ----------
const SAM_PAGE = 60;
let samShown = SAM_PAGE, samActive = null;
const previewQueue = [];
let previewBusy = false;

function pumpPreviews() {
  if (previewBusy) return;
  const job = previewQueue.shift();
  if (!job) return;
  previewBusy = true;
  libPreview(job.n).then((url) => {
    if (url && job.el.isConnected) job.el.innerHTML = `<img alt="" src="${url}">`;
  }).catch(() => {}).finally(() => { previewBusy = false; setTimeout(pumpPreviews, 0); });
}
const previewObserver = new IntersectionObserver((entries) => {
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    previewObserver.unobserve(en.target);
    previewQueue.push({ n: +en.target.dataset.n, el: en.target });
  }
  pumpPreviews();
}, { root: null, rootMargin: '200px' });

function samShowArchived() {
  return !!$('#samShowArchived')?.checked;
}

function samMergedItems() {
  const idx = samoletIndex();
  const showArch = samShowArchived();
  const base = (idx?.items || []).map((e) => ({
    ...e,
    archived: isCatalogArchived(e.n),
  })).filter((e) => showArch || !e.archived);
  const mine = userCatalogItems({ includeArchived: showArch });
  return base.concat(mine);
}

function samFiltered() {
  const words = $('#samSearch').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const cat = $('#samCat').value, dec = $('#samDecor').value;
  return samMergedItems().filter((i) => (!cat || i.cat === cat) && (!dec || i.decor === dec)
    && words.every((w) => `${i.art} ${i.code} ${i.title} ${Math.round(i.w)}`.toLowerCase().includes(w)));
}

function renderSamolet(reset = true) {
  const idx = samoletIndex();
  if (!idx && !userCatalogAll().length) return;
  if (reset) samShown = SAM_PAGE;
  const list = samFiltered();
  const grid = $('#samGrid');
  grid.innerHTML = '';
  for (const e of list.slice(0, samShown)) {
    const card = document.createElement('div');
    const mine = !!e.user;
    const archived = !!e.archived || isCatalogArchived(e.n);
    card.className = 'sam-card'
      + (samActive === e.n ? ' active' : '')
      + (mine ? ' user' : '')
      + (archived ? ' archived' : '');
    card.title = `${e.art}\n${e.title} · ${Math.round(e.w)}×${Math.round(e.h)}×${Math.round(e.d)}\nКод: ${e.code || '—'}\nФурнитура: ${e.nHw ?? '—'} поз.${e.geom === 'box' ? '\nГеометрия: габарит (в Базис уйдёт полный .b3d)' : ''}${mine ? '\nМой .b3d' : ''}${archived ? '\nВ архиве' : ''}`;
    card.innerHTML = `<div class="pv" data-n="${e.n}">…</div>
      <div class="art">${e.art}</div>
      <div class="sub">${Math.round(e.w)}×${Math.round(e.h)}×${Math.round(e.d)}${e.code ? ` · код ${e.code}` : ''}</div>
      ${e.geom === 'box' ? '<div class="box-only">габарит</div>' : ''}
      ${mine ? '<div class="badge-mine">мой' + (archived ? ' · архив' : '') + '</div>' : (archived ? '<div class="badge-mine">архив</div>' : '')}
      <div class="acts">
        <button type="button" data-act="arch" title="${archived ? 'Вернуть в список' : 'Скрыть из списка (архив)'}">${archived ? 'вернуть' : 'архив'}</button>
        ${mine ? '<button type="button" data-act="del" title="Удалить из каталога навсегда">удалить</button>' : ''}
      </div>`;
    card.onclick = () => startLibPlace(e);
    card.querySelector('[data-act="arch"]').onclick = (ev) => {
      ev.stopPropagation();
      const toArch = !archived;
      archiveCatalogEntry(e, toArch);
      renderSamolet(false);
      log(toArch ? `В архиве (скрыт): ${e.art}` : `Вернул в список: ${e.art}`, 'ok');
    };
    const delBtn = card.querySelector('[data-act="del"]');
    if (delBtn) {
      delBtn.onclick = (ev) => {
        ev.stopPropagation();
        if (!confirm(`Удалить «${e.art}» из каталога навсегда?\nФайл .b3d на диске не трогаем.`)) return;
        deleteUserEntry(e.n);
        if (samActive === e.n) samActive = null;
        renderSamolet();
        log(`Удалён из каталога: ${e.art}`, 'ok');
      };
    }
    grid.appendChild(card);
    previewObserver.observe(card.querySelector('.pv'));
  }
  const mineN = userCatalogAll().length;
  const mineVis = userCatalogItems({ includeArchived: samShowArchived() }).length;
  const archN = catalogArchivedCount();
  const samVisible = (idx?.items || []).filter((i) => samShowArchived() || !isCatalogArchived(i.n)).length;
  const total = samVisible + mineVis;
  const full = idx?.full || 0;
  $('#samInfo').textContent = `Найдено: ${list.length} из ${total}`
    + (idx ? ` (Самолет: ${samVisible}/${idx.count}, полная геом.: ${full}` : ' (')
    + (mineN ? `; мои: ${mineN}` : '')
    + (archN ? `; в архиве: ${archN}` : '')
    + ')';
  $('#samMore').hidden = list.length <= samShown;
}

function startLibPlace(e) {
  samActive = e.n;
  loadLibGeom(e.n);
  const m = createLibModule(e);
  placeEntry = { type: 'lib', name: e.art, entry: e, p: m.p };
  viewer.setMode('place');
  updateModeBadge();
  document.querySelectorAll('.sam-card').forEach((c) => c.classList.toggle('active', +c.querySelector('.pv').dataset.n === e.n));
  log(`Постановка: ${e.art}. Кликните по полу или стене.`, 'ok');
}

function refreshSamCats(idx) {
  const cats = new Set((idx?.items || []).map((i) => i.cat));
  for (const e of userCatalogAll()) cats.add(e.cat || 'Мои');
  cats.add('Мои');
  const cur = $('#samCat').value;
  $('#samCat').innerHTML = '<option value="">Все категории</option>' + [...cats].map((c) => `<option>${c}</option>`).join('');
  if (cur && [...cats].includes(cur)) $('#samCat').value = cur;
}

async function initSamolet() {
  try {
    loadUserCatalog();
    const idx = await loadSamoletIndex();
    refreshSamCats(idx);
    $('#samDecor').innerHTML = '<option value="">Все декоры</option>' + Object.keys(idx.decors || {}).map((d) => `<option>${d}</option>`).join('');
    $('#samPath').value = project.settings.samoletPath || idx.source || '';
    if ($('#samUserPath')) $('#samUserPath').value = project.settings.userCatalogPath || '';
    if ($('#furnPath')) $('#furnPath').value = project.settings.furniturePath || '';
    renderSamolet();
  } catch (err) {
    loadUserCatalog();
    refreshSamCats(null);
    if ($('#samUserPath')) $('#samUserPath').value = project.settings.userCatalogPath || '';
    if ($('#furnPath')) $('#furnPath').value = project.settings.furniturePath || '';
    renderSamolet();
    $('#samInfo').textContent = 'Каталог линейки не загружен: ' + err.message + (userCatalogAll().length ? ' (мои .b3d доступны)' : '');
  }
}
$('#catLine')?.addEventListener('change', () => {
  const line = $('#catLine').value;
  log(line === 'samolet' ? 'Линейка: Самолет' : `Линейка: ${line}`, 'ok');
  renderSamolet();
});
$('#samSearch').oninput = () => renderSamolet();
$('#samCat').onchange = () => renderSamolet();
$('#samDecor').onchange = () => renderSamolet();
$('#samShowArchived')?.addEventListener('change', () => renderSamolet());
$('#samMore').onclick = () => { samShown += SAM_PAGE; renderSamolet(false); };
$('#samPath').onchange = (e) => { project.settings.samoletPath = e.target.value.trim(); save(); log('Папка .b3d линейки для Базиса: ' + project.settings.samoletPath, 'ok'); };
$('#samUserPath')?.addEventListener('change', (e) => {
  project.settings.userCatalogPath = e.target.value.trim();
  save();
  log('Папка моих .b3d для Базиса: ' + project.settings.userCatalogPath, 'ok');
});
$('#furnPath')?.addEventListener('change', (e) => {
  project.settings.furniturePath = e.target.value.trim();
  save();
  log('Папка .f3d фурнитуры для Базиса: ' + project.settings.furniturePath, 'ok');
});
$('#samAddB3d')?.addEventListener('click', () => $('#samAddB3dInput')?.click());
$('#samAddB3dInput')?.addEventListener('change', (e) => {
  const files = [...(e.target.files || [])];
  e.target.value = '';
  if (!files.length) return;
  const added = addUserB3dFiles(files);
  if (!added.length) { log('Нет файлов .b3d', 'err'); return; }
  refreshSamCats(samoletIndex());
  renderSamolet();
  log(`Добавлено в каталог: ${added.length} шт. Укажите «Папка моих .b3d» — ту же папку, где лежат файлы на диске.`, 'ok');
  if (!project.settings.userCatalogPath) {
    alert('Файлы добавлены в каталог.\n\nУкажите ниже «Папка моих .b3d» — абсолютный путь к папке, где лежат эти .b3d на диске (браузер не отдаёт полный путь). Нужно для выгрузки в Базис.');
  }
});

// ---------- Пример кухни Самолет (первый демо-ряд вдоль стены A) ----------
async function samoletKitchen() {
  await loadSamoletIndex();
  const p = newProject();
  p.name = 'Кухня Самолет (пример)';
  p.room.length = 4000;
  p.room.depth = 3200;
  p.room.height = 2700;
  p.room.openings = [
    { id: 'op1', wall: 'right', type: 'window', offset: 1000, width: 1200, sill: 900, height: 1400 },
    { id: 'op2', wall: 'front', type: 'door', offset: 600, width: 900, sill: 0, height: 2100 },
  ];
  const put = (re, w, hand, x, elev) => {
    const e = findLib(re, w, hand);
    if (!e) { log(`Пример кухни: не найден ${re} ${w}`, 'err'); return null; }
    const m = createLibModule(e, { x, z: 0, rot: 0, ...(elev != null ? { elev } : {}) });
    p.modules.push(m);
    return m;
  };
  // Нижний ряд: пенал | 400 | мойка 800 | духовка 600 | 600 | 400 | 600
  put(/^Н-ХД-2-2040х600х560/, 600, 'left', 0);
  put(/^П-ПД-1-460х600х560/, 600, 'left', 0);
  put(/^Н-КЗ-720х400х560-1/, 400, 'left', 600);
  const sink = put(/^Н-КМ-720х800х560-М2/, 800, null, 1000);
  const oven = put(/^Н-ДО-20-720х600х560/, 600, null, 1800);
  put(/^Н-КЗ-720х600х560-2/, 600, null, 2400);
  put(/^Н-КЗ-720х400х560-1/, 400, 'right', 3000);
  put(/^Н-КЗ-720х600х560-1/, 600, 'right', 3400);
  // Верхний ряд (над тумбами, не над пеналом)
  put(/^В-К1-720х400х350/, 400, 'left', 600);
  // С = сушка INOXA (наполнение из Базиса); без -С берётся пустой корпус
  put(/^В-К2-720х800х350-С/, 800, null, 1000);
  const hoodCab = put(/^В-К2-460х600х350/, 600, null, 1800, 1710);
  put(/^В-К2-720х600х350-0/, 600, null, 2400);
  put(/^В-К1-720х400х350/, 400, 'right', 3000);
  put(/^В-К1-720х600х350/, 600, 'right', 3400);
  await ensureLibGeoms(p.modules);
  const bind = (type, m) => {
    if (!m) return;
    const s = snapFixture(p, type, { x: m.x + m.p.width / 2, y: 0, z: 200 }, { moduleId: m.id });
    const { module: _m, ...fields } = s;
    p.fixtures.push({ ...createFixture(type), ...fields });
  };
  bind('sink_single', sink);
  bind('mixer_chrome', sink);
  bind('hob_60', oven);
  bind('oven_60', oven);
  bind('hood_60', hoodCab);
  p.fixtures.push(createFixture('socket_block', 2700, 0, 0, 1100));
  p.fixtures.push(createFixture('pipe_water', 1250, 30, 0, 0));
  return p;
}

$('#btnSaveLib').onclick = () => {
  const m = sel.moduleId && mod(sel.moduleId);
  if (!m) { log('Сначала выберите модуль', 'err'); return; }
  if (isLib(m)) { log('Модуль Самолет уже есть в каталоге — вкладка «Самолет»', 'err'); return; }
  const name = prompt('Название в библиотеке', moduleTitle(m));
  if (!name) return;
  addToLibrary({ type: m.type, name, p: m.p, mat: m.mat, category: 'Мои' });
  renderLibrary();
  log(`Сохранено в библиотеку: ${name}`, 'ok');
};
$('#btnExportLib').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([exportLibraryJSON()], { type: 'application/json' }));
  a.download = 'library.json';
  a.click();
};
$('#btnImportLib').onclick = () => $('#libImport').click();
$('#libImport').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try { importLibraryJSON(await f.text()); renderLibrary(); log('Библиотека импортирована', 'ok'); }
  catch (err) { log('Ошибка импорта: ' + err.message, 'err'); }
  e.target.value = '';
};

$('#btnOpenAll').onclick = () => { commit(); project.modules.forEach((m) => setAllFronts(m, true)); syncFrontAnim(); };
$('#btnCloseAll').onclick = () => { commit(); project.modules.forEach((m) => setAllFronts(m, false)); syncFrontAnim(); };
$('#btnDock')?.addEventListener('click', () => {
  viewer.setDockMode(!viewer.dockMode);
});
$('#showGrid')?.addEventListener('change', (e) => viewer.setGridVisible(e.target.checked));
$('#showDims')?.addEventListener('change', (e) => viewer.setDimsVisible(e.target.checked));
$('#dimMode')?.addEventListener('change', (e) => {
  project.room.dimMode = e.target.value;
  viewer.setDimMode(e.target.value);
  save();
});
function syncWallLabelsForm() {
  const letters = project.room.showWallLetters !== false;
  const dims = project.room.showWallDims !== false;
  const heightDim = project.room.showHeightDim !== false;
  const edges = project.room.showRoomEdges === true;
  const edgeW = Math.max(1, Math.min(16, +project.room.edgeWidth || DEFAULT_EDGE_WIDTH));
  const lens = project.room.showWallLens || { floor: true, mid: true, ceil: true };
  const modDims = project.room.showModuleDims || { w: true, d: true, h: true };
  $('#showModuleNumbers').checked = project.room.showModuleNumbers !== false;
  if ($('#wallLettersShow')) $('#wallLettersShow').checked = letters;
  if ($('#wallDimsShow')) $('#wallDimsShow').checked = dims;
  if ($('#showHeightDim')) $('#showHeightDim').checked = heightDim;
  if ($('#wallLenFloor')) $('#wallLenFloor').checked = lens.floor !== false;
  if ($('#wallLenMid')) $('#wallLenMid').checked = lens.mid !== false;
  if ($('#wallLenCeil')) $('#wallLenCeil').checked = lens.ceil !== false;
  if ($('#modDimW')) $('#modDimW').checked = modDims.w !== false;
  if ($('#modDimD')) $('#modDimD').checked = modDims.d !== false;
  if ($('#modDimH')) $('#modDimH').checked = modDims.h !== false;
  if ($('#showRoomEdges')) $('#showRoomEdges').checked = edges;
  if ($('#edgeWidth')) $('#edgeWidth').value = String(edgeW);
  if ($('#edgeWidthVal')) $('#edgeWidthVal').textContent = edgeW.toLocaleString('ru-RU');
  const levels = $('#wallLenLevels');
  if (levels) levels.style.opacity = dims ? '1' : '0.45';
  ['wallLenFloor', 'wallLenMid', 'wallLenCeil'].forEach((id) => {
    const el = $('#' + id);
    if (el) el.disabled = !dims;
  });
  const ew = $('#edgeWidthWrap');
  if (ew) ew.style.opacity = edges ? '1' : '0.45';
  if ($('#edgeWidth')) $('#edgeWidth').disabled = !edges;
  viewer.setWallLettersVisible(letters);
  viewer.setRoomEdgesVisible(edges);
  viewer.setRoomEdgeWidth(edgeW);
  if (viewer.room) {
    viewer.room.showWallDims = dims;
    viewer.room.showHeightDim = heightDim;
    viewer.room.showWallLens = { ...lens };
    viewer.room.showModuleDims = {
      w: modDims.w !== false,
      d: modDims.d !== false,
      h: modDims.h !== false,
    };
    viewer.room.edgeWidth = edgeW;
    viewer._rebuildMeasureOverlay(viewer.room);
    viewer.setModuleDimsVisible(viewer.room.showModuleDims);
  }
}
function syncModuleDimsFromForm() {
  project.room.showModuleDims = {
    w: !!$('#modDimW')?.checked,
    d: !!$('#modDimD')?.checked,
    h: !!$('#modDimH')?.checked,
  };
  viewer.setModuleDimsVisible(project.room.showModuleDims);
  save();
}
function syncWallLensFromForm() {
  project.room.showWallLens = {
    floor: !!$('#wallLenFloor')?.checked,
    mid: !!$('#wallLenMid')?.checked,
    ceil: !!$('#wallLenCeil')?.checked,
  };
  syncWallLabelsForm();
  save();
}
$('#wallLenFloor')?.addEventListener('change', syncWallLensFromForm);
$('#wallLenMid')?.addEventListener('change', syncWallLensFromForm);
$('#wallLenCeil')?.addEventListener('change', syncWallLensFromForm);
$('#wallDimsShow')?.addEventListener('change', (e) => {
  project.room.showWallDims = e.target.checked;
  syncWallLabelsForm();
  save();
});
$('#showHeightDim')?.addEventListener('change', (e) => {
  project.room.showHeightDim = e.target.checked;
  syncWallLabelsForm();
  save();
});
$('#modDimW')?.addEventListener('change', syncModuleDimsFromForm);
$('#modDimD')?.addEventListener('change', syncModuleDimsFromForm);
$('#modDimH')?.addEventListener('change', syncModuleDimsFromForm);
$('#showModuleNumbers').addEventListener('change', (e) => {
  project.room.showModuleNumbers = e.target.checked;
  viewer.setModuleNumbersVisible(e.target.checked);
  save();
});
$('#edgeWidth')?.addEventListener('input', (e) => {
  const v = Math.max(1, Math.min(16, +e.target.value || DEFAULT_EDGE_WIDTH));
  project.room.edgeWidth = v;
  if ($('#edgeWidthVal')) $('#edgeWidthVal').textContent = v.toLocaleString('ru-RU');
  viewer.setRoomEdgeWidth(v);
});
$('#edgeWidth')?.addEventListener('change', () => save());

let _viewMode = '3d';
function syncViewButtons(mode) {
  const map = { walk: 'walk', orbit: '3d', top: 'top', front: 'front' };
  const cur = map[mode] || mode || '3d';
  _viewMode = cur;
  document.querySelectorAll('.view-cmd-group:not([data-wall-views]) [data-view]').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === cur);
  });
  document.querySelectorAll('.wall-view-toggle').forEach((btn) => {
    const m = /^wallEdge:(\d+)$/.exec(cur);
    if (m) {
      btn.textContent = `Стена ${roomWallLabel(+m[1])} ▾`;
      btn.classList.add('active');
    } else {
      btn.textContent = 'От стены ▾';
      btn.classList.remove('active');
    }
  });
  document.querySelectorAll('.wall-view-dropdown [data-view]').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === cur);
  });
}
viewer.h.onNavMode = (mode) => syncViewButtons(mode);

/** Подменю «От стены» — список проекций по рёбрам (A, B, …). */
function syncWallViewButtons() {
  const n = wallEdgeCount(project.room) || 0;
  const hosts = document.querySelectorAll('[data-wall-views]');
  const cur = _viewMode || '';
  hosts.forEach((host) => {
    host.replaceChildren();
    if (n < 1) return;
    const wrap = document.createElement('div');
    wrap.className = 'wall-view-menu';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wall-view-toggle';
    btn.title = '2D-развёртка стены (без перспективы)';
    btn.setAttribute('aria-haspopup', 'true');
    const m = /^wallEdge:(\d+)$/.exec(cur);
    if (m && +m[1] < n) {
      btn.textContent = `Стена ${roomWallLabel(+m[1])} ▾`;
      btn.classList.add('active');
    } else {
      btn.textContent = 'От стены ▾';
    }
    const menu = document.createElement('div');
    menu.className = 'wall-view-dropdown';
    menu.hidden = true;
    menu.setAttribute('role', 'menu');
    for (let i = 0; i < n; i++) {
      const item = document.createElement('button');
      item.type = 'button';
      item.dataset.view = `wallEdge:${i}`;
      item.textContent = `Стена ${roomWallLabel(i)}`;
      item.setAttribute('role', 'menuitem');
      if (cur === item.dataset.view) item.classList.add('active');
      menu.appendChild(item);
    }
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = menu.hidden;
      document.querySelectorAll('.wall-view-dropdown').forEach((d) => { d.hidden = true; });
      menu.hidden = !open;
    });
    wrap.append(btn, menu);
    host.appendChild(wrap);
  });
}
document.addEventListener('click', (e) => {
  if (e.target.closest?.('.wall-view-menu')) return;
  document.querySelectorAll('.wall-view-dropdown').forEach((d) => { d.hidden = true; });
});
document.addEventListener('click', (e) => {
  const item = e.target.closest?.('.wall-view-dropdown [data-view]');
  if (!item) return;
  document.querySelectorAll('.wall-view-dropdown').forEach((d) => { d.hidden = true; });
}, true);

function dockModule(id, socket) {
  const m = mod(id);
  if (!m || !socket) return;
  const pose = applyDock(project, id, socket);
  if (!pose) { log('Не удалось пристыковать', 'err'); return; }
  commit();
  m.x = pose.x;
  m.z = pose.z;
  m.rot = pose.rot;
  if (pose.elev != null) m.p.elev = pose.elev;
  const host = mod(socket.hostId);
  const face = socket.face || socket.side;
  const where = face === 'top' ? 'сверху'
    : face === 'bottom' ? 'снизу'
    : face === 'left' ? 'слева' : 'справа';
  const align = socket.stack
    ? (socket.hAlign === 'right' ? ', правый угол' : socket.hAlign === 'center' ? ', по центру' : ', левый угол')
    : (socket.vAlign === 'top' ? ', по верху' : socket.vAlign === 'center' ? ', по центру' : '');
  log(
    `Привязка: «${moduleTitle(m)}» → ${where} от «${host ? moduleTitle(host) : '?'}»${align}`,
    'ok',
  );
  refresh();
}

// ---------- Помещение ----------
function syncRoomForm() {
  const r = project.room;
  const fc = $('#floorColor');
  const wc = $('#wallColor');
  if (fc) fc.value = '#' + (r.floorColor >>> 0).toString(16).padStart(6, '0');
  if (wc) wc.value = '#' + (r.wallColor >>> 0).toString(16).padStart(6, '0');
}
function hexToInt(h) { return parseInt(h.replace('#', ''), 16); }

$('#floorColor')?.addEventListener('input', (e) => {
  project.room.floorColor = hexToInt(e.target.value);
  viewer.setRoom(project.room);
  save();
});
$('#wallColor')?.addEventListener('input', (e) => {
  project.room.wallColor = hexToInt(e.target.value);
  viewer.setRoom(project.room);
  save();
});

function renderFeatures() {
  const el = $('#features');
  if (!el) return;
  const list = project.room.features || [];
  if (!list.length) {
    el.innerHTML = '<p class="muted">Нет ниш и выступов — комната прямоугольная.</p>';
    return;
  }
  el.innerHTML = list.map((f, i) => `
    <div class="opening-card">
      <div class="muted" style="font-weight:600;margin-bottom:4px">${featureTitle(f)}</div>
      <select data-ft="${i}" data-f="kind">
        <option value="niche" ${f.kind !== 'jut' ? 'selected' : ''}>Ниша (наружу)</option>
        <option value="jut" ${f.kind === 'jut' ? 'selected' : ''}>Выступ (внутрь)</option>
      </select>
      <select data-ft="${i}" data-f="wall">
        ${['back', 'right', 'front', 'left'].map((w) => `<option value="${w}" ${f.wall === w ? 'selected' : ''}>${WALL_BY_ID[w]?.title || w}</option>`).join('')}
      </select>
      <label>Отступ <input type="number" data-ft="${i}" data-f="offset" value="${f.offset}" step="10"></label>
      <label>Ширина <input type="number" data-ft="${i}" data-f="width" value="${f.width}" step="10"></label>
      <label>Глубина <input type="number" data-ft="${i}" data-f="depth" value="${f.depth}" step="10"></label>
      <label>Имя <input type="text" data-ft="${i}" data-f="name" value="${f.name || ''}" placeholder="необязательно"></label>
      <button data-del-ft="${i}" class="danger">Удалить</button>
    </div>`).join('');
  el.querySelectorAll('[data-ft]').forEach((inp) => {
    inp.onchange = () => {
      commit();
      const f = project.room.features[+inp.dataset.ft];
      const key = inp.dataset.f;
      f[key] = inp.tagName === 'SELECT' || key === 'name' ? inp.value : +inp.value;
      if (key === 'kind' && f.kind !== 'jut') f.kind = 'niche';
      refresh();
    };
  });
  el.querySelectorAll('[data-del-ft]').forEach((b) => {
    b.onclick = () => {
      commit();
      project.room.features.splice(+b.dataset.delFt, 1);
      refresh();
    };
  });
}
if ($('#btnAddNiche')) $('#btnAddNiche').onclick = () => {
  commit();
  (project.room.features ||= []).push(newFeature({ kind: 'niche', wall: 'back', offset: 1000, width: 900, depth: 400 }));
  refresh();
};
if ($('#btnAddJut')) $('#btnAddJut').onclick = () => {
  commit();
  (project.room.features ||= []).push(newFeature({ kind: 'jut', wall: 'back', offset: 1200, width: 600, depth: 300, name: 'Выступ' }));
  refresh();
};

function renderOpenings() {
  const el = $('#openings');
  if (!el) return;
  el.innerHTML = (project.room.openings || []).map((op, i) => `
    <div class="opening-card">
      <select data-op="${i}" data-f="wall">
        ${['back', 'right', 'front', 'left'].map((w) => `<option value="${w}" ${op.wall === w ? 'selected' : ''}>${WALL_BY_ID[w]?.title || w}</option>`).join('')}
      </select>
      <select data-op="${i}" data-f="type">
        <option value="window" ${op.type === 'window' ? 'selected' : ''}>Окно</option>
        <option value="door" ${op.type === 'door' ? 'selected' : ''}>Дверь</option>
      </select>
      <label>Отступ <input type="number" data-op="${i}" data-f="offset" value="${op.offset}" step="10"></label>
      <label>Ширина <input type="number" data-op="${i}" data-f="width" value="${op.width}" step="10"></label>
      <label>Подоконник <input type="number" data-op="${i}" data-f="sill" value="${op.sill}" step="10"></label>
      <label>Высота <input type="number" data-op="${i}" data-f="height" value="${op.height}" step="10"></label>
      <button data-del-op="${i}" class="danger">Удалить</button>
    </div>`).join('');
  el.querySelectorAll('[data-op]').forEach((inp) => {
    inp.onchange = () => {
      commit();
      const op = project.room.openings[+inp.dataset.op];
      const f = inp.dataset.f;
      op[f] = inp.tagName === 'SELECT' ? inp.value : +inp.value;
      refresh();
    };
  });
  el.querySelectorAll('[data-del-op]').forEach((b) => {
    b.onclick = () => {
      commit();
      project.room.openings.splice(+b.dataset.delOp, 1);
      refresh();
    };
  });
}
const btnAddOpening = $('#btnAddOpening');
if (btnAddOpening) {
  btnAddOpening.onclick = () => {
    commit();
    const op = newOpening({ wall: 'back', type: 'window', offset: 500, width: 1200, sill: 900, height: 1400 });
    project.room.openings.push(op);
    sel = { ...emptySel(), openingId: op.id };
    refresh();
  };
}

// ---------- Свет ----------
function syncLightForm() {
  const L = project.lighting;
  $('#ltAmbient').value = L.ambient;
  $('#ltSun').value = L.sun;
  $('#ltAz').value = L.sunAzimuth;
  $('#ltEl').value = L.sunElevation;
  $('#ltFill').value = L.fill;
  $('#ltCeil').checked = !!L.ceiling;
  $('#ltCeilN').value = L.ceilingCount;
  $('#ltCeilI').value = L.ceilingIntensity;
  $('#ltAccent').checked = !!L.accent;
  $('#ltAccentC').value = L.accentColor || '#ffe6c2';
}
function bindLight(id, key, parse = (v) => +v) {
  $('#' + id).oninput = (e) => {
    project.lighting[key] = e.target.type === 'checkbox' ? e.target.checked : parse(e.target.value);
    viewer.applyLighting(project.lighting);
    save();
  };
}
bindLight('ltAmbient', 'ambient');
bindLight('ltSun', 'sun');
bindLight('ltAz', 'sunAzimuth');
bindLight('ltEl', 'sunElevation');
bindLight('ltFill', 'fill');
bindLight('ltCeil', 'ceiling');
bindLight('ltCeilN', 'ceilingCount');
bindLight('ltCeilI', 'ceilingIntensity');
bindLight('ltAccent', 'accent');
bindLight('ltAccentC', 'accentColor', (v) => v);

// ---------- Свойства ----------
const opt = (list, v) => list.map((m) => `<option value="${m.id}" ${m.id === v ? 'selected' : ''}>${m.name}</option>`).join('');
const numField = (id, label, v, step = 1) => `<label>${label}<input type="number" id="${id}" value="${v}" step="${step}"></label>`;

function colorToHex(c, fallback = '#b0a090') {
  if (c == null || c === '') return fallback;
  const n = typeof c === 'number' ? c : parseInt(String(c).replace('#', ''), 16);
  if (!Number.isFinite(n)) return fallback;
  return '#' + (n >>> 0).toString(16).padStart(6, '0');
}

function renderCtorProps(el) {
  const ob = sel.obstacleId && (project.room.obstacles || []).find((q) => q.id === sel.obstacleId);
  const op = sel.openingId && (project.room.openings || []).find((q) => q.id === sel.openingId);
  if (!ob && !op) return false;
  const bind = (id, fn) => { const f = $('#' + id); if (f) f.onchange = () => { commit(); fn(f); refresh(); }; };
  if (ob) {
    el.innerHTML = `
      <h3>Конструкция: ${ob.name || 'Короб'}</h3>
      <label>Наименование<input type="text" id="ctor_name" value="${ob.name || ''}"></label>
      <div class="props-grid">
        ${numField('ctor_x', 'X', ob.x, 10)}
        ${numField('ctor_z', 'Z', ob.z, 10)}
        ${numField('ctor_rot', 'Поворот °', ob.rot || 0, 90)}
        ${numField('ctor_w', 'Ширина', ob.w, 10)}
        ${numField('ctor_d', 'Глубина', ob.d, 10)}
        ${numField('ctor_y0', 'От пола', ob.y0, 10)}
        ${numField('ctor_y1', 'До (Y)', ob.y1, 10)}
        <label>Цвет<input type="color" id="ctor_color" value="${colorToHex(ob.color, '#b0a090')}"></label>
      </div>
      <p class="muted">При перетаскивании удерживайте Alt для стыковки к стене. R — поворот на 90°.</p>
      <div class="btnrow" style="margin-top:8px">
        <button id="ctor_dock">Пристыковать к…</button>
        <button id="ctor_rot90">Повернуть 90°</button>
        <button id="ctor_del" class="danger">Удалить</button>
      </div>`;
    bind('ctor_name', (f) => { ob.name = f.value.trim(); });
    bind('ctor_x', (f) => { ob.x = +f.value; });
    bind('ctor_z', (f) => { ob.z = +f.value; });
    bind('ctor_rot', (f) => { ob.rot = +f.value; });
    bind('ctor_w', (f) => { ob.w = Math.max(10, +f.value); });
    bind('ctor_d', (f) => { ob.d = Math.max(10, +f.value); });
    bind('ctor_y0', (f) => { ob.y0 = +f.value; });
    bind('ctor_y1', (f) => { ob.y1 = Math.max(ob.y0 + 10, +f.value); });
    const col = $('#ctor_color');
    if (col) col.oninput = () => { commit(); ob.color = hexToInt(col.value); viewer.setRoom(project.room); viewer._refreshHighlights?.(); save(); };
    $('#ctor_dock').onclick = () => startObstaclePlacement(ob, false);
    $('#ctor_rot90').onclick = () => { commit(); ob.rot = ((+ob.rot || 0) + 90) % 360; refresh(); };
    $('#ctor_del').onclick = () => {
      commit();
      project.room.obstacles = (project.room.obstacles || []).filter((q) => q.id !== ob.id);
      sel = emptySel();
      refresh();
    };
    return true;
  }
  const defFill = op.type === 'door' ? '#6b4f2a' : '#9ec9e8';
  el.innerHTML = `
    <h3>${op.type === 'door' ? 'Дверь' : 'Окно'}</h3>
    <div class="props-grid">
      <label>Тип<select id="ctor_type"><option value="window" ${op.type === 'window' ? 'selected' : ''}>Окно</option><option value="door" ${op.type === 'door' ? 'selected' : ''}>Дверь</option></select></label>
      ${numField('ctor_offset', 'Отступ', op.offset, 10)}
      ${numField('ctor_width', 'Ширина', op.width, 10)}
      ${numField('ctor_sill', 'Подоконник', op.sill, 10)}
      ${numField('ctor_height', 'Высота', op.height, 10)}
      <label>Цвет заполнения<input type="color" id="ctor_color" value="${colorToHex(op.color, defFill)}"></label>
      <label>Цвет рамы<input type="color" id="ctor_frame" value="${colorToHex(op.frameColor, op.type === 'door' ? '#4a3728' : '#1a1a1a')}"></label>
    </div>
    <p class="muted">Перетаскивание вдоль стены · Shift+drag — подоконник · Delete — удалить</p>
    <div class="btnrow" style="margin-top:8px">
      <button id="ctor_del" class="danger">Удалить</button>
    </div>`;
  bind('ctor_type', (f) => { op.type = f.value; });
  bind('ctor_offset', (f) => { op.offset = Math.max(0, +f.value); });
  bind('ctor_width', (f) => { op.width = Math.max(100, +f.value); });
  bind('ctor_sill', (f) => { op.sill = Math.max(0, +f.value); });
  bind('ctor_height', (f) => { op.height = Math.max(100, +f.value); });
  const c1 = $('#ctor_color'), c2 = $('#ctor_frame');
  if (c1) c1.oninput = () => { commit(); op.color = hexToInt(c1.value); viewer.setRoom(project.room); viewer._refreshHighlights?.(); save(); };
  if (c2) c2.oninput = () => { commit(); op.frameColor = hexToInt(c2.value); viewer.setRoom(project.room); viewer._refreshHighlights?.(); save(); };
  $('#ctor_del').onclick = () => {
    commit();
    project.room.openings = (project.room.openings || []).filter((q) => q.id !== op.id);
    sel = emptySel();
    refresh();
  };
  return true;
}

function renderProps() {
  const el = $('#props');
  if (sel.obstacleId || sel.openingId) {
    if (renderCtorProps(el)) return;
  }
  if (sel.fixtureId) return renderFixtureProps(el, fix(sel.fixtureId));
  const top = countertopById(sel.moduleId);
  if (top) return renderCountertopProps(el, top);
  const m = sel.moduleId && mod(sel.moduleId);
  if (!m) {
    const obs = project.room.obstacles || [];
    const ops = project.room.openings || [];
    el.innerHTML = `<h3>Проект</h3><p class="muted">Выберите модуль, объект или конструкцию. Двойной клик по фасаду — открыть/закрыть.</p>` +
      `<h4>Модули</h4>` +
      build.items.filter((item) => !item.virtual).sort((a, b) => a.number - b.number)
        .map(({ module: q, number, title }) => `<div><a href="#" data-sel="${escHtml(q.id)}">${number}. ${escHtml(title)}</a> <span class="muted">(${q.x},${q.z}) ${q.rot || 0}°</span></div>`).join('') +
      `<h4>Столешницы</h4>` +
      ((build?.items || []).filter((it) => it.countertop).map(({ countertop: t, title }) =>
        `<div><a href="#" data-sel="${t.id}">${escHtml(title)}</a> <span class="muted">${t.width}×${t.depth}</span></div>`).join('') || '<p class="muted">нет</p>') +
      `<h4>Объекты</h4>` +
      (project.fixtures.length ? project.fixtures.map((f) => `<div><a href="#" data-fix="${f.id}">${fixtureTitle(f)}</a></div>`).join('') : '<p class="muted">нет</p>') +
      `<h4>Конструкции</h4>` +
      (obs.length || ops.length
        ? obs.map((q) => `<div><a href="#" data-ob="${q.id}">${q.name || 'Короб'}</a> <span class="muted">${q.w}×${q.d}</span></div>`).join('')
          + ops.map((q) => `<div><a href="#" data-op="${q.id}">${q.type === 'door' ? 'Дверь' : 'Окно'}</a> <span class="muted">${q.width}×${q.height}</span></div>`).join('')
        : '<p class="muted">нет — вкладка Помещение → Конструкции</p>');
    el.querySelectorAll('[data-sel]').forEach((a) => a.onclick = (e) => { e.preventDefault(); sel = { ...emptySel(), moduleId: a.dataset.sel }; refresh(); });
    el.querySelectorAll('[data-fix]').forEach((a) => a.onclick = (e) => { e.preventDefault(); sel = { ...emptySel(), fixtureId: a.dataset.fix }; refresh(); });
    el.querySelectorAll('[data-ob]').forEach((a) => a.onclick = (e) => { e.preventDefault(); sel = { ...emptySel(), obstacleId: a.dataset.ob }; softSelect(); });
    el.querySelectorAll('[data-op]').forEach((a) => a.onclick = (e) => { e.preventDefault(); sel = { ...emptySel(), openingId: a.dataset.op }; softSelect(); });
    return;
  }
  const it = build.items.find((i) => i.module?.id === m.id);
  if (isOutlineModule(m)) return renderOutlineProps(el, m, it.number);
  const p = it?.panels.find((q) => q.key === sel.panelKey);
  if (p) return p.orient === 'B' ? renderLibPanelProps(el, m, it, p) : renderPanelProps(el, m, it, p);
  if (isLib(m)) return renderLibProps(el, m, it);

  const P = m.p, gen = MODULE_TYPES[m.type].gen, idx = project.modules.indexOf(m) + 1;
  const openKeys = it.panels.filter((q) => q.openable);
  el.innerHTML = `
    <h3>Модуль ${idx}: ${MODULE_TYPES[m.type].title}</h3>
    <label>Наименование<input type="text" id="f_name" value="${m.name || ''}" placeholder="${moduleTitle(m)}"></label>
    <div class="props-grid">
      ${numField('f_x', 'X', m.x, 10)}
      ${numField('f_z', 'Z', m.z || 0, 10)}
      ${numField('f_rot', 'Поворот °', m.rot || 0, 90)}
      ${numField('f_width', 'Ширина', P.width, 10)}
      ${numField('f_height', 'Высота', P.height, 10)}
      ${numField('f_depth', 'Глубина', P.depth, 10)}
      ${gen === 'wall' ? numField('f_elev', 'От пола', P.elev, 10) : numField('f_plinth', 'Цоколь', P.plinth, 10)}
      ${numField('f_shelves', 'Полок', P.shelves)}
      ${numField('f_drawers', 'Ящиков', P.drawers)}
      <label>Двери<select id="f_doors">${['auto', 0, 1, 2, 3, 4].map((v) => `<option value="${v}" ${String(P.doors) === String(v) ? 'selected' : ''}>${v === 'auto' ? `авто (${resolveDoors(m)})` : v}</option>`).join('')}</select></label>
      <label>Петли<select id="f_hinge"><option value="left" ${P.hinge === 'left' ? 'selected' : ''}>слева</option><option value="right" ${P.hinge === 'right' ? 'selected' : ''}>справа</option></select></label>
      ${gen === 'wardrobe' ? numField('f_antresol', 'Антресоль', P.antresol, 10) + `<label class="chk"><input type="checkbox" id="f_rod" ${P.rod ? 'checked' : ''}>Штанга</label>` : ''}
    </div>
    <label>Корпус<select id="f_carcass">${opt(matsByKind('ldsp'), m.mat.carcass)}</select></label>
    <label>Фасады<select id="f_front">${opt(matsByKind('mdf', 'ldsp'), m.mat.front)}</select></label>
    <label>Задняя стенка<select id="f_back">${opt(matsByKind('hdf', 'ldsp'), m.mat.back)}</select></label>
    ${openKeys.length ? `<h4>Фасады</h4><div class="btnrow">${openKeys.map((q) => `<button data-tog="${q.key}">${q.name}: ${(m.open?.[q.key] || 0) > 0.5 ? 'открыт' : 'закрыт'}</button>`).join('')}</div>` : ''}
    <div class="btnrow" style="margin-top:8px">
      <button id="b_rot">Повернуть 90°</button>
      <button id="b_dup">Дублировать</button>
      <button id="b_apply_all">Материалы > всем</button>
      <button id="b_del" class="danger">Удалить</button>
    </div>
    <p class="muted">Деталей: ${it.panels.length}. Двойной клик по фасаду — открыть/закрыть.</p>`;

  const bind = (id, fn) => { const f = $('#' + id); if (f) f.onchange = () => { commit(); fn(f); refresh(); }; };
  bind('f_name', (f) => m.name = f.value.trim());
  bind('f_x', (f) => m.x = +f.value);
  bind('f_z', (f) => m.z = +f.value);
  bind('f_rot', (f) => m.rot = +f.value);
  for (const k of ['width', 'height', 'depth', 'elev', 'plinth', 'shelves', 'drawers', 'antresol']) {
    bind('f_' + k, (f) => { P[k] = Math.max(0, +f.value); if (k === 'drawers' && P.drawers > 0) P.doors = 0; });
  }
  bind('f_doors', (f) => { P.doors = f.value === 'auto' ? 'auto' : +f.value; if (P.doors !== 0) P.drawers = 0; });
  bind('f_hinge', (f) => P.hinge = f.value);
  bind('f_rod', (f) => P.rod = f.checked);
  for (const k of ['carcass', 'front', 'back']) bind('f_' + k, (f) => m.mat[k] = f.value);
  el.querySelectorAll('[data-tog]').forEach((b) => b.onclick = () => { commit(); toggleFront(m, b.dataset.tog); syncFrontAnim(); });
  $('#b_rot').onclick = () => { commit(); m.rot = ((+m.rot || 0) + 90) % 360; refresh(); };
  $('#b_del').onclick = () => { commit(); project.modules = project.modules.filter((q) => q !== m); sel = { moduleId: null, panelKey: null, fixtureId: null }; refresh(); };
  $('#b_dup').onclick = () => {
    commit();
    const c = JSON.parse(JSON.stringify(m));
    c.id = createModule('base').id;
    c.x = nextFreeX(project, m.type, moduleRow(m));
    project.modules.push(c);
    sel = { moduleId: c.id, panelKey: null, fixtureId: null };
    refresh();
  };
  $('#b_apply_all').onclick = () => { commit(); project.modules.forEach((q) => q.mat = { ...m.mat }); log('Материалы применены ко всем', 'ok'); refresh(); };
}

function renderOutlineProps(el, m, number) {
  const legHeight = +m.p.legHeight || 0, plinth = +m.p.plinth || 0;
  const isTall = m.type === 'outline_tall' || /^пенал(?:\s|$)/iu.test(m.name?.trimStart() || '');
  const hasSupports = m.type !== 'outline_wall' || isTall || m.p.legHeight != null;
  const profiles = moduleCorniceProfiles(m);
  const cornices = m.type === 'outline_wall' || isTall ? [false, true].map((bottom) => {
    const side = bottom ? 'bottom' : 'top';
    const profile = profiles.find((item) => Boolean(item.bottom) === bottom);
    return { side, bottom, profile, name: bottom ? 'Нижний карниз' : 'Верхний карниз' };
  }) : [];
  const { corner } = m.p;
  el.innerHTML = `
    <h3>Модуль ${number} · ${MODULE_TYPES[isTall ? 'outline_tall' : m.type].title}</h3>
    <label>Наименование<input id="outline_name" type="text" value="${escHtml(m.name || '')}"></label>
    <div class="props-grid">
      ${numField('outline_x', 'X', m.x, 10)}
      ${numField('outline_z', 'Z', m.z, 10)}
      ${numField('outline_rot', 'Поворот °', m.rot, 1)}
      ${numField('outline_width', 'Ширина', m.p.width, 1)}
      ${numField('outline_height', 'Общая высота', m.p.height, 1)}
      ${numField('outline_depth', corner ? 'Глубина корпуса' : 'Глубина', m.p.depth, 1)}
      ${numField('outline_elev', 'От пола', m.p.elev, 1)}
      ${hasSupports ? numField('outline_legs', 'Высота ножек, мм', legHeight, 1) : ''}
    </div>
    ${plinth > 0 ? `<p class="muted">Цоколь ${plinth} мм</p>` : ''}
    ${cornices.map(({ side, name, profile }) => `
      <label class="chk"><input type="checkbox" id="cornice_${side}"${profile ? ' checked' : ''}> ${name}</label>
      ${profile ? `<div class="props-grid">
        ${numField('cornice_' + side + '_height', 'Высота, мм', profile.height, 1)}
        ${numField('cornice_' + side + '_depth', 'Глубина профиля, мм', profile.depth, 1)}
      </div>` : ''}`).join('')}
    ${corner ? `<h4>Переходной уголок</h4>
      <label>Сторона со стороны фасада
        <select id="outline_corner_side">
          <option value="left"${corner.side === 'left' ? ' selected' : ''}>Слева</option>
          <option value="right"${corner.side === 'right' ? ' selected' : ''}>Справа</option>
        </select>
      </label>
      <div class="props-grid">
        ${numField('outline_corner_width', 'Ширина уголка', corner.width, 1)}
        ${numField('outline_corner_depth', 'Вылет уголка', corner.depth, 1)}
        ${numField('outline_corner_offset', 'До уголка от торца с фасадом', corner.offset, 1)}
      </div>
      <p class="muted">Глубина с уголком ${Math.round((+m.p.depth + corner.depth) * 1000) / 1000} мм</p>` : ''}
    <div class="btnrow">
      <button id="outline_copy">Копировать на сцену</button>
      <button id="outline_delete" class="danger">Удалить</button>
    </div>`;
  for (const [field, min] of Object.entries({ x: -Infinity, z: -Infinity, rot: -Infinity, width: 1,
    height: Math.max(legHeight, plinth) + 1, depth: 1, elev: 0 })) {
    const target = Object.hasOwn(m, field) ? m : m.p;
    $(`#outline_${field}`).onchange = ({ target: input }) => {
      if (!input.value.trim() || !Number.isFinite(+input.value)) { input.value = target[field]; return; }
      commit();
      target[field] = Math.max(min, +input.value);
      if (field === 'width' && corner) {
        corner.width = Math.min(corner.width, m.p.width);
        corner.offset = Math.min(corner.offset, m.p.width - corner.width);
      }
      refresh();
    };
  }
  if (corner) {
    $('#outline_corner_side').onchange = ({ target }) => {
      commit();
      corner.side = target.value;
      refresh();
    };
    for (const [field, min, max] of [
      ['width', 1, m.p.width - corner.offset], ['depth', 0, Infinity], ['offset', 0, m.p.width - corner.width],
    ]) {
      $(`#outline_corner_${field}`).onchange = ({ target: input }) => {
        if (!input.value.trim() || !Number.isFinite(+input.value)) { input.value = corner[field]; return; }
        commit();
        corner[field] = Math.min(max, Math.max(min, +input.value));
        refresh();
      };
    }
  }
  if (hasSupports) $('#outline_legs').onchange = ({ target: input }) => {
    if (!input.value.trim() || !Number.isFinite(+input.value)) { input.value = legHeight; return; }
    const height = Math.max(0, +input.value);
    commit();
    m.p.legHeight = height;
    m.p.height = Math.max(plinth + 1, m.p.height + (height || plinth) - (legHeight || plinth));
    refresh();
  };
  for (const { side, bottom, profile } of cornices) {
    const others = profiles.filter((item) => Boolean(item.bottom) !== bottom);
    const setProfile = (next) => {
      commit();
      m.p.cornices = next ? [...others, next] : others;
      refresh();
    };
    $('#cornice_' + side).onchange = ({ target }) =>
      setProfile(target.checked ? { bottom, height: 40, depth: DEFAULT_CORNICE_DEPTH } : null);
    if (!profile) continue;
    for (const field of ['height', 'depth']) {
      $(`#cornice_${side}_${field}`).onchange = ({ target }) => {
        if (!(target.valueAsNumber > 0)) { target.value = profile[field]; return; }
        setProfile({ ...profile, [field]: target.valueAsNumber });
      };
    }
  }
  $('#outline_name').onchange = ({ target }) => { commit(); m.name = target.value.trim(); refresh(); };
  $('#outline_copy').onclick = () => duplicateSelection();
  $('#outline_delete').onclick = () => {
    commit();
    project.modules = project.modules.filter((q) => q !== m);
    sel = emptySel();
    refresh();
  };
}

function countertopById(id) {
  return id ? build?.items.find((it) => it.module.id === id)?.countertop : null;
}

function patchCountertop(id, patch) {
  const top = countertopById(id);
  if (!top) return;
  const index = project.countertops.findIndex((t) => t.id === id);
  const { manual, ...record } = top;
  commit();
  if (index >= 0) Object.assign(project.countertops[index], patch);
  else project.countertops.push({ ...record, ...patch });
  sel = { ...emptySel(), moduleId: id };
  refresh();
}

function renderCountertopProps(el, top) {
  el.innerHTML = `
    <h3>Столешница</h3>
    ${top.manual ? '' : '<p class="muted">Размеры рассчитаны по ряду. После первой правки столешница станет самостоятельной.</p>'}
    <label>Наименование<input id="top_name" type="text" value="${escHtml(top.name || '')}"></label>
    <label>Материал<select id="top_mat">${opt(matsByKind('top'), top.mat)}</select></label>
    <div class="props-grid">
      ${numField('top_x', 'X', top.x, 10)}
      ${numField('top_z', 'Z', top.z, 10)}
      ${numField('top_width', 'Длина', top.width, 10)}
      ${numField('top_depth', 'Глубина', top.depth, 10)}
      ${numField('top_thickness', 'Толщина', top.thickness, 1)}
      ${numField('top_elev', 'Низ от пола', top.elev, 10)}
      ${numField('top_rot', 'Поворот °', top.rot, 15)}
    </div>
    <p class="muted">Потяните за маркер на кромке, чтобы изменить длину или глубину.</p>
    ${top.manual ? `<div class="btnrow"><button type="button" id="top_remove">${top.moduleIds?.length ? 'Вернуть размеры по ряду' : 'Удалить'}</button></div>` : ''}`;
  for (const [field, minimum] of Object.entries({ x: -Infinity, z: -Infinity, width: 50, depth: 50, thickness: 1, elev: 0, rot: -Infinity })) {
    $(`#top_${field}`).onchange = (e) => {
      const input = e.target;
      if (!input.value.trim() || !Number.isFinite(+input.value)) { input.value = top[field]; return; }
      patchCountertop(top.id, { [field]: Math.max(minimum, +input.value) });
    };
  }
  $('#top_name').onchange = (e) => patchCountertop(top.id, { name: e.target.value.trim() });
  $('#top_mat').onchange = (e) => patchCountertop(top.id, { mat: e.target.value, thickness: th(e.target.value) });
  if ($('#top_remove')) $('#top_remove').onclick = () => {
    commit();
    project.countertops = project.countertops.filter((t) => t.id !== top.id);
    if (!top.moduleIds?.length) sel = emptySel();
    refresh();
  };
}

function renderFixtureProps(el, f) {
  if (!f) { sel.fixtureId = null; return renderProps(); }
  if (f.type === 'userobj') return renderUserObjProps(el, f);
  const def = FIXTURE_CATALOG[f.type];
  const host = f.moduleId && mod(f.moduleId);
  const bind = (id, fn) => { const inp = $('#' + id); if (inp) inp.onchange = () => { commit(); fn(inp); refresh(); }; };
  const head = `
    <h3>${fixtureTitle(f)}</h3>
    <p class="muted">${def?.category || ''}${def?.price ? ' · ' + def.price.toLocaleString('ru-RU') + ' ₽' : ''}</p>`;

  if (host) {
    const center = +host.p.width / 2;
    el.innerHTML = head + `
      <p>Встроен в модуль ${project.modules.indexOf(host) + 1}: <a href="#" id="fx_host">${moduleTitle(host)}</a>. Двигается вместе с модулем.</p>
      <div class="props-grid">
        ${numField('fx_dx', 'Смещение от центра', Math.round(+f.lx - center), 10)}
        ${numField('fx_lz', 'От задней стенки', Math.round(+f.lz), 10)}
      </div>
      <label>Наименование<input type="text" id="fx_name" value="${f.name || ''}"></label>
      <div class="btnrow">
        <button id="fx_center">По центру модуля</button>
        <button id="fx_unbind">Отвязать</button>
        <button id="fx_del" class="danger">Удалить</button>
      </div>`;
    bind('fx_dx', (i) => f.lx = center + +i.value);
    bind('fx_lz', (i) => f.lz = +i.value);
    $('#fx_center').onclick = () => { commit(); f.lx = center; refresh(); };
    $('#fx_unbind').onclick = () => {
      commit();
      const w = resolveFixture(project, f, build);
      Object.assign(f, { x: Math.round(w.x), z: Math.round(w.z), elev: Math.round(w.elev), rot: w.rot, moduleId: null });
      refresh();
    };
    $('#fx_host').onclick = (e) => { e.preventDefault(); sel = { moduleId: host.id, panelKey: null, fixtureId: null }; refresh(); };
  } else {
    const dims = fixtureDims(f);
    const type = resolveFixtureType(f.type);
    const isComm = def?.kind === 'pipe' || isWallPlateKind(def?.kind);
    const isSocketBlock = type === 'socket_block';
    const mounted = f.wallMount;
    const edgeIndex = mounted ? project.room.wallIds.indexOf(mounted.wallId) : -1;
    const sizeFields = isComm
      ? (def.kind === 'pipe'
        ? `${numField('fx_diam', 'Диаметр Ø', Math.round(Math.max(dims.w, dims.d)), 2)}
           ${numField('fx_h', 'Длина / высота', Math.round(dims.h), 10)}`
        : isSocketBlock
          ? `${numField('fx_count', 'Число розеток', socketBlockCount(f), 1)}
             ${numField('fx_h', 'Высота', Math.round(dims.h), 5)}
             ${numField('fx_d', 'Глубина', Math.round(dims.d), 1)}`
          : `${numField('fx_w', 'Ширина', Math.round(dims.w), 5)}
             ${numField('fx_h', 'Высота', Math.round(dims.h), 5)}
             ${numField('fx_d', 'Глубина', Math.round(dims.d), 1)}`)
      : '';
    el.innerHTML = head + `
      <div class="props-grid">
        ${mounted
          ? numField('fx_wall_offset', `Стена ${roomWallLabel(edgeIndex)}. Отступ до центра`, mounted.offset, 10)
          : numField('fx_x', 'X', f.x, 10) + numField('fx_z', 'Z', f.z, 10)}
        ${numField('fx_elev', mounted ? 'Центр от пола' : 'Высота от пола', f.elev, 10)}
        ${mounted ? '' : numField('fx_rot', 'Поворот °', f.rot || 0, 90)}
        ${sizeFields}
      </div>
      ${mounted ? '<p class="muted">Стрелки перемещают объект вдоль стены и по высоте. Кубики меняют габариты.</p>'
        : isComm ? '<p class="muted">Манипулятор: стрелки RGB — сдвиг; 3 пунктирных кольца — поворот X/Y/Z (онлайн); кубики — растяжение. Наведение подсвечивает элемент.</p>' : ''}
      <label>Наименование<input type="text" id="fx_name" value="${f.name || ''}"></label>
      <div class="btnrow">${mounted ? '' : '<button id="fx_rot">Повернуть 90°</button>'}<button id="fx_del" class="danger">Удалить</button></div>`;
    bind('fx_wall_offset', (i) => { mounted.offset = Math.max(0, Math.min(+i.value, floorWallLen(project.room, edgeIndex))); });
    bind('fx_x', (i) => f.x = +i.value);
    bind('fx_z', (i) => f.z = +i.value);
    bind('fx_elev', (i) => f.elev = +i.value);
    bind('fx_rot', (i) => f.rot = +i.value);
    if (def?.kind === 'pipe') {
      bind('fx_diam', (i) => { const v = Math.max(16, +i.value); f.w = v; f.d = v; });
      bind('fx_h', (i) => f.h = Math.max(40, +i.value));
    } else if (isSocketBlock) {
      bind('fx_count', (i) => {
        f.count = Math.max(1, Math.min(8, Math.round(+i.value) || 2));
        f.w = socketBlockWidth(f.count, f.h || dims.h);
      });
      bind('fx_h', (i) => {
        f.h = Math.max(40, +i.value);
        f.w = socketBlockWidth(socketBlockCount(f), f.h);
      });
      bind('fx_d', (i) => f.d = Math.max(4, +i.value));
    } else if (isWallPlateKind(def?.kind)) {
      bind('fx_w', (i) => { f.w = Math.max(10, +i.value); });
      bind('fx_h', (i) => { f.h = Math.max(10, +i.value); });
      bind('fx_d', (i) => { f.d = Math.max(4, +i.value); });
    }
    if ($('#fx_rot')) $('#fx_rot').onclick = () => { commit(); f.rot = ((+f.rot || 0) + 90) % 360; refresh(); };
  }
  bind('fx_name', (i) => { f.name = i.value.trim(); });
  $('#fx_del').onclick = () => { commit(); project.fixtures = project.fixtures.filter((q) => q !== f); sel.fixtureId = null; refresh(); };
}

/** Свойства своего объекта: положение, габарит с замком пропорций, зеркало, цвет, привязки. */
function renderUserObjProps(el, f) {
  const it = getUserObject(f.objId);
  const dims = fixtureDims(f);
  const onWall = f.place === 'wall';
  const bind = (id, fn, ev = 'onchange') => { const inp = $('#' + id); if (inp) inp[ev] = () => { commit(); fn(inp); refresh(); }; };
  el.innerHTML = `
    <h3>${escHtml(fixtureTitle(f))}</h3>
    <p class="muted">Мои объекты${it?.category ? ' · ' + escHtml(it.category) : ''}${it ? '' : ' · <b>модель не найдена в вашем каталоге</b>'}${it?.archived ? ' · в архиве' : ''}</p>
    ${it?.thumb ? `<img class="frag-props-thumb" alt="" src="${it.thumb}">` : ''}
    <label>Посадка
      <select id="uo_place">
        <option value="floor" ${onWall ? '' : 'selected'}>На пол / поверхность (высота — низ объекта)</option>
        <option value="wall" ${onWall ? 'selected' : ''}>На стену (высота — центр объекта)</option>
      </select>
    </label>
    <div class="props-grid">
      ${numField('fx_x', 'X', Math.round(+f.x || 0), 10)}
      ${numField('fx_z', 'Z', Math.round(+f.z || 0), 10)}
      ${numField('fx_elev', onWall ? 'Центр от пола' : 'Высота от пола', Math.round(+f.elev || 0), 10)}
      ${numField('fx_rot', 'Поворот °', Math.round(+f.rot || 0), 15)}
      ${numField('fx_w', 'Ширина', Math.round(dims.w), 5)}
      ${numField('fx_h', 'Высота', Math.round(dims.h), 5)}
      ${numField('fx_d', 'Глубина', Math.round(dims.d), 5)}
      ${numField('uo_scale', 'Масштаб %', it ? Math.round((dims.w / (it.w || dims.w)) * 100) : 100, 5)}
    </div>
    <div class="uo-props-checks">
      <label class="uo-check"><input type="checkbox" id="uo_ratio" ${f.keepRatio !== false ? 'checked' : ''}> Сохранять пропорции</label>
      <label class="uo-check"><input type="checkbox" id="uo_mirror" ${f.mirror ? 'checked' : ''}> Зеркально</label>
    </div>
    <div class="uo-props-checks">
      <label class="uo-check"><input type="checkbox" id="uo_owncolor" ${f.color ? 'checked' : ''}> Свой цвет</label>
      <input type="color" id="uo_color" value="${escHtml(f.color || it?.color || '#b8bcc2')}" ${f.color ? '' : 'disabled'}>
    </div>
    <label>Наименование<input type="text" id="fx_name" value="${escHtml(f.name || '')}"></label>
    <div class="btnrow">
      <button id="uo_dock">Пристыковать к…</button>
      <button id="uo_floor" title="Опустить на пол">На пол</button>
      <button id="uo_wall" title="Прижать спиной к ближайшей стене">К стене</button>
      <button id="uo_reset" ${it ? '' : 'disabled'} title="Габарит как в каталоге">Исходный размер</button>
    </div>
    <div class="btnrow"><button id="fx_rot">Повернуть 90°</button><button id="fx_del" class="danger">Удалить</button></div>
    <p class="muted">При перетаскивании удерживайте Alt для стыковки к стене. Стрелки сдвигают объект, кольца поворачивают его, кубики меняют размер.</p>`;

  const setSize = (ax, v) => {
    v = Math.max(ax === 'd' ? 4 : 8, +v || 0);
    if (f.keepRatio !== false && +dims[ax] > 0) {
      const k = v / dims[ax];
      f.w = Math.round(dims.w * k); f.h = Math.round(dims.h * k); f.d = Math.round(dims.d * k);
    } else {
      f[ax] = Math.round(v);
    }
  };
  bind('fx_x', (i) => f.x = +i.value);
  bind('fx_z', (i) => f.z = +i.value);
  bind('fx_elev', (i) => f.elev = Math.max(0, +i.value));
  bind('fx_rot', (i) => f.rot = ((+i.value % 360) + 360) % 360);
  bind('fx_w', (i) => setSize('w', i.value));
  bind('fx_h', (i) => setSize('h', i.value));
  bind('fx_d', (i) => setSize('d', i.value));
  bind('uo_scale', (i) => {
    if (!it) return;
    const k = Math.max(1, +i.value || 100) / 100;
    f.w = Math.round(it.w * k); f.h = Math.round(it.h * k); f.d = Math.round(it.d * k);
  });
  bind('uo_ratio', (i) => f.keepRatio = i.checked);
  bind('uo_mirror', (i) => f.mirror = i.checked);
  bind('uo_owncolor', (i) => f.color = i.checked ? ($('#uo_color').value || it?.color || '#b8bcc2') : '');
  bind('uo_color', (i) => f.color = i.value);
  bind('uo_place', (i) => {
    const toWall = i.value === 'wall';
    if (toWall === (f.place === 'wall')) return;
    const h = fixtureDims(f).h;
    f.elev = toWall ? Math.round((+f.elev || 0) + h / 2) : Math.max(0, Math.round((+f.elev || 0) - h / 2));
    f.place = toWall ? 'wall' : 'floor';
  });
  bind('fx_name', (i) => f.name = i.value.trim());
  $('#uo_dock').onclick = () => startObjPlacement(f, false);
  $('#uo_floor').onclick = () => {
    commit();
    f.elev = f.place === 'wall' ? Math.round(fixtureDims(f).h / 2) : 0;
    f.rx = 0; f.rz = 0;
    refresh();
  };
  $('#uo_wall').onclick = () => {
    const p = nearestWallPose(+f.x || 0, +f.z || 0);
    if (!p) { log('Не найдено ни одной стены помещения', 'err'); return; }
    commit();
    const d = fixtureDims(f).d;
    f.x = Math.round(p.px + p.nx * d / 2);
    f.z = Math.round(p.pz + p.nz * d / 2);
    f.rot = p.rot;
    f.rx = 0; f.rz = 0;
    refresh();
  };
  $('#uo_reset').onclick = () => {
    if (!it) return;
    commit();
    f.w = it.w; f.h = it.h; f.d = it.d;
    refresh();
  };
  $('#fx_rot').onclick = () => { commit(); f.rot = ((+f.rot || 0) + 90) % 360; refresh(); };
  $('#fx_del').onclick = () => { commit(); project.fixtures = project.fixtures.filter((q) => q !== f); sel.fixtureId = null; refresh(); };
}

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderLibProps(el, m, it) {
  const idx = project.modules.indexOf(m) + 1, L = m.lib, P = m.p;
  const sp = libSpec(m);
  const hwList = Array.isArray(sp.hw) ? sp.hw : [];
  const openKeys = it.panels.filter((q) => q.openable);
  const g = libGeom(L.n);
  const hwTop = hwList.slice(0, 16).map((h) => `<div>${escHtml(h.name)}${h.art ? ` <span class="muted">[${escHtml(h.art)}]</span>` : ''} — ${h.qty}</div>`).join('');
  const geomReady = !!g;
  const hwHint = hwList.length
    ? hwTop + (hwList.length > 16 ? '<div>… полный список — в спецификации</div>' : '')
    : (!libGeomTried(L.n)
      ? 'загрузка геометрии…'
      : (g == null ? 'файл геометрии не найден' : 'в модели нет позиций фурнитуры (часто у geom=box)'));
  if (!libGeomTried(L.n)) loadLibGeom(L.n).then(() => softSelect());
  el.innerHTML = `
    <h3>Модуль ${idx}: Самолет</h3>
    <div class="art" style="font-weight:600;word-break:break-all">${escHtml(L.art)}</div>
    <p class="muted">${escHtml(L.cat)} · ${P.width}×${P.height}×${P.depth}${L.code ? ` · код ${escHtml(L.code)}` : ''}${L.decor ? ` · декор ${escHtml(L.decor)}` : ''}${hwList.length ? ` · фурн. ${hwList.length}` : ''}</p>
    <label>Наименование<input type="text" id="f_name" value="${escHtml(m.name || '')}" placeholder="${escHtml(moduleTitle(m))}"></label>
    <div class="props-grid">
      ${numField('f_x', 'X', m.x, 10)}
      ${numField('f_z', 'Z', m.z || 0, 10)}
      ${numField('f_rot', 'Поворот °', m.rot || 0, 90)}
      ${numField('f_elev', 'От пола', P.elev || 0, 10)}
    </div>
    ${openKeys.length ? `<h4>Фасады <span class="muted">(двойной клик по фасаду)</span></h4><div class="btnrow">${openKeys.map((q) => `<button data-tog="${q.key}">${escHtml(q.name)}: ${(m.open?.[q.key] || 0) > 0.5 ? 'открыт' : 'закрыт'}</button>`).join('')}</div>` : '<p class="muted">Открываемых фасадов нет (или геометрия ещё грузится)</p>'}
    <h4>Фурнитура (${hwList.length} поз.)</h4>
    <div class="muted" style="font-size:11px">${hwHint}</div>
    <div class="btnrow" style="margin-top:8px">
      <button id="b_rot">Повернуть 90°</button>
      <button id="b_dup">Дублировать</button>
      <button id="b_del" class="danger">Удалить</button>
    </div>
    <p class="muted">Деталей: ${sp.panels.length}, элементов модели: ${it.panels.length}. В Базис вставляется исходный файл:<br><code style="word-break:break-all">${L.file}</code></p>`;
  const bind = (id, fn) => { const f = $('#' + id); if (f) f.onchange = () => { commit(); fn(f); refresh(); }; };
  bind('f_name', (f) => m.name = f.value.trim());
  bind('f_x', (f) => m.x = +f.value);
  bind('f_z', (f) => m.z = +f.value);
  bind('f_rot', (f) => m.rot = +f.value);
  bind('f_elev', (f) => P.elev = Math.max(0, +f.value));
  el.querySelectorAll('[data-tog]').forEach((b) => b.onclick = () => { commit(); toggleFront(m, b.dataset.tog); syncFrontAnim(); });
  $('#b_rot').onclick = () => { commit(); m.rot = ((+m.rot || 0) + 90) % 360; refresh(); };
  $('#b_del').onclick = () => { commit(); project.modules = project.modules.filter((q) => q !== m); sel = { moduleId: null, panelKey: null, fixtureId: null }; refresh(); };
  $('#b_dup').onclick = () => {
    commit();
    const c = JSON.parse(JSON.stringify(m));
    c.id = createModule('base').id;
    c.x = nextFreeX(project, 'lib', moduleRow(m));
    project.modules.push(c);
    sel = { moduleId: c.id, panelKey: null, fixtureId: null };
    refresh();
  };
}

function renderLibPanelProps(el, m, it, p) {
  const s = panelSize(p);
  el.innerHTML = `
    <h3>Деталь: ${p.name}</h3>
    <p class="muted">Модуль ${it.index} · ${m.lib.art}${p.openable ? ' · фасад (двойной клик — открыть/закрыть)' : ''}</p>
    <table><tr><th>Длина</th><th>Ширина</th><th>Толщина</th></tr><tr><td>${Math.round(s.L * 10) / 10}</td><td>${Math.round(s.W * 10) / 10}</td><td>${Math.round(s.T * 10) / 10}</td></tr></table>
    <p>Материал: ${p.matName || '—'}</p>
    <p class="muted">Деталь из исходной модели Самолета; материал и кромка правятся в Базисе.</p>
    <div class="btnrow" style="margin-top:8px">
      <button id="p_back">< К модулю</button>
      ${p.openable ? `<button id="p_tog">${(m.open?.[p.key] || 0) > 0.5 ? 'Закрыть' : 'Открыть'}</button>` : ''}
    </div>`;
  $('#p_back').onclick = () => { sel.panelKey = null; refresh(); };
  const tog = $('#p_tog');
  if (tog) tog.onclick = () => { commit(); toggleFront(m, p.key); syncFrontAnim(); };
}

function renderPanelProps(el, m, it, p) {
  const s = panelSize(p);
  const ov = m.overrides[p.key] || {};
  const kinds = p.role === 'front' ? ['mdf', 'ldsp'] : p.role === 'back' ? ['hdf', 'ldsp'] : p.role === 'top' ? ['top'] : ['ldsp', 'hdf'];
  const sides = BUTT_SIDES[p.orient];
  el.innerHTML = `
    <h3>Деталь: ${p.name}</h3>
    <p class="muted">Модуль ${it.index}${p.openable ? ' · фасад (двойной клик — открыть/закрыть)' : ''}</p>
    <table><tr><th>Длина</th><th>Ширина</th><th>Толщина</th></tr><tr><td>${s.L}</td><td>${s.W}</td><td>${s.T}</td></tr></table>
    <label>Материал<select id="p_mat">${opt(matsByKind(...kinds), p.mat)}</select></label>
    <div class="butts"><b>Кромка</b><br>${p.butts.map((e, i) => `
      <label>${sides[i]} <select data-butt="${i}"><option value="">—</option>${Object.entries(EDGES).map(([id, ed]) => `<option value="${id}" ${e === id ? 'selected' : ''}>${ed.sign}</option>`).join('')}</select></label>`).join('')}
    </div>
    <div class="btnrow" style="margin-top:8px">
      <button id="p_back">< К модулю</button>
      ${p.openable ? `<button id="p_tog">${(m.open?.[p.key] || 0) > 0.5 ? 'Закрыть' : 'Открыть'}</button>` : ''}
      ${Object.keys(ov).length ? '<button id="p_reset">Сбросить правки</button>' : ''}
      <button id="p_del" class="danger">Удалить деталь</button>
    </div>`;
  const setOv = (fn) => { commit(); const o = m.overrides[p.key] || (m.overrides[p.key] = {}); fn(o); refresh(); };
  $('#p_mat').onchange = (e) => setOv((o) => o.mat = e.target.value);
  el.querySelectorAll('[data-butt]').forEach((s2) => s2.onchange = () => setOv((o) => { o.butts = [...(o.butts || p.butts)]; o.butts[+s2.dataset.butt] = s2.value || null; }));
  $('#p_back').onclick = () => { sel.panelKey = null; refresh(); };
  const tog = $('#p_tog'); if (tog) tog.onclick = () => { commit(); toggleFront(m, p.key); syncFrontAnim(); };
  $('#p_del').onclick = () => { setOv((o) => o.removed = true); sel.panelKey = null; refresh(); };
  const r = $('#p_reset'); if (r) r.onclick = () => { commit(); delete m.overrides[p.key]; refresh(); };
}

function renderIssues() {
  const el = $('#issues');
  if (!build.issues.length) { el.innerHTML = '<div class="none">Ошибок нет</div>'; return; }
  el.innerHTML = build.issues.map((i) => `<div class="${i.level}" data-mid="${i.moduleId}">${i.text}</div>`).join('');
  el.querySelectorAll('[data-mid]').forEach((d) => d.onclick = () => { sel = { moduleId: d.dataset.mid, panelKey: null, fixtureId: null }; refresh(); });
}

$('#topMat').innerHTML = opt(matsByKind('top'), project.settings.topMat);
$('#prjName').onchange = (e) => { project.name = e.target.value; save(); };
$('#topOn').onchange = (e) => { commit(); project.settings.countertop = e.target.checked; refresh(); };
$('#topMat').onchange = (e) => { commit(); project.settings.topMat = e.target.value; refresh(); };
$('#frontMode').onchange = (e) => viewer.setFrontMode(e.target.value);
$('#roomShow').onchange = (e) => { project.room.show = e.target.value; viewer.setRoom(project.room); save(); };
$('#fixShow').onchange = (e) => { project.showFixtures = e.target.checked; viewer.setFixturesVisible(e.target.checked); save(); };
$('#wallLettersShow')?.addEventListener('change', (e) => {
  project.room.showWallLetters = e.target.checked;
  viewer.setWallLettersVisible(e.target.checked);
  save();
});
$('#showRoomEdges')?.addEventListener('change', (e) => {
  project.room.showRoomEdges = e.target.checked;
  syncWallLabelsForm(); // включить/выключить «Толщина окантовки»
  save();
});
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-view]');
  if (!b?.dataset?.view) return;
  viewer.setView(b.dataset.view);
});

$('#cmdForm').onsubmit = (e) => {
  e.preventDefault();
  if (techId || !hasPermission(currentUser(), 'brief')) return;
  const text = $('#cmd').value;
  if (!text.trim()) return;
  log('> ' + text);
  const snapshot = JSON.stringify(project);
  const res = runCommand(text, {
    project,
    selected: () => (sel.moduleId ? mod(sel.moduleId) : null),
    select: (id) => { sel = { moduleId: id, panelKey: null, fixtureId: null }; },
  });
  if (res.changed) undo.push(snapshot);
  log(res.msg, res.ok ? 'ok' : 'err');
  $('#cmd').value = '';
  refresh();
};

function download(name, text, mime, bom = true) {
  const blob = new Blob([bom ? '\uFEFF' + text : text], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const safeName = () => project.name.replace(/[\\/:*?"<>|]+/g, '_');

function showSpec() {
  const s = computeSpec(project, build);
  const fixRows = project.fixtures.map((f) => {
    const d = FIXTURE_CATALOG[f.type];
    return `<tr><td>${fixtureTitle(f)}</td><td>${d?.category || ''}</td><td class="num">${(d?.price || 0).toLocaleString('ru-RU')}</td></tr>`;
  });
  const fixSum = project.fixtures.reduce((a, f) => a + (FIXTURE_CATALOG[f.type]?.price || 0), 0);
  const money = (v) => v.toLocaleString('ru-RU');
  const tbl = (head, rows) => `<table><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>${rows.join('')}</table>`;
  const mods = build.items.filter((it) => !it.virtual);
  $('#specBody').innerHTML = `
    <h2>${project.name}</h2>
    <h3>Изделия</h3>${tbl(['№', 'Изделие', 'Код', 'Габариты', 'Деталей', 'Цена'], s.modules.map((m) => `<tr><td>${m.index}</td><td>${m.title}</td><td>${m.code}</td><td>${m.size}</td><td class="num">${m.panels}</td><td class="num">${money(m.cost)}</td></tr>`))}
    ${mods.length ? `<h3>Взрыв-схема модуля</h3>
    <div class="explode-wrap">
      <div id="explodeView" class="explode-view"></div>
      <div class="explode-ctl">
        <label>Модуль<select id="exMod">${mods.map((it) => `<option value="${it.module.id}">${it.index}. ${it.title}</option>`).join('')}</select></label>
        <label>Разлёт деталей: <b id="exVal">60%</b><input type="range" id="exFactor" min="0" max="3" step="0.05" value="0.6"></label>
        <label class="chk"><input type="checkbox" id="exFronts" checked> Показывать фасады</label>
        <div class="btnrow"><button id="exFit" type="button">Вписать</button><button id="exPng" type="button">Сохранить PNG</button></div>
        <div id="exInfo" class="muted" style="margin-top:6px;font-size:12px"></div>
      </div>
    </div>` : ''}
    <h3>Техника и коммуникации</h3>${fixRows.length ? tbl(['Наименование', 'Категория', 'Цена'], fixRows) : '<p class="muted">нет</p>'}
    <p><b>Мебель: ${money(s.total)} ₽ · Объекты: ${money(fixSum)} ₽ · Итого: ${money(s.total + fixSum)} ₽</b></p>
    <h3>Фурнитура</h3>${tbl(['Наименование', 'Артикул', 'Кол.', 'Цена', 'Сумма'], s.hwRows.map((r) => `<tr><td>${r.name}</td><td>${r.art || ''}</td><td class="num">${r.qty}</td><td class="num">${money(r.price)}</td><td class="num">${money(r.sum)}</td></tr>`))}
    <h3>Детали</h3>${tbl(['Мод.', 'Деталь', 'Поз.', 'Длина', 'Ширина', 'Толщ.', 'Материал', 'Кромка', 'Кол.'], s.details.map((d) => `<tr><td>${d.module}</td><td>${d.name}</td><td>${d.art || ''}</td><td class="num">${d.L}</td><td class="num">${d.W}</td><td class="num">${d.T}</td><td>${d.mat}</td><td>${d.edges}</td><td class="num">${d.qty}</td></tr>`))}`;
  $('#specDlg').showModal();
  if (mods.length) initExplode(mods);
}

let explodeView = null;
function initExplode(mods) {
  explodeView?.dispose();
  explodeView = new ExplodeView($('#explodeView'));
  const show = () => {
    const it = mods.find((q) => q.module.id === $('#exMod').value) || mods[0];
    explodeView.setFactor(+$('#exFactor').value);
    explodeView.setItem(it, { fronts: $('#exFronts').checked });
    const groups = new Set(it.panels.map((p) => (p.group != null ? 'g' + p.group : p.key)));
    $('#exInfo').textContent = `Элементов: ${it.panels.length}, групп разлёта: ${groups.size}. Мышь: вращение, колесо — масштаб.`;
  };
  if (sel.moduleId && mods.some((q) => q.module.id === sel.moduleId)) $('#exMod').value = sel.moduleId;
  $('#exMod').onchange = show;
  $('#exFronts').onchange = show;
  $('#exFactor').oninput = (e) => { $('#exVal').textContent = Math.round(e.target.value * 100) + '%'; explodeView.setFactor(+e.target.value); };
  if ($('#exFit')) $('#exFit').onclick = () => explodeView.fit();
  if ($('#exPng')) $('#exPng').onclick = () => {
    explodeView.draw();
    const a = document.createElement('a');
    a.href = explodeView.renderer.domElement.toDataURL('image/png');
    a.download = `${safeName()}_взрыв_${$('#exMod').selectedOptions[0].textContent.replace(/[\\/:*?"<>|]+/g, '_')}.png`;
    a.click();
  };
  requestAnimationFrame(show);
}
$('#specDlg').addEventListener('close', () => { explodeView?.dispose(); explodeView = null; });

const actions = {
  undo: () => doUndo(),
  redo: () => doRedo(),
  new: () => {
    if (!confirm('Создать новый проект?')) return;
    commit();
    project = newProject();
    applySiteSettingsToProject(project, { forceLighting: true, forcePaths: true });
    sel = { moduleId: null, panelKey: null, fixtureId: null };
    refresh();
    openRoomPlan(true);
  },
  importEkkd: () => { if (!techId) $('#fileEkkd').click(); },
  demoKitchen: async () => {
    if (project.modules.length && !confirm('Открыть «Кухня Самолет (пример)»? Текущий проект можно вернуть через ?.')) return;
    try {
      const p = await samoletKitchen();
      commit();
      project = p;
      sel = { moduleId: null, panelKey: null, fixtureId: null };
      refresh();
      viewer.setView('3d');
      log(`Пример кухни: ${p.modules.length} модулей Самолет, ${p.fixtures.length} объектов`, 'ok');
    } catch (err) { log('Не удалось собрать пример кухни: ' + err.message, 'err'); }
  },
  open: () => $('#fileOpen').click(),
  save: () => download(`${safeName()}.json`, JSON.stringify(project, null, 1), 'application/json', false),
  spec: showSpec,
  bazis: async () => {
    const errs = build.issues.filter((i) => i.level === 'error');
    if (errs.length && !confirm(`Ошибок: ${errs.length}. Всё равно выгрузить?`)) return;
    if (!project.settings.samoletPath && samoletIndex()?.source) {
      project.settings.samoletPath = samoletIndex().source;
    }
    const chk = bazisExportCheck(project, build);
    if (!chk.ok) {
      log(chk.missing.join('; '), 'err');
      alert(chk.missing.join('\n') + '\n\nУкажите папки на вкладке «Каталог».');
      return;
    }
    if (chk.samLibs && !resolveSamoletBase(project)) {
      log('Нет пути к .b3d Самолет', 'err');
      return;
    }
    if (chk.userLibs && !resolveUserCatalogBase(project)) {
      log('Нет пути к папке моих .b3d', 'err');
      return;
    }
    try { await loadHwCatalog(); } catch (_) { /* optional */ }
    // параметрические модули: автофурнитура с bazisFile для OpenFurniture
    for (const it of build.items || []) {
      if (it.virtual || isLib(it.module) || it.fittings?.length) continue;
      it.fittings = autoFittingsForModule(it.module, it.panels).map(enrichFitting);
    }
    const script = toBazisScript(project, build);
    download(`${safeName()}_bazis.js`, script, 'text/javascript');
    const furnN = (build.items || []).reduce((s, it) => s + (it.fittings?.length || 0), 0);
    log(`Скрипт Базиса: ${chk.samLibs || 0} Самолет + ${chk.userLibs || 0} моих + OpenFurniture×${furnN}. Запустите в новой модели.`, 'ok');
  },
  bazisTest: () => { download('bazis_api_test.js', bazisSmokeTest(), 'text/javascript'); log('Тест Базиса сохранён', 'ok'); },
  csv: () => download(`${safeName()}_spec.csv`, specToCSV(computeSpec(project, build)), 'text/csv'),
  onec: () => download(`${safeName()}_1c.json`, JSON.stringify(specTo1C(project, computeSpec(project, build)), null, 1), 'application/json'),
};
document.querySelectorAll('[data-act]').forEach((b) => b.onclick = () => {
  if (currentUser() && !b.hasAttribute('data-denied')) actions[b.dataset.act]();
});
$('#fileOpen').onchange = async (e) => {
  const f = e.target.files[0]; if (!f || techId || !hasPermission(currentUser(), 'projectFiles')) return;
  try { commit(); project = migrateProject(JSON.parse(await f.text())); sel = { moduleId: null, panelKey: null, fixtureId: null }; refresh(); log(`Открыт ${f.name}`, 'ok'); }
  catch (err) { log('Не удалось открыть: ' + err.message, 'err'); }
  e.target.value = '';
};

$('#fileEkkd').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f || techId || !hasPermission(currentUser(), 'importRoom')) return;
  try {
    if (project.modules.length || project.fixtures.length || (project.room?.openings || []).length) {
      if (!confirm('Создать новый проект из eKKD? Текущая сцена будет заменена (можно отменить ↶).')) {
        e.target.value = '';
        return;
      }
    }
    const text = await f.text();
    const { project: p, meta } = projectFromEkkd(text, f.name);
    commit();
    project = migrateProject(p);
    sel = emptySel();
    refresh();
    viewer.setView?.('3d');
    document.querySelector('.tab[data-tab="room"]')?.click();
    log(
      `eKKD «${project.name}»: ${meta.verts} вершин, ${meta.openings} проёмов, ${meta.obstacles} коробов · ${meta.roomHeightMm} мм`,
      'ok',
    );
  } catch (err) {
    log('Не удалось импортировать eKKD: ' + (err?.message || err), 'err');
  }
  e.target.value = '';
};

window.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, select, textarea, [contenteditable="true"]')) return;
  const chord = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  const copyShortcut = e.code === 'KeyD' || (e.code === 'KeyC' && window.getSelection()?.isCollapsed !== false);
  if (chord && !e.shiftKey && !e.altKey && !e.repeat && copyShortcut && duplicateSelection()) {
    e.preventDefault();
    return;
  }
  // Ctrl+Z — назад; Ctrl+Y / Ctrl+Shift+Z — вперёд (любые действия на сцене)
  if (chord && k === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); return; }
  if (chord && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); doRedo(); return; }
  if (e.key === 'Delete') {
    commit();
    if (sel.obstacleId) {
      project.room.obstacles = (project.room.obstacles || []).filter((q) => q.id !== sel.obstacleId);
      sel = emptySel();
    } else if (sel.openingId) {
      project.room.openings = (project.room.openings || []).filter((q) => q.id !== sel.openingId);
      sel = emptySel();
    } else if (sel.fixtureId) {
      project.fixtures = project.fixtures.filter((f) => f.id !== sel.fixtureId);
      sel = emptySel();
    } else if (sel.moduleId && !String(sel.moduleId).startsWith('__top')) {
      const m = mod(sel.moduleId);
      if (sel.panelKey) { if (!isLib(m)) (m.overrides[sel.panelKey] ||= {}).removed = true; sel.panelKey = null; }
      else { project.modules = project.modules.filter((q) => q !== m); sel = emptySel(); }
    }
    refresh();
  }
  if (e.key === 'Escape') {
    sel = emptySel();
    viewer.setMode('select');
    placeEntry = null;
    fixtureCopy = null;
    updateModeBadge();
    try { renderUserObjectsLib(); } catch (_) {}
    refresh();
  }
});

// ---------- Опросник ТЗ > промпт ИИ ----------
let brief = loadBrief();

function readBriefForm() {
  brief = {
    shape: $('#brShape').value,
    mainWall: $('#brMain').value,
    secondWall: $('#brSecond').value,
    corner: $('#brCorner').value,
    fill: $('#brFill').value,
    tall: $('#brTall').value,
    sink: $('#brSink').checked ? 'yes' : 'no',
    hob: $('#brHob').checked ? 'yes' : 'no',
    oven: $('#brOven').checked ? 'yes' : 'no',
    dishwasher: $('#brDw').checked ? 'yes' : 'no',
    hood: $('#brHood').checked ? 'yes' : 'no',
    decor: $('#brDecor').value,
    depth: $('#brDepth').value,
    replace: $('#brReplace').checked,
    freeText: $('#brFree').value,
  };
  saveBrief(brief);
  return brief;
}

function fillBriefForm() {
  const b = brief;
  $('#brShape').value = b.shape;
  $('#brMain').value = b.mainWall;
  $('#brSecond').value = b.secondWall;
  $('#brCorner').value = b.corner;
  $('#brFill').value = b.fill;
  $('#brTall').value = b.tall;
  $('#brSink').checked = b.sink === 'yes';
  $('#brHob').checked = b.hob === 'yes';
  $('#brOven').checked = b.oven === 'yes';
  $('#brDw').checked = b.dishwasher === 'yes';
  $('#brHood').checked = b.hood === 'yes';
  $('#brDecor').value = b.decor || 'KF';
  $('#brDepth').value = b.depth || '560';
  $('#brReplace').checked = b.replace !== false;
  $('#brFree').value = b.freeText || '';
  syncBriefShape();
}

function syncBriefShape() {
  const corner = $('#brShape').value !== 'linear';
  $('#brSecondWrap').style.display = corner ? '' : 'none';
  $('#brCornerWrap').style.display = corner ? '' : 'none';
}

function refreshBriefPreview() {
  const text = buildAiPrompt(project, readBriefForm());
  $('#brPreview').value = text;
  const L = project.room.length, D = project.room.depth;
  $('#brHint').textContent = `Комната ${L}?${D}. Стены A=${L}, B=${D}, C=${L}, D=${D} мм. Промпт для вставки в чат ИИ.`;
  return text;
}

document.querySelectorAll('#tab-brief select, #tab-brief input, #tab-brief textarea').forEach((el) => {
  if (el.id === 'brPreview') return;
  el.addEventListener('change', () => { syncBriefShape(); refreshBriefPreview(); });
  el.addEventListener('input', () => { if (el.id === 'brFree') refreshBriefPreview(); });
});
$('#brShape').addEventListener('change', syncBriefShape);

$('#brCopy').onclick = async () => {
  refreshBriefPreview();
  if (await copyTextFrom($('#brPreview'))) {
    log('Промпт скопирован — вставьте в чат ИИ (Ctrl+V)', 'ok');
  } else {
    log('Промпт выделен. Нажмите Ctrl+C, чтобы скопировать.', 'warn');
  }
};
$('#brDownload').onclick = () => {
  const text = refreshBriefPreview();
  download(`${safeName()}_tz_ai.md`, text, 'text/markdown', false);
  log('ТЗ сохранено в .md — можно приложить к сообщению в чат ИИ', 'ok');
};
$('#brToCmd').onclick = () => {
  const b = readBriefForm();
  const corner = b.shape === 'corner'
    ? ` угловую, угол ${b.corner}, основная стена ${b.mainWall}`
    : b.shape === 'u' ? ` П-образную, основная стена ${b.mainWall}` : ` линейную вдоль стены ${b.mainWall}`;
  const tall = b.tall === 'none' ? '' : `, пенал ${b.tall === 'right' ? 'справа' : 'слева'}`;
  const rows = ({ full: 'нижние и верхние модули', base_only: 'только нижние', wall_only: 'только верхние' })[b.fill];
  const phrase = `Построй кухню${corner}${tall}. ${rows}. Декор ${b.decor}.`
    + (b.sink === 'yes' ? ' С мойкой.' : '')
    + (b.hob === 'yes' ? ' С варочной.' : '')
    + (b.oven === 'yes' ? ' С духовкой.' : '')
    + (b.freeText ? ' ' + b.freeText.trim() : '')
    + ' (полный промпт — вкладка «ТЗ > ИИ»).';
  $('#cmd').value = phrase;
  log('Краткая фраза в поле команд. Для сборки через ИИ скопируйте полный промпт кнопкой выше.', 'ok');
};

// Обновлять превью при смене вкладки на brief
document.querySelectorAll('.tab').forEach((t) => {
  t.addEventListener('click', () => {
    if (t.dataset.tab === 'brief') refreshBriefPreview();
  });
});

fillBriefForm();

// ---------- LLM (LM Studio) ----------
let llmSettings = loadLlmSettings();

function fillLlmForm() {
  $('#llmUrl').value = llmSettings.baseUrl;
  $('#llmMode').value = llmSettings.mode || 'lmstudio';
  $('#llmKey').value = llmSettings.apiKey || '';
  const sel = $('#llmModel');
  const cur = llmSettings.model || '';
  if (![...sel.options].some((o) => o.value === cur) && cur) {
    const o = document.createElement('option');
    o.value = cur; o.textContent = cur;
    sel.appendChild(o);
  }
  sel.value = cur;
}

function readLlmForm() {
  llmSettings = {
    ...llmSettings,
    baseUrl: $('#llmUrl').value.trim() || 'http://127.0.0.1:1234',
    mode: $('#llmMode').value,
    model: $('#llmModel').value,
    apiKey: $('#llmKey').value.trim(),
  };
  saveLlmSettings(llmSettings);
  return llmSettings;
}

async function refreshLlmModels() {
  const st = $('#llmStatus');
  try {
    readLlmForm();
    st.textContent = 'Запрос списка моделей…';
    const models = await listModels(llmSettings);
    const sel = $('#llmModel');
    const prev = sel.value;
    sel.innerHTML = '<option value="">— авто (загруженная) —</option>'
      + models.map((m) => `<option value="${m.id}">${m.label}</option>`).join('');
    if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
    st.textContent = models.length
      ? `Моделей: ${models.length}` + (models.some((m) => m.loaded) ? ', есть загруженные ?' : ' (ни одна не загружена в LM Studio)')
      : 'Список пуст';
  } catch (e) {
    st.textContent = 'Не удалось связаться с сервером: ' + e.message
      + '. Проверьте LM Studio > Developer > Local Server (Start) и CORS.';
  }
}

$('#llmRefresh').onclick = () => refreshLlmModels();
['llmUrl', 'llmMode', 'llmModel', 'llmKey'].forEach((id) => {
  $('#' + id).onchange = () => readLlmForm();
});

$('#llmBuild').onclick = async () => {
  const st = $('#llmStatus');
  const btn = $('#llmBuild');
  btn.disabled = true;
  try {
    await loadSamoletIndex();
    readLlmForm();
    const b = readBriefForm();
    const { project: p, report, plan } = await planKitchenWithLlm(project, b, llmSettings, (m) => { st.textContent = m; });
    commit();
    project = p;
    sel = { moduleId: null, panelKey: null, fixtureId: null };
    refresh();
    viewer.setView('3d');
    st.textContent = `Готово: ${p.modules.length} модулей, ${(plan.fixtures || []).length} объектов.`;
    log('LLM: ' + report.slice(0, 12).join(' · ') + (report.length > 12 ? '…' : ''), 'ok');
  } catch (e) {
    st.textContent = 'Ошибка: ' + e.message;
    log('LLM: ' + e.message, 'err');
  } finally {
    btn.disabled = false;
  }
};

fillLlmForm();

renderLibrary();
renderFixturesLib();
loadUserCatalog();
initSamolet();
log('Готово. Вкладка «ТЗ > ИИ» — опросник для сборки кухни через агента. Стены A–D.');

// ===== Keystone patches (viewport bar, column resize, constructions place) =====
let placeCtorEntry = null;
let planEditLayer = 'floor';
let _planResizeObs = null;
let _planLastW = 0;
let _planLastH = 0;
let _planDragBase = null;

function renderWallPropsPanel(part) {
  const el = $('#wallPropsPanel');
  if (!el) return;
  const wallSel = part || (viewer.roomSel?.kind === 'wall' ? viewer.roomSel : null);
  if (!wallSel || wallSel.kind === 'ceiling' || wallSel.edgeIndex == null) {
    if (viewer.roomSel?.kind === 'ceiling') {
      el.innerHTML = `<p class="muted">Потолок: режим ${project.room.ceiling?.mode || 'flat'}, точек ${project.room.ceiling?.samples?.length || 0}.</p>`;
      return;
    }
    el.innerHTML = renderWallPropsHtml(null);
    return;
  }
  ensureAdvancedFields(project.room);
  const survey = wallSurvey(project.room, wallSel.edgeIndex);
  const keepFocus = viewer.propFocus;
  el.innerHTML = renderWallPropsHtml(survey);
  el.querySelectorAll('[data-wp]').forEach((inp) => {
    const focusKey = () => {
      const k = inp.dataset.wp;
      if (k === 'wallColor' || k.startsWith('len:')) { viewer.setPropFocus(null); return; }
      viewer.setPropFocus(k);
      renderPlanEditor();
    };
    inp.onfocus = focusKey;
    inp.onpointerdown = focusKey;
    inp.onblur = () => {
      setTimeout(() => {
        if (!el.contains(document.activeElement)) {
          viewer.setPropFocus(null);
          renderPlanEditor();
        }
      }, 120);
    };
    inp.onchange = () => {
      commit();
      const key = inp.dataset.wp;
      const v = +inp.value;
      if (key === 'wallColor') {
        (project.room.wallColors ||= {})[wallSel.edgeIndex] = parseInt(inp.value.replace('#', ''), 16);
      } else if (key === 'lengthFloor') setWallLengthAt(project.room, wallSel.edgeIndex, 0, v);
      else if (key === 'lengthRef') setWallLengthAt(project.room, wallSel.edgeIndex, project.room.yRef || 900, v);
      else if (key === 'lengthCeil') setWallLengthAt(project.room, wallSel.edgeIndex, project.room.height || 2700, v);
      else if (key.startsWith('len:')) setWallLengthAtLevel(project.room, wallSel.edgeIndex, key.slice(4), v);
      const foc = key === 'wallColor' || key.startsWith('len:') ? null : key;
      refresh();
      viewer.setPropFocus(foc);
      const again = el.querySelector(`[data-wp="${key}"]`);
      if (again) again.focus();
    };
  });
  if (keepFocus) {
    viewer.setPropFocus(keepFocus);
    const again = el.querySelector(`[data-wp="${keepFocus}"]`);
    if (again) again.focus();
  }
}

async function placeCommOnWall(part) {
  const segs = roomWallSegments(project.room);
  const seg = segs.find((s) => s.edgeIndex === part.edgeIndex);
  if (!seg) return;
  const tx = (seg.x2 - seg.x1) / seg.len, tz = (seg.z2 - seg.z1) / seg.len;
  const along = Math.round(((part.point?.x ?? seg.midX) - seg.x1) * tx + ((part.point?.z ?? seg.midZ) - seg.z1) * tz);
  const res = await showRoomPrompt({
    title: `Коммуникация на стене ${part.letter}`,
    fields: [
      { key: 'kind', label: 'Тип: socket_block | vent_round | vent_square | pipe_water | pipe_sewer | pipe_gas', type: 'text', value: 'socket_block' },
      { key: 'offset', label: 'Отступ вдоль стены, мм', value: Math.max(0, along), step: 10 },
      { key: 'elev', label: 'Высота от пола, мм', value: Math.round(part.y || 1100), step: 10 },
    ],
  });
  if (!res) return;
  const kindRaw = String(res.kind || 'socket_block').trim().toLowerCase();
  const type = kindRaw.includes('vent_round') || kindRaw === 'vent_r' ? 'vent_round'
    : kindRaw.includes('vent') ? 'vent_square'
    : kindRaw.includes('sewer') ? 'pipe_sewer'
    : kindRaw.includes('gas') ? 'pipe_gas'
    : kindRaw.includes('water') || kindRaw.includes('pipe') ? 'pipe_water'
    : 'socket_block';
  const wall = seg.wall || 'back';
  const pose = placeOnWall(project.room, wall, +res.offset || 0, 0, 40);
  const f = createFixture(type, pose.x, pose.z, pose.rot, +res.elev || 1100);
  if (isWallPlateKind(FIXTURE_CATALOG[type].kind)) {
    f.wallMount = { wallId: project.room.wallIds[seg.edgeIndex], offset: Math.max(0, +res.offset || 0) };
    if (!wallMountedFixturePose(project.room, f)) {
      log('Объект не помещается на выбранной стене', 'warn');
      return;
    }
  }
  commit();
  project.fixtures.push(f);
  refresh();
  log(`Коммуникация ${fixtureTitle(f)} на стене ${part.letter} @ ${res.offset}/${res.elev}`, 'ok');
}

function syncPlanLayerButtons() {
  const box = document.querySelector('.plan-layers');
  const lvls = project.room.levels || [];
  if (!lvls.some((l) => l.id === planEditLayer)) planEditLayer = 'floor';
  if (box) {
    box.innerHTML = lvls.map((l) => `<button type="button" data-plan-layer="${l.id}"
      title="${l.name}, ${Math.round(+l.h)} мм">${l.name}</button>`).join('');
  }
  document.querySelectorAll('[data-plan-layer]').forEach((b) => {
    b.classList.toggle('active', b.dataset.planLayer === planEditLayer);
  });
}
document.querySelector('.plan-layers')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-plan-layer]');
  if (!b) return;
  planEditLayer = b.dataset.planLayer;
  renderPlanEditor();
});

function floorWallLen(room, i) {
  const p = room.planFloor || [];
  const a = p[i], b = p[(i + 1) % p.length];
  return a && b ? Math.hypot(b.x - a.x, b.z - a.z) : 0;
}

/**
 * После перестроения плана: цвета стен и проёмы — по постоянным id стен.
 * Проём на развёрнутой стене отражается, отступ ограничивается длиной стены.
 * Возвращает число проёмов, чьих стен больше нет.
 */
function remapRoomWalls(room, ops, oldIds, oldLens, oldColors, walls) {
  const ids = room.wallIds || [];
  const colors = {};
  for (const [k, c] of Object.entries(oldColors || {})) {
    const ki = +k;
    if (!Number.isInteger(ki) || String(ki) !== k) { colors[k] = c; continue; }
    const ni = ids.indexOf(oldIds[ki]);
    if (ni >= 0) colors[ni] = c;
  }
  room.wallColors = colors;
  let lost = 0;
  room.openings = ops.filter((op) => {
    if (!op.wallId) return true;
    const ni = ids.indexOf(op.wallId);
    if (ni < 0) { lost++; return false; }
    const len = floorWallLen(room, ni);
    const w = +op.width || 0;
    let off = +op.offset || 0;
    if (walls[ni]?.reversed) off = (oldLens[oldIds.indexOf(op.wallId)] ?? len) - off - w;
    op.offset = Math.round(Math.max(0, Math.min(off, len - w)));
    op.edgeIndex = ni;
    return true;
  });
  return lost;
}

/** План сдвинули к началу координат — сдвинуть всё, что стоит в комнате. */
function shiftRoomContents(dx, dz) {
  dx = Math.round(+dx || 0);
  dz = Math.round(+dz || 0);
  if (!dx && !dz) return;
  const mv = (o) => {
    if (Number.isFinite(+o.x)) o.x = Math.round(+o.x + dx);
    if (Number.isFinite(+o.z)) o.z = Math.round(+o.z + dz);
  };
  (project.modules || []).forEach(mv);
  (project.fixtures || []).filter((f) => !f.moduleId).forEach(mv);
  project.countertops.forEach(mv);
  (project.cornices || []).forEach(mv);
  (project.room.obstacles || []).forEach(mv);
  (project.room.ceiling?.samples || []).forEach(mv);
  log(`Содержимое комнаты сдвинуто вместе с планом (${dx}, ${dz} мм)`, 'info');
}

/** Гибкий редактор плана: стены от любой вершины, длины/углы, без обязательного замыкания. */
function openRoomPlan(isNew = false) {
  const room = project.room;
  ensureAdvancedFields(room);
  const closed = !isOpenRoom(room);
  const nW = wallEdgeCount(room);
  const levels = isNew
    ? [
      { id: 'floor', name: 'Пол', h: 0 },
      { id: 'ceil', name: 'Потолок', h: +room.height || 2700 },
    ]
    : levelsWithPlans(room).map((l) => {
      const pts = (closed ? l.plan : l.plan.slice(0, nW + 1)).map((p) => ({ x: +p.x, z: +p.z }));
      return { id: l.id, name: l.name, h: l.h, chain: chainFromPoints(pts, closed) };
    });
  const oldIds = isNew ? [] : room.wallIds.slice();
  openPlanEditorGraph({
    levels,
    wallThick: room.wallThick || 100,
    wallIds: isNew ? null : oldIds,
    wallNames: isNew ? null : room.wallNames,
    onImportEkkd: () => $('#fileEkkd')?.click(),
    onApply: ({ closed: cl, levels: lv, wallThick, walls = [], wallNames = {} }) => {
      if (!isNew) commit();
      if (isNew) room.openings = [];
      const oldColors = room.wallColors || {};
      const oldLens = oldIds.map((_, i) => floorWallLen(room, i));
      const ops = room.openings || [];
      for (const op of ops) {
        if (!op.wallId && op.edgeIndex != null) op.wallId = oldIds[+op.edgeIndex];
      }
      room.openings = [];
      room.wallIds = walls.map((w) => w.id);
      const shift = applyDrawnRoom(room, { levels: lv, closed: cl });
      room.wallThick = wallThick;
      const n = wallEdgeCount(room);
      if (walls.length !== n) room.wallIds = [];
      room.wallNames = wallNames;
      ensureAdvancedFields(room);
      const lost = remapRoomWalls(room, ops, oldIds, oldLens, oldColors, walls);
      for (const f of project.fixtures) {
        const mount = f.wallMount;
        if (!mount) continue;
        const i = room.wallIds.indexOf(mount.wallId);
        const oldLength = oldLens[oldIds.indexOf(mount.wallId)];
        if (walls[i]?.reversed && oldLength != null) mount.offset = Math.max(0, oldLength - mount.offset);
      }
      if (!isNew) shiftRoomContents(shift.dx, shift.dz);
      ensureAdvancedFields(room);
      planEditLayer = 'floor';
      log(`Помещение: ${n} стен, контур ${cl ? 'замкнут' : 'открыт'}, уровней ${lv.length} (${lv.map((l) => l.name).join(', ')})`, 'ok');
      if (lost) log(`Удалено проёмов на исчезнувших стенах: ${lost}`, 'warn');
      refresh();
      renderPlanEditor();
      viewer.setView('3d');
    },
  });
}
document.querySelector('#btnPlanFromPoint')?.addEventListener('click', () => openRoomPlan(false));
document.querySelector('#btnResetRect')?.addEventListener('click', () => {
  const room = project.room;
  const L = Math.round(+room.length || 4000), D = Math.round(+room.depth || 3500);
  const title = planLayerLabel(planEditLayer, room);
  if (!confirm(`Сбросить контур «${title}» в прямоугольник ${L}×${D} мм?`)) return;
  commit();
  resetPlanLayerToRect(room, planEditLayer);
  log(`Контур «${title}» — прямоугольник ${L}×${D}`, 'ok');
  refresh();
  renderPlanEditor();
});

function renderPlanEditor() {
  const wrap = document.querySelector('#planSvgWrap');
  if (!wrap || typeof renderPlanSvg !== 'function') return;
  ensureAdvancedFields(project.room);
  syncPlanLayerButtons();
  const verts = planByLayer(project.room, planEditLayer);
  const selEdge = viewer.roomSel?.kind === 'wall' ? viewer.roomSel.edgeIndex : null;
  const opts = {
    verts,
    layerLabel: planLayerLabel(planEditLayer, project.room),
    selectedEdge: selEdge,
    propFocus: viewer.propFocus || null,
    baseline: _planDragBase,
    onEdgeClick: (ei) => {
      unifyRoomPlan(project.room);
      viewer.setRoomSelection({ kind: 'wall', edgeIndex: ei, letter: roomWallLabel(ei) });
      renderWallPropsPanel({ kind: 'wall', edgeIndex: ei, letter: roomWallLabel(ei) });
      renderPlanEditor();
    },
    onVertexDown: (i) => {
      // снимок ДО изменения — Ctrl+Z вернёт исходное
      commit();
      unifyRoomPlan(project.room);
      ensureAdvancedFields(project.room);
      const plan = planByLayer(project.room, planEditLayer);
      _planDragBase = {
        i,
        verts: plan.map((p) => ({ x: +p.x, z: +p.z })),
      };
    },
    onVertexDrag: (i, x, z) => {
      unifyRoomPlan(project.room);
      ensureAdvancedFields(project.room);
      const plan = planByLayer(project.room, planEditLayer);
      if (!plan[i]) return;
      plan[i].x = x; plan[i].z = z;
      if (planEditLayer === 'floor') syncSimpleAABB(project.room);
      opts.baseline = _planDragBase;
      opts.verts = plan;
      renderPlanSvg(wrap, project.room, opts);
    },
    onVertexUp: () => {
      _planDragBase = null;
      refresh();
      renderWallPropsPanel();
    },
  };
  renderPlanSvg(wrap, project.room, opts);
  _planLastW = Math.round(wrap.clientWidth);
  _planLastH = Math.round(wrap.clientHeight);
  if (!_planResizeObs) {
    _planResizeObs = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      const w = Math.round(r?.width || wrap.clientWidth);
      const h = Math.round(r?.height || wrap.clientHeight);
      if (!wrap.isConnected || w < 40 || h < 40) return;
      if (w === _planLastW && h === _planLastH) return;
      _planLastW = w;
      _planLastH = h;
      renderPlanEditor();
    });
    _planResizeObs.observe(wrap);
  }
}

function startOutlinePlacement(type, name, p) {
  placeEntry = { type, name, p };
  viewer.placeRot = 0;
  viewer.setMode('place');
  viewer.previewAtPointer();
  updateModeBadge();
  log(`Постановка «${name}»: клик по сцене. Esc — отмена.`, 'ok');
}

const outlineConstructions = new Map([
  ...['outline_wall', 'outline_base', 'outline_tall'].map((type) => [type, {
    type,
    title: MODULE_TYPES[type].title,
    p: { ...MODULE_TYPES[type].p, ...(type !== 'outline_wall' && { legHeight: 100, plinth: 100 }) },
  }]),
  ['outline_corner_wall', { type: 'outline_wall', title: 'Верхний угловой габарит',
    p: { ...MODULE_TYPES.outline_wall.p, width: 950, depth: 350, corner: { side: 'right', offset: 600, width: 50, depth: 50 } } }],
  ['outline_corner_base', { type: 'outline_base', title: 'Нижний угловой габарит',
    p: { ...MODULE_TYPES.outline_base.p, width: 1000, legHeight: 100, plinth: 100,
      corner: { side: 'left', offset: 400, width: 40, depth: 90 } } }],
]);

function renderConstructionsLib() {
  const el = document.querySelector('#constructionsLib');
  if (!el || !CONSTRUCTION_CATALOG) return;
  const activeId = viewer.placeCtor?.id || viewer.surfacePlacement?.source.id;
  el.innerHTML = CONSTRUCTION_CATALOG.map((c) => `
    <button type="button" class="ctor-card${activeId === c.id ? ' active' : ''}" data-ctor="${c.id}">
      <div class="ctor-ico">${(CTOR_ICONS && CTOR_ICONS[c.id]) || ''}</div>
      <div class="ctor-title">${c.title}</div>
      <div class="muted">${c.kind === 'opening' ? `${c.width}×${c.height}` : `${c.w}×${c.d}`}</div>
  </button>`).join('') + (techId ? [...outlineConstructions] : []).map(([id, { type, title, p }]) => {
      return `<button type="button" class="ctor-card" data-outline="${id}">
        <div class="ctor-ico">${outlinePreview({ type, p })}</div>
        <div class="ctor-title">${title}</div>
        <div class="muted">${p.width}×${p.height}×${p.depth + (p.corner?.depth ?? 0)}</div>
        ${p.legHeight && p.plinth ? `<div class="muted">Ножки и цоколь ${p.legHeight} мм</div>` : ''}
      </button>`;
    }).join('');
  el.querySelectorAll('[data-outline]').forEach((node) => {
    const { type, title, p } = outlineConstructions.get(node.dataset.outline);
    node.onclick = () => startOutlinePlacement(type, title, structuredClone(p));
  });
  el.querySelectorAll('[data-ctor]').forEach((node) => {
    node.onclick = () => {
      const c = CONSTRUCTION_CATALOG.find((q) => q.id === node.dataset.ctor);
      if (!c) return;
      if (c.kind !== 'opening') {
        startObstaclePlacement(c, true);
        return;
      }
      placeCtorEntry = c;
      viewer.setMode('placeCtor', c);
      updateModeBadge();
      renderConstructionsLib();
      log(`Постановка «${c.title}»: клик по стене. Esc — отмена.`, 'ok');
    };
  });
}

function startObstaclePlacement(source, newObject, copying = false) {
  const roomHeight = +project.room.height || 2700;
  const height = Math.max(10, +source.y1 - +source.y0);
  const h = newObject && !copying ? Math.min(height, roomHeight) : height;
  const bottom = newObject && !copying ? Math.min(+source.y0, roomHeight - h) : +source.y0;
  startSurfacePlacement(source, newObject, 'obstacle', { w: +source.w, h, d: +source.d, bottom },
    newObject ? 'free' : 'wall');
}

function startObjPlacement(source, newObject, copying = false) {
  const { w, h, d } = fixtureDims(source);
  const onWall = source.place === 'wall';
  const bottom = newObject && !copying ? 0 : (+source.elev || 0) - (onWall ? h / 2 : 0);
  startSurfacePlacement(source, newObject, 'obj', {
    w, h, d, bottom, followCursorY: newObject && !copying, onWorktop: !onWall && !copying,
  }, copying || (newObject && !onWall) ? 'free' : 'wall');
}

function startNewCountertop(source = null) {
  const mat = source?.mat || project.settings.topMat;
  const top = { width: 1200, depth: 600, thickness: th(mat), elev: 870, rot: 0, ...source,
    title: 'Столешница', mat, moduleIds: [] };
  startSurfacePlacement(top, true, 'countertop',
    { w: top.width, d: top.depth, h: top.thickness, bottom: top.elev }, 'free');
}

function duplicateSelection() {
  if (viewer.mode !== 'select' || viewer.tapeMode || viewer.press?.dragging) return false;
  const ob = project.room.obstacles?.find((item) => item.id === sel.obstacleId);
  const op = project.room.openings?.find((item) => item.id === sel.openingId);
  const fx = fix(sel.fixtureId);
  const top = countertopById(sel.moduleId);
  const module = mod(sel.moduleId);
  if (ob) startObstaclePlacement(structuredClone(ob), true, true);
  else if (op) {
    const title = op.type === 'door' ? 'Дверь' : 'Окно';
    const ctor = { ...structuredClone(op), kind: 'opening', title, copying: true };
    viewer.setMode('placeCtor', ctor);
    updateModeBadge();
  } else if (fx?.type === 'userobj') startObjPlacement(structuredClone(fx), true, true);
  else if (fx) {
    const type = resolveFixtureType(fx.type);
    const def = FIXTURE_CATALOG[type];
    if (!def) return false;
    const source = resolveFixture(project, fx, build);
    startPlaceFixture({ ...def, id: type }, structuredClone(source));
  } else if (top) startNewCountertop(top);
  else if (module) {
    const copy = structuredClone(module);
    delete copy.ekkdLabelNumber;
    placeEntry = { type: module.type, name: moduleTitle(module), p: module.p, mat: module.mat, copy };
    viewer.setMode('place');
    viewer.placeRot = +module.rot || 0;
    updateModeBadge();
  } else return false;
  viewer.previewAtPointer();
  log('Копия готова к установке. Клик — поставить, Esc — отменить.', 'ok');
  return true;
}

function startSurfacePlacement(source, newObject, kind, size, surface) {
  placeCtorEntry = null;
  viewer.setMode('placeSurface', {
    source, newObject, kind, ...size, title: source.name || source.title || 'Объект',
    surface, side: 'back', rot: +source.rot || 0,
  });
  updateModeBadge();
  renderConstructionsLib();
  renderUserObjectsLib();
  renderCommLib();
}

function placeSurfaceObject(data, pose) {
  const { source, kind, newObject, w, h, d } = data;
  const { x, z, bottom, rot } = pose;
  const round = (n) => Math.round(n * 1000) / 1000;
  const valid = kind === 'obstacle' ? project.room.obstacles?.includes(source) : project.fixtures.includes(source);
  if (!newObject && !valid) {
    viewer.h.onCancelPlace?.();
    return;
  }
  commit();
  if (kind === 'obstacle') {
    const ob = newObject ? newObstacle({ name: data.title, w, d, color: source.color ?? 0xb0a090 }) : source;
    Object.assign(ob, { x: round(x - w / 2), z: round(z - d / 2), y0: round(bottom), y1: round(bottom + h), rot });
    if (newObject) (project.room.obstacles ||= []).push(ob);
    sel = { ...emptySel(), obstacleId: ob.id };
  } else if (kind === 'countertop') {
    const id = '__top_' + newId();
    const a = localToWorld({ x, z, rot }, -w / 2, 0, -d / 2);
    const { width, depth, thickness, mat, name, ekkd } = source;
    project.countertops.push({ id, x: round(a.x), z: round(a.z), elev: round(bottom), rot, width, depth, thickness, mat, name,
      moduleIds: [], ...(ekkd ? { ekkd: structuredClone(ekkd) } : {}) });
    sel = { ...emptySel(), moduleId: id };
  } else {
    const created = newObject ? createFixture('userobj') : null;
    const f = newObject ? { ...created, ...source, id: created.id } : source;
    Object.assign(f, {
      x: round(x), z: round(z), elev: round(bottom + (f.place === 'wall' ? h / 2 : 0)), rot,
      rx: 0, rz: 0, edgeIndex: null, nx: null, nz: null,
    });
    if (newObject) project.fixtures.push(f);
    sel = { ...emptySel(), fixtureId: f.id };
  }
  viewer.setMode('select');
  updateModeBadge();
  refresh();
  log(`Установлен объект «${data.title}»`, 'ok');
}

function placeCtorAt(ctor, hit) {
  if (!ctor || !hit) return;
  commit();
  unifyRoomPlan(project.room);
  const ei = hit.edgeIndex;
  const seg = roomWallSegments(project.room).find((s) => s.edgeIndex === ei);
  const width = +ctor.width || 900;
  const height = +ctor.height || 2100;
  const along = seg ? ((hit.point.x - seg.x1) * (seg.x2 - seg.x1) + (hit.point.z - seg.z1) * (seg.z2 - seg.z1)) / seg.len : 0;
  const offset = Math.max(0, Math.round(along - width / 2));
  const sill = ctor.copying ? (+ctor.sill || 0)
    : ctor.type === 'window' ? Math.max(0, Math.round(hit.point.y - height / 2)) : 0;
  const op = newOpening({ wall: seg?.wall || hit.wall, edgeIndex: ei, type: ctor.type, offset, width, sill, height,
    ...(ctor.copying ? { frameColor: ctor.frameColor, color: ctor.color } : {}) });
  project.room.openings.push(op);
  sel = { ...emptySel(), openingId: op.id };
  if (ctor.copying) {
    viewer.setMode('select');
    updateModeBadge();
  }
  log(`Проём «${ctor.title}» · ${roomWallLabel(ei)} · ${offset}`, 'ok');
  refresh();
}

function initColumnResize() {
  const left = document.querySelector('aside.left');
  const right = document.querySelector('aside.right');
  if (!left || !right) return;
  const KEY_L = 'ks3d-aside-left-w', KEY_R = 'ks3d-aside-right-w';
  const apply = (el, w) => {
    const n = Math.max(180, Math.min(Math.floor(window.innerWidth * 0.5), Math.round(w)));
    el.style.width = n + 'px';
    return n;
  };
  const savedL = +localStorage.getItem(KEY_L), savedR = +localStorage.getItem(KEY_R);
  if (savedL >= 180) apply(left, savedL);
  if (savedR >= 180) apply(right, savedR);
  document.querySelectorAll('.col-resizer').forEach((handle) => {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const side = handle.dataset.side;
      const aside = side === 'left' ? left : right;
      const startX = e.clientX, startW = aside.getBoundingClientRect().width;
      handle.classList.add('active');
      const onMove = (ev) => apply(aside, side === 'left' ? startW + (ev.clientX - startX) : startW - (ev.clientX - startX));
      const onUp = () => {
        handle.classList.remove('active');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        localStorage.setItem(side === 'left' ? KEY_L : KEY_R, String(Math.round(aside.getBoundingClientRect().width)));
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  });
}

function setTapeModeUi(on) {
  viewer.setTapeMode(!!on);
  document.querySelector('#btnTapeBar')?.classList.toggle('active', !!viewer.tapeMode);
  if (viewer.tapeMode) {
    log('Рулетка: клик — первая точка, второй клик — длина в мм. Esc — сброс/выкл. Кнопка ещё раз — выкл.', 'ok');
  }
}
viewer.h.onTapeMode = (on) => {
  document.querySelector('#btnTapeBar')?.classList.toggle('active', !!on);
};
viewer.h.onTapeHint = (msg) => log(msg, 'warn');
viewer.h.onTapeMeasure = (mm) => log(`Замер: ${mm.toLocaleString('ru-RU')} мм`, 'ok');

const surfaceBar = $('#surfacePlacementBar');
const surfaceSelect = $('#placementSurface');
const faceSelect = $('#placementFace');
const surfaceHints = {
  wall: 'Кликните по стене. Можно выбрать грань объекта.',
  floor: 'Кликните по полу. R — поворот.',
  ceiling: 'Кликните по полу под нужной точкой потолка. R — поворот.',
};
viewer.h.onSurfacePlacementHint = (hint) => {
  if (surfaceBar.hidden) return;
  const el = $('#placementSurfaceHint');
  const text = hint || surfaceHints[surfaceSelect.value];
  if (el.textContent !== text) el.textContent = text;
};
viewer.h.onSurfacePlacementMode = (data) => {
  surfaceBar.hidden = !data || data.newObject;
  if (surfaceBar.hidden) return;
  surfaceSelect.value = data.surface;
  faceSelect.value = data.side;
  $('#placementFaceLabel').hidden = data.surface !== 'wall';
  viewer.h.onSurfacePlacementHint('');
};
surfaceSelect.onchange = faceSelect.onchange = () => {
  $('#placementFaceLabel').hidden = surfaceSelect.value !== 'wall';
  viewer.h.onSurfacePlacementHint('');
  viewer.setPlacementSurface(surfaceSelect.value, faceSelect.value);
};
surfaceBar.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  viewer.h.onCancelPlace?.();
});
$('#cancelSurfacePlacement').onclick = () => viewer.h.onCancelPlace?.();
$('#newCountertop').onclick = () => startNewCountertop();

// wire viewer placeCtor / wall hooks if viewer already constructed
if (typeof viewer !== 'undefined' && viewer.h) {
  viewer.h.onPlaceCtor = placeCtorAt;
  viewer.h.onPlaceSurface = placeSurfaceObject;
  viewer.h.onPlaceCtorHint = (msg) => log(msg, 'warn');
  viewer.h.onWallSelect = (part) => {
    if ($('#commsMode')?.checked && part?.kind === 'wall') {
      placeCommOnWall(part);
      return;
    }
    renderWallPropsPanel(part);
    if (part?.kind === 'wall') {
      document.querySelector('.tab[data-tab="room"]')?.click();
      renderPlanEditor();
    }
  };
  viewer.h.onWallHandleDown = (info) => {
    commit();
    unifyRoomPlan(project.room);
    ensureAdvancedFields(project.room);
    const layer = info.layer || 'floor';
    const plan = planByLayer(project.room, layer);
    _planDragBase = {
      i: info.vertIndex,
      verts: plan.map((p) => ({ x: +p.x, z: +p.z })),
      layer,
    };
    planEditLayer = layer;
    syncPlanLayerButtons();
    viewer.setWallHandleBaseline?.(_planDragBase);
  };
  viewer.h.onWallHandleDrag = (info, x, z) => {
    unifyRoomPlan(project.room);
    ensureAdvancedFields(project.room);
    const layer = info.layer || 'floor';
    const plan = planByLayer(project.room, layer);
    if (!plan[info.vertIndex]) return;
    plan[info.vertIndex].x = Math.round(x / 10) * 10;
    plan[info.vertIndex].z = Math.round(z / 10) * 10;
    if (layer === 'floor') syncSimpleAABB(project.room);
    // лёгкий live-preview без полной пересборки мебели
    if (!viewer._wallHandleDragRaf) {
      viewer._wallHandleDragRaf = requestAnimationFrame(() => {
        viewer._wallHandleDragRaf = 0;
        viewer.setRoom(project.room);
        viewer.setWallHandleBaseline?.(_planDragBase);
        renderPlanEditor();
      });
    }
  };
  viewer.h.onWallHandleUp = () => {
    _planDragBase = null;
    viewer.setWallHandleBaseline?.(null);
    refresh();
    renderWallPropsPanel();
  };
  const prevCancel = viewer.h.onCancelPlace;
  viewer.h.onCancelPlace = () => {
    placeCtorEntry = null;
    prevCancel?.();
    viewer.setMode('select');
    if (typeof updateModeBadge === 'function') updateModeBadge();
    renderConstructionsLib();
    renderCommLib();
    try { renderUserObjectsLib(); } catch (_) {}
  };
}

const linesButton = $('#btnLinesBar');
const lineOptions = $('#lineViewOptions');
const setLineOptionsOpen = (open) => {
  lineOptions.hidden = !open;
  linesButton.setAttribute('aria-expanded', String(open));
};
linesButton.addEventListener('click', () => setLineOptionsOpen(lineOptions.hidden));
lineOptions.addEventListener('click', (e) => {
  const option = e.target.closest('button[data-line-mode]');
  if (!option) return;
  const mode = option.dataset.lineMode;
  viewer.setLineMode(mode === 'off' ? false : mode);
  linesButton.classList.toggle('active', !!viewer.lineMode);
  for (const button of lineOptions.querySelectorAll('button')) {
    const value = button.dataset.lineMode;
    if (value === 'off') button.hidden = !viewer.lineMode;
    else {
      button.classList.toggle('active', value === mode);
      button.setAttribute('aria-pressed', String(value === mode));
    }
  }
  setLineOptionsOpen(false);
  linesButton.focus();
});
document.addEventListener('click', (e) => {
  if (!lineOptions.hidden && !e.target.closest?.('.line-view-menu')) setLineOptionsOpen(false);
});
linesButton.parentElement.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || lineOptions.hidden) return;
  e.stopPropagation();
  setLineOptionsOpen(false);
  linesButton.focus();
});
document.querySelector('#btnTapeBar')?.addEventListener('click', () => {
  if (viewer.tapeMode) {
    viewer.clearTapeMeasures();
    setTapeModeUi(false);
  } else {
    setTapeModeUi(true);
  }
});
document.querySelectorAll('#viewCmdBar [data-cam]').forEach((b) => {
  b.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    const act = b.dataset.cam;
    if (act === 'zoomIn') viewer.zoomCamera?.(1 / 1.2);
    else if (act === 'zoomOut') viewer.zoomCamera?.(1.2);
    else if (act === 'reset') viewer.setView(viewer.navMode === 'orbit' ? '3d' : (viewer.navMode || '3d'));
    else if (act === 'left') viewer.panCamera?.(-1, 0);
    else if (act === 'right') viewer.panCamera?.(1, 0);
    else if (act === 'up') viewer.zoomCamera?.(1 / 1.2);
    else if (act === 'down') viewer.zoomCamera?.(1.2);
  });
});

if (document.querySelector('#btnAddFloorVert')) {
  document.querySelector('#btnAddFloorVert').onclick = () => {
    commit();
    ensureAdvancedFields(project.room);
    const selEi = viewer.roomSel?.kind === 'wall' ? viewer.roomSel.edgeIndex : null;
    if (selEi != null) {
      const ni = insertVertexOnEdge(project.room, selEi);
      viewer.setRoomSelection({ kind: 'wall', edgeIndex: ni, letter: roomWallLabel(ni) });
      log('Вершина на стене ' + roomWallLabel(selEi), 'ok');
    } else {
      const last = project.room.planFloor[project.room.planFloor.length - 1];
      const p = { id: 'v' + Date.now().toString(36), x: (last?.x || 0) + 500, z: last?.z || 0 };
      project.room.planFloor.push(p);
      project.room.planAtRef.push({ ...p, id: p.id + 'r' });
      (project.room.planCeiling ||= []).push({ ...p, id: p.id + 'c' });
      syncSimpleAABB(project.room);
    }
    refresh();
  };
}

initColumnResize();
try { renderConstructionsLib(); } catch (_) {}
try { renderCommLib(); } catch (_) {}
try { renderPlanEditor(); } catch (_) {}

$('#uoUploadBtn')?.addEventListener('click', async () => {
  try {
    await uploadUserObjects(await pickFiles('.obj,.mtl,.zip,.png,.jpg,.jpeg,.webp,.bmp'));
  } catch (err) {
    log('Загрузка объекта: ' + (err?.message || err), 'err');
  }
});
$('#uoArchToggle')?.addEventListener('click', () => {
  showArchivedUserObjects = !showArchivedUserObjects;
  renderUserObjectsLib();
});
$('#uoExportBtn')?.addEventListener('click', () => {
  const n = listUserObjects().length + archivedUserObjectsCount();
  if (!n) { log('Каталог пуст — выгружать нечего', 'warn'); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(exportUserObjectsBlob());
  a.download = `мои-объекты-${currentUser()?.login || 'guest'}-${new Date().toISOString().slice(0, 10)}.ks3dobj.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  log(`Каталог выгружен в файл: объектов ${n}`, 'ok');
});
$('#uoImportBtn')?.addEventListener('click', async () => {
  const [file] = await pickFiles('.json', false);
  if (!file) return;
  try {
    const n = await importUserObjectsFile(file);
    renderUserObjectsLib();
    refresh();
    log(`Загружено объектов из файла: ${n}`, 'ok');
  } catch (err) {
    log('Импорт каталога: ' + (err?.message || err), 'err');
  }
});

(async () => {
  if (!await gatePage({ orderEditor: !!techId })) return;
  if (techId) {
    const blank = (number) => ({ ...newProject(), name: `Заказ ${number}` });
    const replace = (scene, resetHistory = false) => {
      if (resetHistory) { undo.length = 0; redo.length = 0; }
      else commit();
      restoreSnapshot(JSON.stringify(scene));
      viewer.setView('3d');
    };
    await setupTechEditor(techId, {
      project: () => project, blank, log,
      load: (scene) => replace(scene, true),
      replace,
      newScene: (number) => { replace(blank(number)); openRoomPlan(true); },
      verifyExport: () => {
        const errors = build.issues.filter((issue) => issue.level === 'error');
        return !errors.length || confirm(`На сцене замечаний с ошибкой: ${errors.length}. Выгрузить скрипт?`);
      },
      exportScene: () => download(`${safeName()}_bazis.js`, toBazisSceneScript(project), 'text/javascript'),
      onChange: (listener) => { onTechChange = listener; },
    });
    return;
  }
  await loadSiteSettings();
  applySiteSettingsToDom(getSiteSettings());
  applySiteSettingsToProject(project);
  try {
    if ($('#samPath') && project.settings.samoletPath) $('#samPath').value = project.settings.samoletPath;
    if ($('#samUserPath') && project.settings.userCatalogPath) $('#samUserPath').value = project.settings.userCatalogPath;
    if ($('#furnPath') && project.settings.furniturePath) $('#furnPath').value = project.settings.furniturePath;
  } catch (_) {}
  purgeLegacyFragments();
  try {
    await initUserObjects(currentUser()?.login);
  } catch (err) {
    log('Мои объекты: не удалось открыть каталог — ' + (err?.message || err), 'err');
  }
  renderUserObjectsLib();
  refresh();
  viewer.setView('3d');
})();
