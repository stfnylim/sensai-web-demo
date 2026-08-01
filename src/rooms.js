// Room registry — mirrors the VR game's three worlds (names must match the
// Unity RoomSelectMenu labels). rotation/scale/spawnPoint are lifted from the
// Hub.unity scene so the web spawn is the SAME spot as the headset spawn.
// spawnPoint is in splat-LOCAL space; extra spawns auto-generate from the collider.
export const ROOMS = [
  {
    id: 'room1',
    name: 'Kowloon HK - 2024',
    thumb: 'thumbs/room1.png',
    splat: 'splats/room1.compressed.ply',
    collider: 'colliders/room1.glb',
    rotation: [0, 0, 0],
    scale: 1,
    spawnPoint: [0, 0.05, 0],
    spawnYaw: null,   // set from an in-app P capture to match the thumbnail view
  },
  {
    id: 'room2',
    name: 'Room Tour - PortalCam',
    thumb: 'thumbs/room2.png',
    splat: 'splats/room2.compressed.ply',
    collider: 'colliders/room2.obj',   // exported from the Unity LCC collider mesh
    rotation: [180, 0, 0],        // Unity's PLY-route flip, from the scene file
    scale: 1.2,
    spawnPoint: [0, -0.042, 0],
    spawnYaw: null,
  },
  {
    id: 'room3',
    name: 'Concept Art - Seoul',
    thumb: 'thumbs/room3.png',
    splat: 'splats/room3.compressed.ply',
    collider: 'colliders/room3.glb',
    rotation: [0, 0, 0],
    scale: 1,
    spawnPoint: [0, 0.05, 0],
    spawnYaw: null,
  },
];
