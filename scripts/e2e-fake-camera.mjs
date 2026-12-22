#!/usr/bin/env node
/**
 * End-to-end check in headless Chromium with the REAL MediaPipe model and a scripted camera.
 *
 *   npm run build && node scripts/e2e-fake-camera.mjs <images-dir> [outDir]
 *
 * getUserMedia is replaced by a canvas stream on which MediaPipe's public sample hand photos
 * (see scripts/record-landmarks/run.mjs) are moved like a person would: fist, open palm,
 * clockwise circle, upward swipe, then an open palm held toward the gift. Everything else (camera lifecycle, landmarker,
 * recognizer, state machine, scene, HUD) is the production build. Also exercises exit (camera
 * tracks must stop), wrong-stage gestures, counter-clockwise rejection and console errors.
 *
 * XMAS_EDITION=family checks the family edition (npm run build:family, XMAS_DIST=dist-family):
 * circle -> family photo -> greeting, with no gift and no surprise.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = process.env.XMAS_DIST ? path.resolve(process.env.XMAS_DIST) : path.join(root, 'dist');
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
  const cam = { mode: 'none', t0: 0, opts: {}, tracksStopped: 0, tracksLive: 0, requests: 0 };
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
    cam.requests++;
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
const FAMILY = process.env.XMAS_EDITION === 'family';
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(ok ? 'PASS' : 'FAIL', name, extra); };
const sleep = (ms) => page.waitForTimeout(ms);
// Headless software rendering detects at ~5 Hz here; real devices run at 15-30 Hz.
// SLOW scales the scripted gesture durations so the detector gets realistic sample counts.
const SLOW = Number(process.env.XMAS_SLOW ?? 1);

// opening -> camera explainer -> "Use my camera" (the camera is never requested before this)
const startWithCamera = async () => {
  await page.click('.opening .primary-btn');
  await page.waitForSelector('.camera-step');
  const asked = await page.evaluate(() => window.__cam.requests ?? 0);
  await page.click('.camera-step .primary-btn');
  return asked;
};
const requestsBefore = await startWithCamera();
check('camera is not requested before the user chooses it', requestsBefore === 0, `requests ${requestsBefore}`);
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
// release early: charge drains back to the tree (released before the slow screenshot, which can
// take longer than a full charge on a software renderer)
const charge = await page.evaluate(() => { window.__setCam('none'); return window.__xmas.live.charge; });
await shot('01-charging.jpg');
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
const partial = await page.evaluate((fam) => ({ r: window.__xmas.live.rotation, f: fam ? window.__xmas.scene.particles.uniforms.uFamily.value : window.__xmas.live.formation }), FAMILY);
await shot('03-circle-partial.jpg');
check('partial circle shows progress and drives formation', partial.r > 0.15 && partial.f > 0.05 && (await phase()) === 'WAITING_FOR_CLOCKWISE_ROTATION', JSON.stringify(partial));
await page.evaluate((k) => window.__setCam('circle', { deg: 360, secs: 2 * k }), SLOW);
await waitPhase(FAMILY ? 'FORMING_FAMILY' : 'FORMING_MESSAGE', 8000 * SLOW);
check('clockwise circle gathers the snow', true);
if (FAMILY) await familyEnding();
else await giftAndSurprise();

async function familyEnding() {
  await page.evaluate(() => window.__setCam('none'));
  check('the family photo has loaded', await page.evaluate(() => window.__xmas.scene.familyPhoto === 'ready'));
  await page.waitForFunction(() => window.__xmas.scene.particles.uniforms.uFamSolid.value === 1, null, { timeout: 30000 });
  await sleep(2500);
  await shot('04-family.jpg');
  await waitPhase('GREETING', 40000);
  await sleep(1500);
  await shot('05-greeting.jpg');
  check('the photo turns into the greeting', await page.evaluate(() => window.__xmas.live.formation === 1 && !window.__xmas.scene.diorama.group.visible));
  await page.evaluate((k) => window.__setCam('swipe', { speed: 1.8 / Math.sqrt(k) }), SLOW);
  await sleep(3000);
  await page.evaluate(() => window.__setCam('open'));
  await sleep(2500);
  check('no gift and no surprise follow', (await phase()) === 'GREETING' && (await page.evaluate(() => !window.__xmas.scene.gift.group.visible && !document.querySelector('.surprise-layer'))));
  await page.evaluate(() => window.__setCam('none'));
  await page.click('.hud-bottom .primary-btn');
  await waitPhase('READY', 5000);
  await sleep(1500);
  check('replay brings the tree and its presents back', await page.evaluate(() => window.__xmas.scene.tree.treeBody.visible && window.__xmas.scene.tree.gifts.visible && window.__xmas.scene.particles.uniforms.uFamily.value === 0));
}

async function giftAndSurprise() {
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
// a software renderer can drop most frames of one swipe: allow one more attempt, and report it
let swipeTries = 1;
await waitPhase('REVEALING_GIFT', 8000).catch(async () => {
  swipeTries++;
  await page.evaluate(() => window.__setCam('open'));
  await sleep(1200);
  await page.evaluate((k) => window.__setCam('swipe', { speed: 1.8 / Math.sqrt(k) }), SLOW);
});
if (swipeTries > 1) console.log('  (swipe needed a second attempt on this slow renderer)');
await waitPhase('REVEALING_GIFT', 8000).catch(async (e) => {
  if (process.env.XMAS_TRACE) console.log(JSON.stringify(await page.evaluate(() => window.__trace.filter((x) => x[1] !== null).slice(-30))));
  throw e;
});
check('upward swipe reveals the gift', true);
await page.evaluate(() => window.__setCam('none'));
await waitPhase('WAITING_FOR_GIFT_OPEN', 15000);
await page.evaluate(() => window.__setCam('fist'));
await sleep(2000);
check('a fist does not open the gift', (await phase()) === 'WAITING_FOR_GIFT_OPEN');
// a quick flash of the open hand (shorter than the hold) does not open it either
await page.evaluate(() => window.__setCam('open'));
await sleep(350);
await page.evaluate(() => window.__setCam('none'));
await sleep(1500);
check('a brief open palm does not open the gift', (await phase()) === 'WAITING_FOR_GIFT_OPEN');
await page.evaluate(() => window.__setCam('open'));
let holdSeen = 0;
for (let i = 0; i < 40 && (await phase()) === 'WAITING_FOR_GIFT_OPEN'; i++) {
  holdSeen = Math.max(holdSeen, await page.evaluate(() => window.__xmas.live.giftHold));
  await sleep(150);
}
await waitPhase('OPENING_GIFT', 8000);
check('holding an open palm fills the ring and opens the gift', holdSeen > 0.2, `hold ${holdSeen.toFixed(2)}`);
await waitPhase('SHOWING_FIRST_RIDDLE', 20000);
await sleep(1500);
await shot('05-first-riddle.jpg');
check('gift opens into the first riddle', await page.evaluate(() => /Who could I be\?/.test(document.querySelector('.riddle-first')?.textContent ?? '')));

// ---- Santa's surprise (buttons only: mouse clicks here; gestures are ignored) ----
await page.evaluate(() => {
  // a stand-in for YouTube's IFrame API (youtube.com is not reachable from this sandbox);
  // the real-network failure path is exercised in the second round below.
  window.__yt = { created: 0, destroyed: 0, end: null };
  window.YT = { Player: function (el, o) {
    window.__yt.created++;
    const p = { st: -1, playVideo() { p.st = 1; o.events.onStateChange({ data: 1, target: p }); }, pauseVideo() { p.st = 2; o.events.onStateChange({ data: 2, target: p }); },
      mute() {}, unMute() {}, setVolume() {}, getDuration: () => 182, getCurrentTime: () => 0, getPlayerState: () => p.st, destroy() { window.__yt.destroyed++; } };
    window.__yt.end = () => o.events.onStateChange({ data: 0, target: p });
    setTimeout(() => o.events.onReady({ data: 0, target: p }), 50);
    return p;
  } };
});
await page.evaluate(() => window.__xmas.fsm.dispatch('SWIPE_UP'));
check('gestures do nothing during the surprise', /FIRST_RIDDLE$/.test(await phase()));
// Santa reads the riddle by himself after the card has entered (headless Chromium has speech
// synthesis but no voices: the narration still steps through the lines on its watchdog)
await page.waitForFunction(() => window.__xmas.fsm.state === 'READING_FIRST_RIDDLE', null, { timeout: 8000 });
check('Santa starts reading the riddle without being asked', true);
await page.waitForFunction(() => window.__xmas.surprise.riddles.narrator.state.get().voice === 'Santa', null, { timeout: 8000 }).catch(() => {});
check('the recorded Santa voice is used', await page.evaluate(() => window.__xmas.surprise.riddles.narrator.state.get().voice === 'Santa'));
await page.click('.answer-panel.is-reading .quiet-btn'); // Skip to my answer
await waitPhase('SHOWING_FIRST_RIDDLE', 3000);
const answerTyped = async (riddle, text) => {
  if (!(await page.$(`#answer-${riddle}`))) await page.click('.answer-actions .quiet-btn'); // Type your answer
  await page.fill(`#answer-${riddle}`, text);
  await page.press(`#answer-${riddle}`, 'Enter');
  await sleep(300);
};
check('the microphone is not touched before ANSWER BY VOICE', await page.evaluate(() => window.__xmas.surprise.riddles.voice.state.get().status !== 'listening'));
await answerTyped('first', 'Santa Claus');
check('a wrong typed answer gets a friendly hint', await page.evaluate(() => /crown/.test(document.querySelector('.answer-feedback')?.textContent ?? '') && window.__xmas.fsm.state === 'SHOWING_FIRST_RIDDLE'));
await answerTyped('first', "it's a reindeer");
check('the right typed answer is accepted', await page.evaluate(() => /That’s right/i.test(document.querySelector('.answer-result')?.textContent ?? '')));
await waitPhase('WAITING_FOR_WHEEL_HAND', 5000);
check('the solved riddle leads to the wheel', true);
// Santa's Magic Spin by hand: open palm -> fist (an early release first) -> fist held -> open palm
check('the wheel guide asks for a hand', await page.evaluate(() => /Show your hand/i.test(document.querySelector('.spin-guide')?.textContent ?? '')));
await page.evaluate(() => window.__setCam('open'));
await page.waitForFunction(() => window.__xmas.surprise.wheelHand.get().step === 'armed', null, { timeout: 8000 * SLOW });
check('a steady open palm is confirmed', await page.evaluate(() => /Make a fist/i.test(document.querySelector('.spin-guide')?.textContent ?? '')));
await page.evaluate(() => window.__setCam('fist'));
await waitPhase('CHARGING_WHEEL', 6000 * SLOW);
await sleep(300);
await page.evaluate(() => window.__setCam('open')); // too early
await waitPhase('WAITING_FOR_WHEEL_HAND', 6000 * SLOW);
check('opening the hand early cancels the charge without spinning', await page.evaluate(() => !window.__xmas.surprise.wheel.get().plan && /until the ring is full/.test(document.querySelector('.spin-guide')?.textContent ?? '')));
await sleep(600);
await page.evaluate(() => window.__setCam('fist'));
await waitPhase('CHARGING_WHEEL', 6000 * SLOW);
await sleep(700);
await shot('06a-wheel-charging.jpg');
await waitPhase('WAITING_FOR_SPIN_RELEASE', 8000 * SLOW);
check('a held fist fills the ring', await page.evaluate(() => /Open your hand to spin/i.test(document.querySelector('.spin-guide')?.textContent ?? '')));
await page.evaluate(() => window.__setCam('open'));
await waitPhase('SPINNING_WHEEL', 6000 * SLOW);
await page.evaluate(() => window.__setCam('fist'));
await page.evaluate(() => document.querySelector('.spin-btn')?.click()); // an impatient extra tap
const spin1 = await page.evaluate(() => ({ s: window.__xmas.fsm.state, disabled: document.querySelector('.spin-btn')?.disabled, plan: window.__xmas.surprise.wheel.get().plan }));
check('opening the hand releases one spin; further input is ignored', spin1.s === 'SPINNING_WHEEL' && spin1.disabled === true, JSON.stringify({ s: spin1.s, d: spin1.disabled }));
await page.evaluate(() => window.__setCam('none'));
await waitPhase('SHOWING_SONG_PRIZE', 12000);
await sleep(1200);
await shot('06-prize.jpg');
const prize = await page.evaluate(() => ({ text: document.querySelector('.prize-card')?.textContent ?? '', yt: window.__yt.created, winners: document.querySelectorAll('.seg-song.winner').length }));
check('the wheel always lands on the song and shows one prize', spin1.plan?.winner === 'song' && prize.winners === 1 && /CONGRATULATIONS/i.test(prize.text) && /Special Song/i.test(prize.text), prize.text.slice(0, 80));
check('the song does not load before PLAY MY PRIZE', prize.yt === 0);
await page.click('.prize-card .gold-btn');
await waitPhase('PLAYING_TROLL_SONG', 3000);
await sleep(800);
const playing = await page.evaluate(() => ({ st: window.__xmas.surprise.song.state.get().status, yt: window.__yt.created }));
check('PLAY MY PRIZE starts one player', playing.st === 'playing' && playing.yt === 1, JSON.stringify(playing));
await sleep(3000);
check('the song stage does not end on a timer', (await phase()) === 'PLAYING_TROLL_SONG');
await page.evaluate(() => window.__yt.end());
await waitPhase('REVEALING_TROLL', 3000);
await sleep(1500);
await shot('07-trolled.jpg');
check('ENDED leads to the troll reveal and releases the player', await page.evaluate(() => window.__yt.destroyed === 1 && /trolled/i.test(document.querySelector('.troll-stage')?.textContent ?? '')));
await page.click('.troll-stage .gold-btn');
await waitPhase('SHOWING_FINAL_RIDDLE', 3000);
await page.click('.envelope-stage .gold-btn');
await sleep(800);
const verse = await page.evaluate(() => document.querySelector('.riddle-final')?.textContent ?? '');
check('the final riddle follows the reveal', /little white secret/.test(verse) && /Find me, and Christmas magic becomes real/.test(verse));
await page.waitForFunction(() => window.__xmas.fsm.state === 'READING_FINAL_RIDDLE', null, { timeout: 8000 });
await page.click('.answer-panel.is-reading .quiet-btn');
await waitPhase('SHOWING_FINAL_RIDDLE', 3000);
await answerTyped('final', 'a little white present');
await waitPhase('TREASURE_HUNT_READY', 5000);
await sleep(1200);
await shot('08-hunt.jpg');
check('GO FIND YOUR PRESENT starts the hunt', true);

// second round: replay, then the real YouTube failure path (network blocked) and replay mid-song
await page.click('.hunt-stage .quiet-btn');
await waitPhase('READY', 5000);
const clean = await page.evaluate(() => ({ plan: window.__xmas.surprise.wheel.get().plan, song: window.__xmas.surprise.song.state.get().status, overlay: !!document.querySelector('.surprise-layer, .troll-stage, .hunt-stage') }));
check('replay resets the surprise', clean.plan === null && clean.song === 'idle' && !clean.overlay, JSON.stringify(clean));
await page.evaluate(() => { delete window.YT; });
await page.route(/youtube\.com/, (r) => r.abort());
await page.evaluate(() => { const f = window.__xmas.fsm; for (const e of ['FIST_DETECTED', 'CHARGE_COMPLETE', 'OPEN_PALM', 'EXPLOSION_COMPLETE', 'CLOCKWISE_ROTATION', 'FORMATION_COMPLETE', 'SWIPE_UP', 'GIFT_REVEALED', 'OPEN_GIFT', 'GIFT_OPENED', 'CONTINUE_RIDDLE']) f.dispatch(e); });
await page.waitForSelector('.spin-btn');
await page.click('.spin-btn');
check('SPIN WITH TOUCH spins the same rigged wheel', await page.evaluate(() => window.__xmas.fsm.state === 'SPINNING_WHEEL' && window.__xmas.surprise.wheel.get().plan?.winner === 'song'));
await waitPhase('SHOWING_SONG_PRIZE', 12000);
await page.click('.prize-card .gold-btn');
await page.waitForSelector('.song-fallback', { timeout: 15000 });
await shot('09-song-fallback.jpg');
check('when YouTube fails, a fallback offers the link and the reveal', await page.evaluate(() => /YouTube/.test(document.querySelector('.song-fallback')?.textContent ?? '') && window.__xmas.surprise.song.state.get().status === 'error'));
await page.click('.song-fallback .gold-btn');
await waitPhase('REVEALING_TROLL', 3000);
check('continue after the failure reaches the reveal', true);
const consoleNoise = errors.filter((e) => /ERR_FAILED|Failed to load resource/.test(e)).length;
errors.splice(0, errors.length, ...errors.filter((e) => !/ERR_FAILED|Failed to load resource/.test(e))); // the deliberately blocked YouTube script
console.log('ignored blocked-YouTube console lines:', consoleNoise);
}

// restart keeps the camera; exit releases it
await page.evaluate(() => window.__xmas.restart());
await waitPhase('READY', 5000);
check('restart returns to the tree with the camera on', await page.evaluate(() => window.__xmas.tracking.isRunning));
await page.evaluate(() => window.__xmas.exit());
await sleep(500);
const cam = await page.evaluate(() => ({ live: window.__cam.tracksLive, stopped: window.__cam.tracksStopped, running: window.__xmas.tracking.isRunning }));
check('exit stops every camera track', cam.live === 0 && cam.stopped > 0 && !cam.running, JSON.stringify(cam));
// start again after exit
await startWithCamera();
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
