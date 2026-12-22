import { cpSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Family edition: the photo layers live in private/family/ (git-ignored, this repository is public)
 * and are copied into the family build only. Never into the classic one.
 */
function familyPhoto(): Plugin {
  const from = resolve('private/family');
  let out = '';
  return {
    name: 'family-photo',
    apply: (_, { command, mode }) => command === 'build' && mode === 'family',
    configResolved(c) {
      out = resolve(c.root, c.build.outDir, 'family');
      if (!existsSync(from)) throw new Error('The family edition needs the photo layers in private/family/ (see scripts/family-diorama/README.md)');
    },
    transformIndexHtml: (html) =>
      html
        .replace(/(name="description" content=")[^"]*/, '$1Christmas Magic, family edition — a snowy village you conduct with your hand.')
        .replace(/\n\s*<meta name="claude:search"[^>]*>/, ''),
    closeBundle: () => cpSync(from, out, { recursive: true }),
  };
}

export default defineConfig({
  plugins: [react(), familyPhoto()],
  base: './',
  server: { host: true },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (id.includes('node_modules/three')) return 'three';
          if (id.includes('@mediapipe')) return 'mediapipe';
          return undefined;
        },
      },
    },
  },
  test: { environment: 'node' },
} as any);
