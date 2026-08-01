// Minimal collision world: parses a GLB's triangles (positions + indices with
// node transforms baked), buckets them into an XZ grid, and answers raycasts
// (Möller–Trumbore). Enough for FPS ground-snap + wall-slide — no physics lib.
import * as pc from 'playcanvas';

const COMP = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const NCOMP = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

export class ColliderWorld {
  constructor(cellSize = 1.25) {
    this.cell = cellSize;
    this.tris = [];        // flat: [ax,ay,az, bx,by,bz, cx,cy,cz] * n
    this.grid = new Map(); // "cx,cz" -> tri indices
    this.aabb = { min: [1e9, 1e9, 1e9], max: [-1e9, -1e9, -1e9] };
  }

  /** plain OBJ (v/f lines), with an optional world transform applied */
  static async fromObj(url, transform = null) {
    const text = await (await fetch(url)).text();
    const verts = [];
    const v = new pc.Vec3();
    const w = new ColliderWorld();
    const tri = new Float32Array(9);
    let triFill = 0;
    for (const line of text.split('\n')) {
      if (line.startsWith('v ')) {
        const [, x, y, z] = line.split(/\s+/);
        v.set(parseFloat(x), parseFloat(y), parseFloat(z));
        if (transform) transform.transformPoint(v, v);
        verts.push(v.x, v.y, v.z);
      } else if (line.startsWith('f ')) {
        const idx = line.split(/\s+/).slice(1).map((s) => parseInt(s) - 1);
        for (let i = 1; i + 1 < idx.length; i++) {          // fan for n-gons
          for (const [slot, vi] of [[0, idx[0]], [1, idx[i]], [2, idx[i + 1]]])
            for (let a = 0; a < 3; a++) tri[slot * 3 + a] = verts[vi * 3 + a];
          w.addTri(tri, 0);
        }
      }
    }
    w.buildGrid();
    return w;
  }

  static async fromGlb(url) {
    const buf = await (await fetch(url)).arrayBuffer();
    const dv = new DataView(buf);
    if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB');
    let off = 12, json = null, bin = null;
    while (off < buf.byteLength) {
      const len = dv.getUint32(off, true);
      const type = dv.getUint32(off + 4, true);
      const data = buf.slice(off + 8, off + 8 + len);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(data));
      else if (type === 0x004e4942) bin = data;
      off += 8 + len + (len % 4 ? 4 - (len % 4) : 0);
    }

    const readAccessor = (idx) => {
      const acc = json.accessors[idx];
      const bv = json.bufferViews[acc.bufferView];
      const n = NCOMP[acc.type];
      const T = COMP[acc.componentType];
      const start = (bv.byteOffset || 0) + (acc.byteOffset || 0);
      // assume tightly packed (true for typical collider exports)
      return new T(bin, start, acc.count * n);
    };

    // world transform per node (scene graph walk)
    const nodes = json.nodes || [];
    const world = new Array(nodes.length).fill(null);
    const localMat = (node) => {
      const m = new pc.Mat4();
      if (node.matrix) { m.set(node.matrix); return m; }
      const t = node.translation || [0, 0, 0];
      const r = node.rotation || [0, 0, 0, 1];
      const s = node.scale || [1, 1, 1];
      m.setTRS(new pc.Vec3(t[0], t[1], t[2]), new pc.Quat(r[0], r[1], r[2], r[3]), new pc.Vec3(s[0], s[1], s[2]));
      return m;
    };
    const walk = (idx, parent) => {
      const m = parent ? new pc.Mat4().mul2(parent, localMat(nodes[idx])) : localMat(nodes[idx]);
      world[idx] = m;
      for (const c of nodes[idx].children || []) walk(c, m);
    };
    for (const scene of json.scenes || []) for (const root of scene.nodes || []) walk(root, null);

    const w = new ColliderWorld();
    const v = new pc.Vec3();
    for (let ni = 0; ni < nodes.length; ni++) {
      const node = nodes[ni];
      if (node.mesh === undefined) continue;
      const m = world[ni] || new pc.Mat4();
      for (const prim of json.meshes[node.mesh].primitives) {
        if (prim.attributes.POSITION === undefined) continue;
        const pos = readAccessor(prim.attributes.POSITION);
        const idxArr = prim.indices !== undefined ? readAccessor(prim.indices) : null;
        const count = idxArr ? idxArr.length : pos.length / 3;
        const tmp = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
          const vi = idxArr ? idxArr[i] : i;
          v.set(pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]);
          m.transformPoint(v, v);
          tmp[i * 3] = v.x; tmp[i * 3 + 1] = v.y; tmp[i * 3 + 2] = v.z;
        }
        for (let i = 0; i + 8 < tmp.length; i += 9) w.addTri(tmp, i);
      }
    }
    w.buildGrid();
    return w;
  }

  addTri(f, o) {
    const base = this.tris.length;
    for (let i = 0; i < 9; i++) this.tris.push(f[o + i]);
    for (let i = 0; i < 9; i += 3) {
      for (let a = 0; a < 3; a++) {
        this.aabb.min[a] = Math.min(this.aabb.min[a], f[o + i + a]);
        this.aabb.max[a] = Math.max(this.aabb.max[a], f[o + i + a]);
      }
    }
  }

  buildGrid() {
    const c = this.cell;
    for (let t = 0; t < this.tris.length; t += 9) {
      const minX = Math.floor(Math.min(this.tris[t], this.tris[t + 3], this.tris[t + 6]) / c);
      const maxX = Math.floor(Math.max(this.tris[t], this.tris[t + 3], this.tris[t + 6]) / c);
      const minZ = Math.floor(Math.min(this.tris[t + 2], this.tris[t + 5], this.tris[t + 8]) / c);
      const maxZ = Math.floor(Math.max(this.tris[t + 2], this.tris[t + 5], this.tris[t + 8]) / c);
      for (let x = minX; x <= maxX; x++)
        for (let z = minZ; z <= maxZ; z++) {
          const key = x + ',' + z;
          let list = this.grid.get(key);
          if (!list) { list = []; this.grid.set(key, list); }
          list.push(t);
        }
    }
  }

  // returns { t, y?, nx, ny, nz } distance along dir, or null
  raycast(ox, oy, oz, dx, dy, dz, maxDist) {
    const c = this.cell;
    const minX = Math.floor(Math.min(ox, ox + dx * maxDist) / c) - 1;
    const maxX = Math.floor(Math.max(ox, ox + dx * maxDist) / c) + 1;
    const minZ = Math.floor(Math.min(oz, oz + dz * maxDist) / c) - 1;
    const maxZ = Math.floor(Math.max(oz, oz + dz * maxDist) / c) + 1;
    let best = null;
    const seen = new Set();
    for (let x = minX; x <= maxX; x++)
      for (let z = minZ; z <= maxZ; z++) {
        const list = this.grid.get(x + ',' + z);
        if (!list) continue;
        for (const t of list) {
          if (seen.has(t)) continue;
          seen.add(t);
          const hit = this.rayTri(ox, oy, oz, dx, dy, dz, t);
          if (hit !== null && hit.t <= maxDist && (!best || hit.t < best.t)) best = hit;
        }
      }
    return best;
  }

  rayTri(ox, oy, oz, dx, dy, dz, t) {
    const T = this.tris;
    const ax = T[t], ay = T[t + 1], az = T[t + 2];
    const e1x = T[t + 3] - ax, e1y = T[t + 4] - ay, e1z = T[t + 5] - az;
    const e2x = T[t + 6] - ax, e2y = T[t + 7] - ay, e2z = T[t + 8] - az;
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-8) return null;   // double-sided
    const inv = 1 / det;
    const tx = ox - ax, ty = oy - ay, tz = oz - az;
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) return null;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) return null;
    const dist = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (dist < 0) return null;
    // face normal (either side)
    let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const nl = Math.hypot(nx, ny, nz) || 1;
    nx /= nl; ny /= nl; nz /= nl;
    if (nx * dx + ny * dy + nz * dz > 0) { nx = -nx; ny = -ny; nz = -nz; }
    return { t: dist, nx, ny, nz };
  }
}
