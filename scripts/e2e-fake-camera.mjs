#!/usr/bin/env node
/**
 * End-to-end check in headless Chromium with the REAL MediaPipe model and a scripted camera.
 *
 *   npm run build && node scripts/e2e-fake-camera.mjs <images-dir> [outDir]
 *
 * getUserMedia is replaced by a canvas stream on which MediaPipe's public sample hand photos
 * (see scripts/record-landmarks/run.mjs) are moved like a person would: fist, open palm,
 * clockwise circle, upward swipe, close + open. Everything else (camera lifecycle, landmarker,
 * recognizer, state machine, scene, HUD) is the production build. Also exercises exit (camera
 * tracks must stop), wrong-stage gestures, counter-clockwise rejection and console errors.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const imagesDir = path.resolve(process.argv[2] ?? '');
const outDir = path.resolve(process.argv[3] ?? '/tmp/xmas-e2e');
fs.mkdirSync(outDir, { recursive: true });

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.woff': 'font/woff', '.task': 'application/octet-stream', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  let url = decodeURIComponent(req.url.split('?')[0]);
  const base = '/ChristmasTree/';
  let file;
  if (url.startsWith('/__img/')) file = path.join(imagesDir, url.slice(7));
  else {
    if (url.startsWith(base)) url = '/' + url.slice(base.length);
    file = path.join(dist, url === '/' ? 'index.html' : url);
  }
  fs.readFile(file, (err, data) => {
    if (err) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(data);
  });
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const indexHtml = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const basePath = /src="(\/[^"]*?)assets\//.exec(indexHtml)?.[1] ?? '/';

const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage(
  process.env.XMAS_MOBILE
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }
    : { viewport: { width: 960, height: 600 } },
);
const errors = [];
page.on('console', (m) => {
  if (/HandTracking/.test(m.text())) console.log('  [page]', m.text());
  if (m.type() === 'error' && !/XNNPACK|TensorFlow Lite/.test(m.text())) errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));

await page.addInitScript(() => {
  // ---- scripted camera: a canvas stream with hand photos moved along gestures ----
  const W = 640, H = 480;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d');
  const imgs = {};
  const load = (n, src) => new Promise((r) => { const i = new Image(); i.onload = () => { imgs[n] = i; r(); }; i.src = src; });
  const ready = Promise.all([load('open', '/__img/right_hands.jpg'), load('fist', '/__img/fist.jpg')]);
  const cam = { mode: 'none', t0: 0, opts: {}, tracksStopped: 0, tracksLive: 0 };
  window.__cam = cam;
  window.__setCam = (mode, opts = {}) => { cam.mode = mode; cam.opts = opts; cam.t0 = performance.now(); };
  function hand(kind, x, y, h) {
    const i = imgs[kind];
    if (!i) return;
    const [sx, sy, sw, sh] = kind === 'open' ? [i.width * 0.52, 0, i.width * 0.48, i.height] : [0, 0, i.width, i.height];
    const w = (sw / sh) * h * H;
    // the camera sees the user mirrored: draw at mirrored x
    g.drawImage(i, sx, sy, sw, sh, (1 - x) * W - w / 2, y * H - (h * H) / 2, w, h * H);
  }
  function frame() {
    g.fillStyle = '#d9d4cc';
    g.fillRect(0, 0, W, H);
    const t = (performance.now() - cam.t0) / 1000;
    const o = cam.opts;
    switch (cam.mode) {
      case 'fist': hand('fist', 0.5, 0.5, 0.6); break;
      case 'open': hand('open', 0.5, 0.5, 0.55); break;
      case 'circle': {
        // user-perspective circle (x is mirrored in hand()); dir 1 = clockwise for the user
        const dir = o.dir ?? 1;
        const a = -Math.PI / 2 + dir * Math.min(t / (o.secs ?? 2), 1) * (o.deg ?? 330) * Math.PI / 180;
        const settle = t < 0.5;
        hand('open', 0.5 + (settle ? 0 : Math.cos(a)) * 0.09 * (H / W), 0.5 + (settle ? -0.09 : Math.sin(a) * 0.09), 0.5);
        break;
      }
      case 'swipe': {
        const y = t < 0.6 ? 0.68 : 0.68 - (t - 0.6) * (o.speed ?? 1.8);
        hand('open', 0.5, y, 0.5);
        break;
      }
      case 'none': default: break;
    }
  }
  setInterval(frame, 1000 / 30);
  const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (!c?.video) return orig(c);
    await ready;
    frame();
    const stream = cv.captureStream(30);
    for (const tr of stream.getTracks()) {
      cam.tracksLive++;
      const stop = tr.stop.bind(tr);
      tr.stop = () => { cam.tracksLive--; cam.tracksStopped++; stop(); };
    }
    return stream;
  };
});

const url = `http://localhost:${port}${basePath}?quality=low&debug=1${process.env.XMAS_QS ?? ""}`;
console.log('open', url);
await page.goto(url);
await page.waitForFunction(() => !document.querySelector('.primary-btn')?.disabled, null, { timeout: 120000 });

const phase = () => page.evaluate(() => window.__xmas?.fsm.state);
const waitPhase = async (p, ms = 20000) => {
  await page.waitForFunction((p) => window.__xmas?.fsm.state === p, p, { timeout: ms, polling: 100 });
};
const shot = (n) => page.screenshot({ path: path.join(outDir, n), type: 'jpeg', quality: 80 });
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(ok ? 'PASS' : 'FAIL', name, extra); };
const sleep = (ms) => page.waitForTimeout(ms);
// Headless software rendering detects at ~5 Hz here; real devices run at 15-30 Hz.
// SLOW scales the scripted gesture durations so the detector gets realistic sample counts.
const SLOW = Number(process.env.XMAS_SLOW ?? 1);

await page.click('.primary-btn');
await waitPhase('READY', 60000);
check('camera starts and reaches READY', true);
const perf0 = await page.evaluate(() => window.__xmasPerf());
console.log('perf', JSON.stringify(perf0));

// wrong-stage gestures while waiting for the fist
await page.evaluate(() => window.__setCam('circle', { secs: 2 }));
await sleep(3000);
await page.evaluate(() => window.__setCam('swipe'));
await sleep(1500);
check('circle and swipe ignored at the tree', (await phase()) === 'READY');

await sleep(2500);
console.log('perf', JSON.stringify(await page.evaluate(() => window.__xmasPerf())));
await page.evaluate(() => window.__setCam('fist'));
await waitPhase('CHARGING', 8000);
await sleep(700);
await shot('01-charging.jpg');
// release early: charge drains back to the tree
await page.evaluate(() => window.__setCam('none'));
const charge = await page.evaluate(() => window.__xmas.live.charge);
check('fist starts charging', charge > 0.1, `charge ${charge.toFixed(2)}`);
await sleep(3500);
const drained = await page.evaluate(() => ({ c: window.__xmas.live.charge, s: window.__xmas.fsm.state }));
check('hand leaving drains the charge', drained.s === 'READY' && drained.c < 0.05, JSON.stringify(drained));
await page.evaluate(() => window.__setCam('fist'));
await waitPhase('WAITING_FOR_OPEN_PALM', 15000);
check('charge completes with a held fist', true);
await page.evaluate(() => window.__setCam('open'));
await waitPhase('EXPLODING', 8000);
check('open palm releases the tree', true);
await sleep(1200);
await shot('02-explosion.jpg');
await waitPhase('WAITING_FOR_CLOCKWISE_ROTATION', 15000);

// counter-clockwise must not trigger
await page.evaluate((k) => window.__setCam('circle', { dir: -1, deg: 400, secs: 2 * k }), SLOW);
await sleep(3200 * SLOW);
const ccwRot = await page.evaluate(() => window.__xmas.live.rotation);
check('counter-clockwise circle rejected', (await phase()) === 'WAITING_FOR_CLOCKWISE_ROTATION', `rotation ${ccwRot.toFixed(2)}`);
await page.evaluate(() => window.__setCam('open'));
await sleep(1500);
// partial clockwise: formation follows the hand
await page.evaluate((k) => window.__setCam('circle', { deg: 150, secs: 1.2 * k }), SLOW);
await sleep(1900 * SLOW);
const partial = await page.evaluate(() => ({ r: window.__xmas.live.rotation, f: window.__xmas.live.formation }));
await shot('03-circle-partial.jpg');
check('partial circle shows progress and drives formation', partial.r > 0.15 && partial.f > 0.05 && (await phase()) === 'WAITING_FOR_CLOCKWISE_ROTATION', JSON.stringify(partial));
await page.evaluate((k) => window.__setCam('circle', { deg: 360, secs: 2 * k }), SLOW);
await waitPhase('FORMING_MESSAGE', 8000 * SLOW);
check('clockwise circle gathers the snow', true);
await page.evaluate(() => window.__setCam('open'));
await waitPhase('WAITING_FOR_UPWARD_SWIPE', 15000);
await sleep(800);
await shot('04-text.jpg');
// hand disappearing (not a swipe)
await page.evaluate(() => window.__setCam('none'));
await sleep(1200);
check('hand vanishing is not a swipe', (await phase()) === 'WAITING_FOR_UPWARD_SWIPE');
await page.evaluate(() => window.__setCam('open'));
await sleep(1200);
if (process.env.XMAS_TRACE) {
  await page.evaluate(() => {
    window.__trace = [];
    const r = window.__xmas.recognizer;
    const orig = r.update.bind(r);
    r.update = (lm, t, a, c) => {
      const s = orig(lm, t, a, c);
      window.__trace.push([Math.round(t), lm ? +s.features.palm.y.toFixed(3) : null, +s.swipeProgress.toFixed(2), s.features ? +s.features.palmSize.toFixed(3) : 0]);
      return s;
    };
  });
}
await page.evaluate((k) => window.__setCam('swipe', { speed: 1.8 / Math.sqrt(k) }), SLOW);
await waitPhase('REVEALING_GIFT', 8000).catch(async (e) => {
  if (process.env.XMAS_TRACE) console.log(JSON.stringify(await page.evaluate(() => window.__trace.filter((x) => x[1] !== null).slice(-30))));
  throw e;
});
check('upward swipe reveals the gift', true);
await page.evaluate(() => window.__setCam('none'));
await waitPhase('WAITING_FOR_GIFT_OPEN', 15000);
await page.evaluate(() => window.__setCam('fist'));
await sleep(1500);
await page.evaluate(() => window.__setCam('open'));
await waitPhase('OPENING_GIFT', 8000);
await waitPhase('COMPLETED', 20000);
await sleep(1500);
await shot('05-completed.jpg');
check('gift opens and the story completes', true);

// restart keeps the camera; exit releases it
await page.evaluate(() => window.__xmas.restart());
await waitPhase('READY', 5000);
check('restart returns to the tree with the camera on', await page.evaluate(() => window.__xmas.tracking.isRunning));
await page.evaluate(() => window.__xmas.exit());
await sleep(500);
const cam = await page.evaluate(() => ({ live: window.__cam.tracksLive, stopped: window.__cam.tracksStopped, running: window.__xmas.tracking.isRunning }));
check('exit stops every camera track', cam.live === 0 && cam.stopped > 0 && !cam.running, JSON.stringify(cam));
// start again after exit
await page.click('.primary-btn');
await waitPhase('READY', 30000);
check('camera restarts after exit', await page.evaluate(() => window.__xmas.tracking.isRunning));
const perf1 = await page.evaluate(() => window.__xmasPerf());
console.log('perf', JSON.stringify(perf1));

check('no console errors', errors.length === 0, errors.slice(0, 5).join(' | '));
await browser.close();
server.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
