// FPS controls with collider-aware walking:
//   - drag-look by default (L toggles pointer lock — remote sessions hate it)
//   - WASD walks; the rig snaps to the collider ground and slides along walls
//   - Space/C fly (no-clip while held) — also the fallback when no collider
//   - P logs the pose for spawn tuning
import * as pc from 'playcanvas';

export function createFpsController(app, rig, camera, canvas) {
  let pitch = 0;
  let yaw = 0;
  const SENS = 0.08;
  const EYE = 1.55;      // camera local height on the rig (rig sits at foot level)
  const RADIUS = 0.35;   // wall-collision radius
  let world = null;      // ColliderWorld, set via controller.setWorld
  let flyTimer = 0;
  let moveEnabled = true;   // viewpoint-hop mode disables free WASD movement

  canvas.addEventListener('click', () => {
    if (useLock && !pc.Mouse.isPointerLocked()) app.mouse.enablePointerLock();
  });
  let useLock = false;
  let dragging = false;
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyL') {
      useLock = !useLock;
      if (!useLock && pc.Mouse.isPointerLocked()) app.mouse.disablePointerLock();
      console.log(`[look] pointer-lock mode: ${useLock ? 'ON (click canvas)' : 'OFF (drag to look)'}`);
    }
    if (e.code === 'KeyP') {
      const p = rig.getLocalPosition();
      console.log(`[pose] spawn: (${p.x.toFixed(2)}, ${p.y.toFixed(2)}, ${p.z.toFixed(2)}) yaw: ${yaw.toFixed(1)}`);
    }
  });

  // only drags that START on the canvas may turn the camera — otherwise slider
  // drags in the sidebar leak into camera look
  app.mouse.on(pc.EVENT_MOUSEDOWN, (e) => {
    if (e.button === pc.MOUSEBUTTON_LEFT && e.event?.target === canvas) dragging = true;
  });
  app.mouse.on(pc.EVENT_MOUSEUP, (e) => { if (e.button === pc.MOUSEBUTTON_LEFT) dragging = false; });

  app.mouse.on(pc.EVENT_MOUSEMOVE, (e) => {
    if (!pc.Mouse.isPointerLocked() && !dragging) return;
    const dx = Math.abs(e.dx) > 200 ? 0 : e.dx;
    const dy = Math.abs(e.dy) > 200 ? 0 : e.dy;
    yaw -= dx * SENS;
    pitch = pc.math.clamp(pitch - dy * SENS, -85, 85);
    rig.setLocalEulerAngles(0, yaw, 0);
    camera.setLocalEulerAngles(pitch, 0, 0);
  });

  const fwd = new pc.Vec3();
  const right = new pc.Vec3();
  const dir = new pc.Vec3();

  app.on('update', (dt) => {
    if (!moveEnabled) return;
    const kb = app.keyboard;
    let x = 0, z = 0, y = 0;
    if (kb.isPressed(pc.KEY_W)) z += 1;
    if (kb.isPressed(pc.KEY_S)) z -= 1;
    if (kb.isPressed(pc.KEY_D)) x += 1;
    if (kb.isPressed(pc.KEY_A)) x -= 1;
    if (kb.isPressed(pc.KEY_SPACE)) y += 1;
    if (kb.isPressed(pc.KEY_C)) y -= 1;

    if (y !== 0) flyTimer = 0.5;           // flying suspends ground-snap briefly
    else flyTimer = Math.max(0, flyTimer - dt);

    const p = rig.getLocalPosition();
    let nx = p.x, ny = p.y, nz = p.z;

    if (x || z) {
      fwd.copy(rig.forward); fwd.y = 0; fwd.normalize().mulScalar(z);
      right.copy(rig.right); right.y = 0; right.normalize().mulScalar(x);
      dir.copy(fwd).add(right);
      if (dir.lengthSq() > 1) dir.normalize();
      const speed = kb.isPressed(pc.KEY_SHIFT) ? 3.8 : 1.9;
      let mx = dir.x * speed * dt;
      let mz = dir.z * speed * dt;

      // wall slide: chest-height ray along the move; project movement off the wall
      if (world) {
        const chest = ny + EYE * 0.75;
        for (let pass = 0; pass < 2; pass++) {
          const len = Math.hypot(mx, mz);
          if (len < 1e-6) break;
          const hit = world.raycast(nx, chest, nz, mx / len, 0, mz / len, len + RADIUS);
          if (!hit) break;
          const wn = Math.hypot(hit.nx, hit.nz) || 1;   // horizontalized normal
          const hx = hit.nx / wn, hz = hit.nz / wn;
          const dot = mx * hx + mz * hz;
          mx -= hx * dot; mz -= hz * dot;               // slide along the wall
        }
      }
      nx += mx; nz += mz;
    }

    if (y !== 0) ny += y * 2.2 * dt;

    // ground snap: ray down from head height at the new spot
    if (world && flyTimer <= 0) {
      const hit = world.raycast(nx, ny + EYE, nz, 0, -1, 0, EYE + 2.5);
      if (hit) {
        const groundY = ny + EYE - hit.t;
        ny = ny + (groundY - ny) * Math.min(1, dt * 12);   // smooth step-up/down
      }
    }

    if (nx !== p.x || ny !== p.y || nz !== p.z) rig.setLocalPosition(nx, ny, nz);
  });

  return {
    setWorld(w) { world = w; },
    setYaw(v) { yaw = v; rig.setLocalEulerAngles(0, yaw, 0); },
    // authoritative yaw — reading rig Euler angles back flips past ±90°
    getYaw() { return ((yaw % 360) + 360) % 360; },
    setMoveEnabled(v) { moveEnabled = v; },
    toggleLock() {
      useLock = !useLock;
      if (!useLock && pc.Mouse.isPointerLocked()) app.mouse.disablePointerLock();
      return useLock;
    },
  };
}
