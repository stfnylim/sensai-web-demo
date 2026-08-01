// Bakes per-room color-group palettes (k-means over splat colors, k=18 and 12
// to mirror the VR Neon/Noir group counts). Parses the decimated plain PLYs and
// writes public/groups/roomN.json. Deterministic seed like Unity's SplatAnalysis.
import { readFileSync, writeFileSync, mkdirSync } from 'fs';

const SH_C0 = 0.28209479177387814;

function parsePlyColors(path) {
  const buf = readFileSync(path);
  const headerEnd = buf.indexOf('end_header\n') + 'end_header\n'.length;
  const header = buf.toString('ascii', 0, headerEnd);
  const count = parseInt(header.match(/element vertex (\d+)/)[1]);
  const props = [...header.matchAll(/property (\w+) (\w+)/g)].map((m) => m[2]);
  const stride = props.length * 4;   // splat plys are all float32
  const iR = props.indexOf('f_dc_0'), iG = props.indexOf('f_dc_1'), iB = props.indexOf('f_dc_2');
  if (iR < 0) throw new Error('no f_dc_0 in ' + path);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = headerEnd + i * stride;
    colors[i * 3] = clamp01(0.5 + SH_C0 * buf.readFloatLE(o + iR * 4));
    colors[i * 3 + 1] = clamp01(0.5 + SH_C0 * buf.readFloatLE(o + iG * 4));
    colors[i * 3 + 2] = clamp01(0.5 + SH_C0 * buf.readFloatLE(o + iB * 4));
  }
  return colors;
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

// deterministic LCG, seed 12345 like the Unity analysis
function lcg(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function kmeans(colors, k, iters = 14, sampleCap = 250000) {
  const n = colors.length / 3;
  const rand = lcg(12345);
  const step = Math.max(1, Math.floor(n / sampleCap));
  const idx = [];
  for (let i = 0; i < n; i += step) idx.push(i);

  // k-means++ style init off the deterministic rng
  const centers = new Float64Array(k * 3);
  for (let c = 0; c < k; c++) {
    const i = idx[Math.floor(rand() * idx.length)];
    centers[c * 3] = colors[i * 3]; centers[c * 3 + 1] = colors[i * 3 + 1]; centers[c * 3 + 2] = colors[i * 3 + 2];
  }

  const sums = new Float64Array(k * 3);
  const counts = new Uint32Array(k);
  for (let it = 0; it < iters; it++) {
    sums.fill(0); counts.fill(0);
    for (const i of idx) {
      const r = colors[i * 3], g = colors[i * 3 + 1], b = colors[i * 3 + 2];
      let best = 0, bd = 1e9;
      for (let c = 0; c < k; c++) {
        // same channel weighting as the Unity shader's NearestGroupId
        const dr = r - centers[c * 3], dg = g - centers[c * 3 + 1], db = b - centers[c * 3 + 2];
        const d = 0.6 * dr * dr + 1.0 * dg * dg + 0.8 * db * db;
        if (d < bd) { bd = d; best = c; }
      }
      sums[best * 3] += r; sums[best * 3 + 1] += g; sums[best * 3 + 2] += b;
      counts[best]++;
    }
    for (let c = 0; c < k; c++) {
      if (counts[c] === 0) {   // dead cluster: reseed deterministically
        const i = idx[Math.floor(rand() * idx.length)];
        centers[c * 3] = colors[i * 3]; centers[c * 3 + 1] = colors[i * 3 + 1]; centers[c * 3 + 2] = colors[i * 3 + 2];
        continue;
      }
      centers[c * 3] = sums[c * 3] / counts[c];
      centers[c * 3 + 1] = sums[c * 3 + 1] / counts[c];
      centers[c * 3 + 2] = sums[c * 3 + 2] / counts[c];
    }
  }
  const out = [];
  for (let c = 0; c < k; c++)
    out.push([+centers[c * 3].toFixed(4), +centers[c * 3 + 1].toFixed(4), +centers[c * 3 + 2].toFixed(4)]);
  return out;
}

mkdirSync('public/groups', { recursive: true });
for (const room of process.argv.slice(2)) {
  const [id, ply] = room.split('=');
  console.log(`${id}: parsing ${ply}`);
  const colors = parsePlyColors(ply);
  console.log(`${id}: ${colors.length / 3} splats — kmeans 18 + 12`);
  const out = { p18: kmeans(colors, 18), p12: kmeans(colors, 12) };
  writeFileSync(`public/groups/${id}.json`, JSON.stringify(out));
  console.log(`${id}: written`);
}
