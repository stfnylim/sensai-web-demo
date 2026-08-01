// Viewpoint system: preset spawn points shown as glowing markers inside the
// splat. Click one to glide there (Matterport-style hops). Points come from a
// hand-tuned list, or are auto-sampled from the collider floor on a grid.
import * as pc from 'playcanvas';

const MARKER_COLOR = new pc.Color(1, 1, 0.07);
const EYE = 1.55;

export class Viewpoints {
  constructor(app, rig, camera) {
    this.app = app;
    this.rig = rig;
    this.camera = camera;
    this.markers = [];        // { entity, pos: Vec3, yaw }
    this.tween = null;
    this.markerMat = new pc.StandardMaterial();
    this.markerMat.emissive = MARKER_COLOR;
    this.markerMat.diffuse = new pc.Color(0, 0, 0);
    this.markerMat.update();

    app.on('update', (dt) => this.update(dt));
  }

  clear() {
    for (const m of this.markers) m.entity.destroy();
    this.markers = [];
    this.tween = null;
  }

  /** points: [{ pos:[x,y,z] (floor), yaw }] */
  build(points) {
    this.clear();
    for (const p of points) {
      const e = new pc.Entity('viewpoint');
      e.addComponent('render', { type: 'sphere', material: this.markerMat });
      e.setLocalScale(0.16, 0.05, 0.16);                 // flat glowing disc
      e.setLocalPosition(p.pos[0], p.pos[1] + 0.06, p.pos[2]);
      this.app.root.addChild(e);

      const ring = new pc.Entity('ring');                // hover halo
      ring.addComponent('render', { type: 'sphere', material: this.markerMat });
      ring.setLocalScale(1.9, 0.35, 1.9);
      ring.enabled = false;
      e.addChild(ring);

      this.markers.push({ entity: e, ring, pos: new pc.Vec3(p.pos[0], p.pos[1], p.pos[2]), yaw: p.yaw ?? null });
    }
  }

  /** auto-generate floor points from a ColliderWorld: grid sample + down-ray */
  static autoPoints(world, spacing = 2.6) {
    const pts = [];
    const [minX, , minZ] = world.aabb.min;
    const [maxX, maxY, maxZ] = world.aabb.max;
    for (let x = minX + spacing * 0.7; x < maxX; x += spacing) {
      for (let z = minZ + spacing * 0.7; z < maxZ; z += spacing) {
        const hit = world.raycast(x, maxY + 0.5, z, 0, -1, 0, maxY - world.aabb.min[1] + 1);
        if (!hit) continue;
        const y = maxY + 0.5 - hit.t;
        // need headroom: nothing within 1.8m above the floor point
        const up = world.raycast(x, y + 0.2, z, 0, 1, 0, 1.8);
        if (up) continue;
        pts.push({ pos: [x, y, z], yaw: null });
      }
    }
    return pts;
  }

  /** screen-space pick: returns marker index near the click, or -1 */
  pick(sx, sy) {
    const cam = this.camera.camera;
    const out = new pc.Vec3();
    let best = -1, bestD = 40;   // px radius
    for (let i = 0; i < this.markers.length; i++) {
      cam.worldToScreen(this.markers[i].entity.getPosition(), out);
      if (out.z < 0) continue;   // behind camera
      const d = Math.hypot(out.x - sx, out.y - sy);
      // generous radius for far markers, tighter when close
      const r = Math.max(18, 900 / Math.max(1, out.z * 8));
      if (d < Math.min(bestD, r)) { best = i; bestD = d; }
    }
    return best;
  }

  hover(sx, sy) {
    const idx = this.pick(sx, sy);
    for (let i = 0; i < this.markers.length; i++) this.markers[i].ring.enabled = i === idx;
    return idx;
  }

  goto(idx, instant = false) {
    const m = this.markers[idx];
    if (!m) return;
    const target = new pc.Vec3(m.pos.x, m.pos.y, m.pos.z);
    if (instant) {
      this.rig.setLocalPosition(target);
      this.tween = null;
      return;
    }
    this.tween = { from: this.rig.getLocalPosition().clone(), to: target, t: 0 };
  }

  update(dt) {
    // gentle idle pulse so the markers read as interactive
    const s = 1 + 0.15 * Math.sin(this.app.frame * 0 + performance.now() * 0.004);
    for (const m of this.markers) m.entity.setLocalScale(0.16 * s, 0.05, 0.16 * s);

    if (this.tween) {
      this.tween.t = Math.min(1, this.tween.t + dt / 0.7);
      const k = this.tween.t;
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;   // easeInOut
      const p = new pc.Vec3().lerp(this.tween.from, this.tween.to, e);
      this.rig.setLocalPosition(p);
      if (this.tween.t >= 1) this.tween = null;
    }
  }
}
