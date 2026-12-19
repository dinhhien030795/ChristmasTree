// Copies MediaPipe WASM runtime into /public so the app is self-hosted (no CDN dependency).
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const dst = resolve(root, 'public/mediapipe/wasm');
if (existsSync(src)) {
  mkdirSync(dst, { recursive: true });
  // Only the vision runtime is needed by the Hand Landmarker (skip the 36 MB mask tracker).
  cpSync(src, dst, { recursive: true, filter: (f) => !f.includes('mask_tracker') });
  console.log('[copy-mediapipe] wasm copied to public/mediapipe/wasm');
}
