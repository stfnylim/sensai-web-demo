// ReVision web demo — parallel of the VR experience, made web-native:
//   sidebar menu (Worlds / Customization / Settings) ↔ the VR spatial panels
//   viewpoint markers in the splat ↔ walking/teleporting through the room
//   stylizer presets ↔ the style keys / customization panel
import * as pc from 'playcanvas';
import { ROOMS } from './rooms.js';
import { createFpsController } from './fps.js';
import { Stylizer } from './stylizer.js';
import { ColliderWorld } from './collide.js';
import { Viewpoints } from './viewpoints.js';
import { Paint } from './paint.js';

if (window.__revisionBooted) throw new Error('ReVision already booted');
window.__revisionBooted = true;

const canvas = document.getElementById('app');
const fadeEl = document.getElementById('fade');
const loadingEl = document.getElementById('loading');
const loadLabel = document.getElementById('loadLabel');
const fillEl = document.getElementById('fill');

const app = new pc.Application(canvas, {
  mouse: new pc.Mouse(canvas),
  keyboard: new pc.Keyboard(window),
  graphicsDeviceOptions: { antialias: false, alpha: false },
});
app.setCanvasFillMode(pc.FILLMODE_FILL_WINDOW);
app.setCanvasResolution(pc.RESOLUTION_AUTO);
window.addEventListener('resize', () => app.resizeCanvas());
app.start();

const camera = new pc.Entity('camera');
camera.addComponent('camera', {
  clearColor: new pc.Color(0.01, 0.008, 0.006),
  nearClip: 0.05, farClip: 120, fov: 65,
});
const rig = new pc.Entity('rig');
rig.addChild(camera);
camera.setLocalPosition(0, 1.55, 0);
app.root.addChild(rig);

const controller = createFpsController(app, rig, camera, canvas);
// both navigation styles coexist: viewpoint hops for quick jumps, WASD/fly to roam
const stylizer = new Stylizer(app, camera);
const viewpoints = new Viewpoints(app, rig, camera);
const paint = new Paint();

// ── room manager ──
const cache = new Map();   // roomId -> { asset, world }
let currentEntity = null;
let currentRoom = -1;
let currentPalette = null;

// baked spawns (written by the O key via the dev server; ships with the build)
let bakedSpawns = {};
fetch('spawns.json').then((r) => (r.ok ? r.json() : {})).then((d) => { bakedSpawns = d; }).catch(() => {});

async function ensureRoom(room) {
  if (cache.has(room.id)) return cache.get(room.id);
  const asset = new pc.Asset(room.id, 'gsplat', { url: room.splat });
  const loaded = new Promise((res, rej) => {
    asset.on('progress', (r, l) => { if (l > 0) fillEl.style.width = `${Math.round((r / l) * 100)}%`; });
    asset.on('load', res);
    asset.on('error', rej);
  });
  app.assets.add(asset);
  app.assets.load(asset);
  await loaded;
  let world = null;
  if (room.collider) {
    try {
      if (room.collider.endsWith('.obj')) {
        // OBJ colliders are splat-local — bake the room's flip/scale in
        const m = new pc.Mat4().setTRS(
          pc.Vec3.ZERO,
          new pc.Quat().setFromEulerAngles(room.rotation[0], room.rotation[1], room.rotation[2]),
          new pc.Vec3(room.scale, room.scale, room.scale));
        world = await ColliderWorld.fromObj(room.collider, m);
      } else {
        world = await ColliderWorld.fromGlb(room.collider);
      }
    } catch (e) { console.warn(`[${room.id}] collider failed:`, e); }
  }
  const entry = { asset, world };
  cache.set(room.id, entry);
  return entry;
}

async function travelTo(index) {
  if (index === currentRoom) { closeSidebar(); return; }
  const room = ROOMS[index];
  fadeEl.style.opacity = 1;
  loadingEl.style.display = 'flex';
  loadLabel.textContent = `Loading ${room.name}…`;
  fillEl.style.width = '0%';

  const { asset, world } = await ensureRoom(room);

  if (currentEntity) { currentEntity.destroy(); currentEntity = null; }
  viewpoints.clear();

  currentEntity = new pc.Entity(room.id);
  // unified mode ignores per-material shader chunk overrides — the paint pass
  // needs the legacy per-instance pipeline where gsplatModifyVS/PS are honored
  currentEntity.addComponent('gsplat', { asset, unified: false });
  currentEntity.setLocalEulerAngles(room.rotation[0], room.rotation[1], room.rotation[2]);
  currentEntity.setLocalScale(room.scale, room.scale, room.scale);
  app.root.addChild(currentEntity);
  paint.attach(currentEntity);   // per-splat paint strokes + comic dots (VR parity)

  // baked color-group palettes (k-means, 18 + 12 like the VR Neon/Noir groups)
  fetch(`groups/${room.id}.json`).then((r) => r.json()).then((pal) => {
    paint.setPalette(pal);
    stylizer.setPalette(paint.groupCount >= 15 ? pal.p18 : pal.p12);
    currentPalette = pal;
  }).catch(() => console.warn(`[groups] no palette for ${room.id}`));

  // viewpoint 0 = the VR game's SpawnPoint (splat-local → world),
  // then extra points sampled from the collider floor
  const points = [];
  if (room.spawnPoint) {
    const w = new pc.Vec3();
    currentEntity.getWorldTransform().transformPoint(
      new pc.Vec3(room.spawnPoint[0], room.spawnPoint[1], room.spawnPoint[2]), w);
    points.push({ pos: [w.x, w.y, w.z], yaw: null });
  }
  if (world) points.push(...Viewpoints.autoPoints(world));
  if (points.length === 0) {
    const local = new pc.BoundingBox();
    const res = asset.resource;
    if (res?.aabb) local.copy(res.aabb);
    const bb = new pc.BoundingBox();
    bb.setFromTransformedAabb(local, currentEntity.getWorldTransform());
    points.push({ pos: [bb.center.x, bb.center.y - 1.0, bb.center.z], yaw: null });
  }
  // a saved spawn (press O in-room) overrides the default VR spawn point;
  // priority: baked spawns.json > this browser's localStorage > rooms.js
  // (baked first — otherwise a stale local save shadows later baked fixes)
  let savedYaw = null;
  try {
    const saved = bakedSpawns[room.id]
      ?? JSON.parse(localStorage.getItem(`rev_spawn_${room.id}`) ?? 'null');
    if (saved) {
      const w = new pc.Vec3();
      currentEntity.getWorldTransform().transformPoint(
        new pc.Vec3(saved.pos[0], saved.pos[1], saved.pos[2]), w);
      points.unshift({ pos: [w.x, w.y, w.z], yaw: saved.yaw });
      savedYaw = saved.yaw;
    }
  } catch { /* corrupt entry — ignore */ }

  viewpoints.build(points);
  viewpoints.goto(0, true);   // start exactly where the headset build starts
  if (savedYaw != null) controller.setYaw(savedYaw);
  else if (room.spawnYaw != null) controller.setYaw(room.spawnYaw);
  controller.setWorld(world);

  currentRoom = index;
  updateWorldCards();
  loadingEl.style.display = 'none';
  fadeEl.style.opacity = 0;
  closeSidebar();
  console.log(`[travel] ${room.name} — ${points.length} viewpoint(s)`);
}

// ── marker interaction: hover halo + click-to-glide (click = short drag) ──
let downAt = null;
canvas.addEventListener('mousedown', (e) => { downAt = [e.clientX, e.clientY]; });
canvas.addEventListener('mouseup', (e) => {
  if (!downAt) return;
  const moved = Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]);
  downAt = null;
  if (moved < 6) {
    const idx = viewpoints.pick(e.clientX, e.clientY);
    if (idx >= 0) viewpoints.goto(idx);
  }
});
canvas.addEventListener('mousemove', (e) => viewpoints.hover(e.clientX, e.clientY));

// ── sidebar ──
const sidebar = document.getElementById('sidebar');
const menuBtn = document.getElementById('menuBtn');
const worldList = document.getElementById('worldList');

function closeSidebar() { sidebar.classList.remove('open'); }
menuBtn.addEventListener('click', () => sidebar.classList.toggle('open'));
window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape') sidebar.classList.toggle('open');
});

for (const [tabBtn] of []) { /* placeholder */ }
document.querySelectorAll('#tabs button').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.panel').forEach((p) =>
      p.classList.toggle('active', p.dataset.panel === b.dataset.tab));
  });
});

ROOMS.forEach((room, i) => {
  const card = document.createElement('button');
  card.className = 'card';
  card.innerHTML = `<img src="${room.thumb}" alt=""><div class="label">${room.name}</div>`;
  card.addEventListener('click', () => travelTo(i));
  worldList.appendChild(card);
});
function updateWorldCards() {
  [...worldList.children].forEach((c, i) => c.classList.toggle('selected', i === currentRoom));
}

// full preset parity with SplatStyleApplier.ApplyPreset: grading (composite) +
// per-splat dots + colour-group count
function applyGamePreset(p) {
  if (p === 'off') {
    stylizer.off();
    paint.set('uSplatMode', 0);
    return;
  }
  stylizer.applyPreset(p);
  const setGroups = (n) => {
    paint.setGroupCount(n);
    if (currentPalette) stylizer.setPalette(n >= 15 ? currentPalette.p18 : currentPalette.p12);
  };
  if (p === 'neon') {
    setGroups(18);
    Object.assign(paint.params, { uSplatMode: 2, uDotMinSize: 0.15, uDotMaxSize: 0.5, uDotBlend: 1.0, uDotOpacity: 1 });
  } else if (p === 'noir') {
    setGroups(12);
    Object.assign(paint.params, { uSplatMode: 2, uDotMinSize: 0.2, uDotMaxSize: 0.7, uDotBlend: 0.3, uDotOpacity: 1 });
  }
  paint.push();
}

document.querySelectorAll('[data-preset]').forEach((b) => {
  b.addEventListener('click', () => {
    applyGamePreset(b.dataset.preset);
    document.querySelectorAll('[data-preset]').forEach((x) => x.classList.toggle('selected', x === b));
    syncControls();
  });
});

// ── customization controls (mirrors the VR panel's Grading/Ghosting/Halftone tabs) ──
const CONTROLS = [
  { section: 'Watercolor', target: 'paint',
    visibleWhen: () => paint.params.uSplatMode === 1,
    items: [
    { key: 'uBrushSize', label: 'Brush Size', min: 0.5, max: 3, step: 0.05 },
    { key: 'uStrokeElongate', label: 'Elongate', min: 1, max: 4, step: 0.1 },
    { key: 'uBristleStrength', label: 'Bristles', min: 0, max: 1, step: 0.05 },
    { key: 'uBristleFreq', label: 'Bristle Freq', min: 1, max: 24, step: 1 },
    { key: 'uPaintSat', label: 'Paint Sat', min: 0, max: 2, step: 0.05 },
    { key: 'uPaintLevels', label: 'Paint Levels', min: 1, max: 12, step: 1 },
    { key: 'uColorVariation', label: 'Color Vary', min: 0, max: 1, step: 0.05 },
  ]},
  { section: 'Acrylic', target: 'paint',
    visibleWhen: () => paint.params.uSplatMode === 2,
    items: [
    { key: 'uDotMinSize', label: 'Dot Min', min: 0.05, max: 1, step: 0.05 },
    { key: 'uDotMaxSize', label: 'Dot Max', min: 0.2, max: 2, step: 0.05 },
    { key: 'uDotBlend', label: 'Flatten', min: 0, max: 1, step: 0.05 },
    { key: 'uDotSoftness', label: 'Edge Soft', min: 0, max: 1, step: 0.05 },
    { key: 'uDotOpacity', label: 'Opacity', min: 0, max: 1, step: 0.05 },
    { key: 'uDotShape', label: 'Shape', min: 0, max: 3, step: 1 },
  ]},
  { section: 'Color Groups', target: 'paint', items: [
    { key: 'groupCount', label: 'Groups', min: 12, max: 18, step: 6,
      setter: (v) => { paint.setGroupCount(v); if (currentPalette) stylizer.setPalette(v >= 15 ? currentPalette.p18 : currentPalette.p12); },
      getter: () => paint.groupCount },
  ]},
  { section: 'Grading', items: [
    { key: 'uExposure', label: 'Exposure', min: -3, max: 3, step: 0.05 },
    { key: 'uContrast', label: 'Contrast', min: 0.5, max: 2, step: 0.05 },
    { key: 'uSaturation', label: 'Saturation', min: 0, max: 2, step: 0.05 },
    { key: 'uVibrance', label: 'Vibrance', min: 0, max: 1, step: 0.05 },
    { key: 'uHue', label: 'Hue Shift', min: -180, max: 180, step: 5 },
    { key: 'uTemp', label: 'Warmth', min: -1, max: 1, step: 0.05 },
  ]},
  { section: 'Ghosting', toggle: 'uRgbOn', items: [
    { key: 'uRgbStr', label: 'Strength', min: 0, max: 1, step: 0.05 },
    { key: 'rgbDistance', label: 'Distance', min: 0, max: 40, step: 1 },
    { key: 'rgbHue', label: 'Ghost Hue', min: 0, max: 360, step: 10 },
    { key: 'rgbAngle', label: 'Angle', min: 0, max: 360, step: 10 },
  ]},
  { section: 'Halftone', toggle: 'uHtOn', items: [
    { key: 'uHtScale', label: 'Print Cell', min: 3, max: 40, step: 1 },
    { key: 'htAngle', label: 'Angle', min: 0, max: 90, step: 5 },
    { key: 'uHtSnap', label: 'Ink Snap', min: 0, max: 1, step: 0.05 },
  ]},
];

const ctlRoot = document.getElementById('customControls');
const sliderEls = new Map();
const toggleEls = new Map();
// paint-mode segmented switch: Off / Watercolor / Acrylic (options load per mode)
const segBtns = [];
{
  const seg = document.createElement('div');
  seg.className = 'seg';
  for (const [label, mode] of [['Off', 0], ['Watercolor', 1], ['Acrylic', 2]]) {
    const b = document.createElement('button');
    b.textContent = label;
    b.addEventListener('click', () => { paint.set('uSplatMode', mode); syncControls(); });
    seg.appendChild(b);
    segBtns.push({ b, mode });
  }
  ctlRoot.appendChild(seg);
}

const sectionEls = [];
const targetOf = (sec) => (sec.target === 'paint' ? paint : stylizer);
for (const sec of CONTROLS) {
  const tgt = targetOf(sec);
  const wrap = document.createElement('div');
  wrap.className = 'ctl-section';
  wrap.innerHTML = `<h4>${sec.section}</h4>`;
  const tGet = sec.toggleGet ?? (sec.toggle ? () => tgt.params[sec.toggle] > 0.5 : null);
  const tSet = sec.toggleSet ?? (sec.toggle ? (on) => tgt.set(sec.toggle, on ? 1 : 0) : null);
  if (tGet) {
    const t = document.createElement('button');
    t.className = 'row-btn';
    t.textContent = `${sec.section}: Off`;
    t.addEventListener('click', () => { tSet(!tGet()); syncControls(); });
    wrap.appendChild(t);
    toggleEls.set(sec.section, { el: t, name: sec.section, get: tGet });
  }
  for (const item of sec.items) {
    const row = document.createElement('div');
    row.className = 'ctl-row';
    row.innerHTML = `<span>${item.label}</span>
      <input type="range" min="${item.min}" max="${item.max}" step="${item.step}">
      <output></output>`;
    const input = row.querySelector('input');
    const out = row.querySelector('output');
    const setV = item.setter ?? ((v) => tgt.set(item.key, v));
    const getV = item.getter ?? (() => tgt.params[item.key]);
    input.addEventListener('input', () => {
      setV(parseFloat(input.value));
      out.textContent = (+input.value).toFixed(2).replace(/\.00$/, '');
    });
    wrap.appendChild(row);
    sliderEls.set(item.key, { input, out, get: getV });
  }
  ctlRoot.appendChild(wrap);
  sectionEls.push({ wrap, visibleWhen: sec.visibleWhen });
}

function syncControls() {
  for (const [, { input, out, get }] of sliderEls) {
    input.value = get();
    out.textContent = (+get()).toFixed(2).replace(/\.00$/, '');
  }
  for (const [, { el, name, get }] of toggleEls) {
    const on = get();
    el.textContent = `${name}: ${on ? 'On' : 'Off'}`;
    el.classList.toggle('selected', on);
  }
  const mode = paint.params.uSplatMode;
  for (const { b, mode: m } of segBtns) b.classList.toggle('active', m === mode);
  for (const { wrap, visibleWhen } of sectionEls)
    wrap.style.display = !visibleWhen || visibleWhen() ? '' : 'none';
}
stylizer.onChange = syncControls;
syncControls();

document.getElementById('btnRespawn').addEventListener('click', () => {
  if (viewpoints.markers.length) viewpoints.goto(0, true);
  closeSidebar();
});
const hud = document.getElementById('hud');
document.getElementById('btnHints').addEventListener('click', (e) => {
  const on = hud.style.display !== 'none';
  hud.style.display = on ? 'none' : '';
  e.target.textContent = `Hints: ${on ? 'Off' : 'On'}`;
});
document.getElementById('btnLock').addEventListener('click', (e) => {
  const lock = controller.toggleLock();
  e.target.textContent = lock ? 'Look: Pointer lock (click canvas)' : 'Look: Drag (click for pointer lock)';
});
let freeMove = true;
document.getElementById('btnMove').addEventListener('click', (e) => {
  freeMove = !freeMove;
  controller.setMoveEnabled(freeMove);
  e.target.textContent = `Free movement: ${freeMove ? 'On' : 'Off'}`;
});

// keyboard preset parity with the old build
window.addEventListener('keydown', (e) => {
  if (e.code === 'Digit1') { applyGamePreset('neon'); syncControls(); }
  if (e.code === 'Digit2') { applyGamePreset('noir'); syncControls(); }
  if (e.code === 'Digit0') { applyGamePreset('off'); syncControls(); }
  if (e.code === 'KeyO' && currentRoom >= 0 && currentEntity) {
    // save the current view as this room's spawn (position + facing)
    const world = rig.getLocalPosition();
    const local = currentEntity.getWorldTransform().clone().invert()
      .transformPoint(world, new pc.Vec3());
    const yaw = controller.getYaw();   // NOT rig euler — that flips past ±90°
    const payload = { id: ROOMS[currentRoom].id,
      pos: [+local.x.toFixed(3), +local.y.toFixed(3), +local.z.toFixed(3)], yaw: +yaw.toFixed(1) };
    localStorage.setItem(`rev_spawn_${payload.id}`, JSON.stringify({ pos: payload.pos, yaw: payload.yaw }));
    // bake for everyone via the dev server (no-op in production builds)
    fetch('/__save-spawn', { method: 'POST', body: JSON.stringify(payload) })
      .then((r) => flashHud(r.ok ? `✓ Spawn BAKED for ${ROOMS[currentRoom].name}` : `✓ Spawn saved (this browser)`))
      .catch(() => flashHud(`✓ Spawn saved (this browser)`));
    console.log(`[spawn] ${ROOMS[currentRoom].id}: pos [${local.x.toFixed(2)}, ${local.y.toFixed(2)}, ${local.z.toFixed(2)}] yaw ${yaw.toFixed(1)}`);
  }
});

let hudTimer = null;
function flashHud(msg) {
  const prev = 'Drag to look · WASD move · Shift run · Esc menu';
  hud.textContent = msg;
  clearTimeout(hudTimer);
  hudTimer = setTimeout(() => { hud.textContent = prev; }, 2200);
}

// ── debug stats (Settings toggle): fps / splats / room / resolution ──
const statsEl = document.getElementById('stats');
let statsOn = false;
let frames = 0;
app.on('update', () => { frames++; });
document.getElementById('btnStats').addEventListener('click', (e) => {
  statsOn = !statsOn;
  statsEl.style.display = statsOn ? 'block' : 'none';
  e.target.textContent = `Debug stats: ${statsOn ? 'On' : 'Off'}`;
});
setInterval(() => {
  if (!statsOn) return;
  const fps = frames * 2;
  frames = 0;
  const room = currentRoom >= 0 ? ROOMS[currentRoom] : null;
  const entry = room ? cache.get(room.id) : null;
  const splats = entry?.asset?.resource?.gsplatData?.numSplats
    ?? entry?.asset?.resource?.numSplats ?? '—';
  const gd = app.graphicsDevice;
  const p = rig.getLocalPosition();
  statsEl.textContent =
    `fps      ${fps}\n` +
    `splats   ${typeof splats === 'number' ? splats.toLocaleString() : splats}\n` +
    `room     ${room ? room.name : '(none)'}\n` +
    `res      ${gd.width}×${gd.height}\n` +
    `pos      ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}\n` +
    `points   ${viewpoints.markers.length}`;
}, 500);

// boot: menu open over black, like the VR game's start-in-menu lobby
fadeEl.style.opacity = 1;

// dev handle: walk to a view you like, then __rev.pose() in the console prints
// the spawnPoint/spawnYaw pair ready to paste into rooms.js
window.__rev = {
  rig, camera, controller, viewpoints,
  pose() {
    const world = rig.getLocalPosition();
    // rooms.js stores spawnPoint in splat-LOCAL space (matters for room2's flip/scale)
    const local = currentEntity
      ? currentEntity.getWorldTransform().clone().invert().transformPoint(world, new pc.Vec3())
      : world;
    const yaw = controller.getYaw();
    const room = currentRoom >= 0 ? ROOMS[currentRoom] : null;
    const s = `${room?.id ?? '?'}: spawnPoint: [${local.x.toFixed(2)}, ${local.y.toFixed(2)}, ${local.z.toFixed(2)}], spawnYaw: ${yaw.toFixed(1)}`;
    console.log(s);
    return s;
  },
};
