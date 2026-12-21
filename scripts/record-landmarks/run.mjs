#!/usr/bin/env node
/**
 * Records real MediaPipe Hand Landmarker output for gesture test fixtures.
 *
 *   node scripts/record-landmarks/run.mjs <images-dir> [out.json]
 *
 * <images-dir> must contain MediaPipe's public sample photos (Apache-2.0):
 *   fist.jpg, right_hands.jpg, victory.jpg, pointing_up.jpg, thumb_up.jpg
 * from https://storage.googleapis.com/mediapipe-assets/<name>
 *
 * A headless Chromium runs the model in VIDEO mode on 640x480 frames in which the photos are
 * moved along gesture paths (circles, swipes, lines, occlusion). The output replaces
 * src/__tests__/fixtures/mediapipe-landmarks.json.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// playwright may be installed globally rather than in this project
const { chromium } = createRequire(import.meta.url)('playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const imagesDir = path.resolve(process.argv[2] ?? '');
const outFile = path.resolve(process.argv[3] ?? path.join(root, 'src/__tests__/fixtures/mediapipe-landmarks.json'));
if (!fs.existsSync(path.join(imagesDir, 'fist.jpg'))) {
  console.error('usage: run.mjs <images-dir-with-mediapipe-sample-photos> [out.json]');
  process.exit(1);
}

const TYPES = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.jpg': 'image/jpeg', '.task': 'application/octet-stream' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const file = url.startsWith('/images/') ? path.join(imagesDir, url.slice(8)) : path.join(root, url);
  if (!file.startsWith(root) && !file.startsWith(imagesDir)) return res.writeHead(403).end();
  fs.readFile(file, (err, data) => {
    if (err) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(data);
  });
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;

// ---------------------------------------------------------------- scenarios
const OPEN = { src: '/images/right_hands.jpg', crop: [0.52, 0, 0.48, 1] };
const OPEN_DOWN = { src: '/images/right_hands.jpg', crop: [0, 0, 0.5, 1] };
const FIST = { src: '/images/fist.jpg' };
const VICTORY = { src: '/images/victory.jpg' };
const POINT = { src: '/images/pointing_up.jpg' };
const THUMB = { src: '/images/thumb_up.jpg' };

let seed = 11;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const jit = (a) => (rnd() - 0.5) * 2 * a;

const still = (sprite, n, o = {}) =>
  Array.from({ length: n }, () => ({ ...sprite, x: (o.x ?? 0.5) + jit(0.003), y: (o.y ?? 0.5) + jit(0.004), h: o.h ?? 0.55, rot: (o.rot ?? 0) + jit(0.01) }));

function circle({ cw = true, deg = 300, ms = 1500, r = 0.09, h = 0.5, dt = 33, drop = 0, start = -Math.PI / 2 }) {
  const n = Math.round(ms / dt);
  const frames = still(OPEN, 10, { h }); // settle: stable open palm first
  for (let i = 0; i <= n; i++) {
    // The camera sees the user mirrored: a circle the USER draws clockwise appears
    // counter-clockwise in the raw camera image (decreasing angle in y-down canvas space).
    const a = start + (cw ? -1 : 1) * (i / n) * (deg * Math.PI) / 180;
    const f = { ...OPEN, x: 0.5 + (Math.cos(a) * r * 480) / 640 + jit(0.002), y: 0.5 + Math.sin(a) * r + jit(0.002), h, rot: jit(0.02), dt };
    if (drop && i % 10 >= 10 - drop) f.blank = true;
    frames.push(f);
  }
  return frames.concat(still(OPEN, 8, { h }));
}

function path2(points, ms, sprite = OPEN, h = 0.5, dt = 33) {
  // linear interpolation through points [[x,y],...] over ms
  const n = Math.round(ms / dt);
  const frames = [];
  for (let i = 0; i <= n; i++) {
    const u = (i / n) * (points.length - 1);
    const k = Math.min(points.length - 2, Math.floor(u));
    const f = u - k;
    const [x0, y0] = points[k], [x1, y1] = points[k + 1];
    frames.push({ ...sprite, x: x0 + (x1 - x0) * f + jit(0.002), y: y0 + (y1 - y0) * f + jit(0.002), h, rot: jit(0.02), dt });
  }
  return frames;
}

const blank = (n) => Array.from({ length: n }, () => ({ ...OPEN, blank: true, x: 0, y: 0, h: 0 }));

// Random movement: the hand darts between random points (what people do when they are
// unsure / waving), with small jitter. Two different random sequences.
function wander(n) {
  const pts = [[0.5, 0.5]];
  for (let i = 0; i < n; i++) pts.push([0.25 + rnd() * 0.5, 0.3 + rnd() * 0.4]);
  return [...still(OPEN, 10), ...path2(pts, n * 380)];
}

const scenarios = [
  { name: 'open_static', frames: still(OPEN, 30) },
  { name: 'open_small', frames: still(OPEN, 25, { h: 0.38 }) },
  { name: 'open_large', frames: still(OPEN, 25, { h: 0.8 }) },
  { name: 'open_rot_left', frames: still(OPEN, 25, { rot: -0.45 }) },
  { name: 'open_rot_right', frames: still(OPEN, 25, { rot: 0.45 }) },
  { name: 'open_pointing_down', frames: still(OPEN_DOWN, 25, { h: 0.6 }) },
  { name: 'fist_static', frames: still(FIST, 30, { h: 0.6 }) },
  { name: 'fist_small', frames: still(FIST, 25, { h: 0.42 }) },
  { name: 'fist_rot', frames: still(FIST, 25, { h: 0.6, rot: 0.4 }) },
  { name: 'victory', frames: still(VICTORY, 25, { h: 0.6 }) },
  { name: 'pointing', frames: still(POINT, 25, { h: 0.6 }) },
  { name: 'thumb_up', frames: still(THUMB, 25, { h: 0.6 }) },
  { name: 'fist_then_open', frames: [...still(FIST, 30, { h: 0.6 }), ...still(OPEN, 30, { h: 0.55 })] },
  { name: 'open_half_out_of_frame', frames: still(OPEN, 25, { x: 0.5, y: 0.97, h: 0.6 }) },
  { name: 'circle_cw', frames: circle({}) },
  { name: 'circle_cw_fast', frames: circle({ ms: 800 }) },
  { name: 'circle_cw_slow', frames: circle({ ms: 3200 }) },
  { name: 'circle_cw_small', frames: circle({ r: 0.05 }) },
  { name: 'circle_cw_15fps', frames: circle({ dt: 66 }) },
  { name: 'circle_cw_dropouts', frames: circle({ drop: 2 }) },
  { name: 'circle_ccw', frames: circle({ cw: false }) },
  { name: 'circle_ccw_fast', frames: circle({ cw: false, ms: 800 }) },
  { name: 'circle_cw_incomplete', frames: circle({ deg: 150, ms: 900 }) },
  { name: 'line_horizontal', frames: [...still(OPEN, 10), ...path2([[0.3, 0.5], [0.7, 0.5], [0.3, 0.5], [0.7, 0.5], [0.3, 0.5]], 3000)] },
  { name: 'line_vertical', frames: [...still(OPEN, 10), ...path2([[0.5, 0.35], [0.5, 0.65], [0.5, 0.35], [0.5, 0.65]], 2400)] },
  { name: 'wander', frames: wander(9) },
  { name: 'wander_2', frames: wander(12) },
  { name: 'open_still_long', frames: still(OPEN, 100) },
  { name: 'swipe_up_exit', frames: [...still(OPEN, 12, { y: 0.68 }), ...path2([[0.5, 0.68], [0.5, -0.35]], 650)] },
  { name: 'swipe_up_in_frame', frames: [...still(OPEN, 12, { y: 0.72, h: 0.42 }), ...path2([[0.5, 0.72], [0.5, 0.3]], 300, OPEN, 0.42), ...still(OPEN, 10, { y: 0.3, h: 0.42 })] },
  { name: 'swipe_up_slow', frames: [...still(OPEN, 12, { y: 0.7 }), ...path2([[0.5, 0.7], [0.5, 0.35]], 2200)] },
  { name: 'swipe_diagonal', frames: [...still(OPEN, 12, { x: 0.3, y: 0.72 }), ...path2([[0.3, 0.72], [0.75, 0.3]], 450)] },
  { name: 'swipe_down', frames: [...still(OPEN, 12, { y: 0.3 }), ...path2([[0.5, 0.3], [0.5, 0.75]], 450)] },
  { name: 'occluded_mid_frame', frames: [...still(OPEN, 12, { y: 0.65 }), ...path2([[0.5, 0.65], [0.5, 0.52]], 150), ...blank(15)] },
  { name: 'vanish_static', frames: [...still(OPEN, 20), ...blank(15)] },
  { name: 'exit_sideways', frames: [...still(OPEN, 12), ...path2([[0.5, 0.5], [1.4, 0.45]], 500), ...blank(10)] },
];

// ---------------------------------------------------------------- run
const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
page.on('console', (m) => m.type() === 'error' && console.error('[page]', m.text()));
await page.goto(`http://localhost:${port}/scripts/record-landmarks/recorder.html`);
await page.waitForFunction(() => window.ready === true);
const result = {};
for (const sc of scenarios) {
  const r = await page.evaluate((s) => window.record([s]), sc);
  Object.assign(result, r);
  const fr = r[sc.name].frames;
  console.log(sc.name.padEnd(24), `${fr.filter((f) => f.lm).length}/${fr.length} frames with a hand`);
}
await browser.close();
server.close();
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify({ source: 'MediaPipe HandLandmarker (tasks-vision, CPU, VIDEO mode) on MediaPipe sample photos', scenarios: result }));
console.log('wrote', path.relative(root, outFile));
