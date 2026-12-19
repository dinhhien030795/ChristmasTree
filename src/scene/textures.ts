import * as THREE from 'three';

/** Radial glow texture for sprites (lamps, star, moon, halos). */
export function makeGlowTexture(size = 256, inner = 'rgba(255,255,255,1)', stops: [number, string][] = []): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, inner);
  for (const [o, col] of stops) grd.addColorStop(o, col);
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

let glowCache: THREE.Texture | null = null;
export function sharedGlow(): THREE.Texture {
  if (!glowCache)
    glowCache = makeGlowTexture(256, 'rgba(255,255,255,1)', [
      [0.08, 'rgba(255,255,255,0.85)'],
      [0.25, 'rgba(255,255,255,0.28)'],
      [0.55, 'rgba(255,255,255,0.06)'],
    ]);
  return glowCache;
}

/** Premium wrapping paper: deep red with subtle gold foil snowflake/diamond pattern. */
export function makeWrappingTexture(): THREE.Texture {
  const s = 512;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  const bg = g.createLinearGradient(0, 0, s, s);
  bg.addColorStop(0, '#8e1426');
  bg.addColorStop(0.5, '#b52638');
  bg.addColorStop(1, '#7c1020');
  g.fillStyle = bg;
  g.fillRect(0, 0, s, s);
  // fine damask diamonds
  g.strokeStyle = 'rgba(255,215,138,0.16)';
  g.lineWidth = 2;
  const step = 64;
  for (let i = -s; i < s * 2; i += step) {
    g.beginPath();
    g.moveTo(i, 0);
    g.lineTo(i + s, s);
    g.stroke();
    g.beginPath();
    g.moveTo(i, s);
    g.lineTo(i + s, 0);
    g.stroke();
  }
  // gold snowflakes at diamond centres
  g.strokeStyle = 'rgba(255,215,138,0.55)';
  g.lineWidth = 2.2;
  for (let y = 0; y <= s; y += step) {
    for (let x = (y / step) % 2 === 0 ? 0 : step / 2; x <= s; x += step) {
      const r = 9;
      for (let k = 0; k < 6; k++) {
        const a = (k * Math.PI) / 3;
        g.beginPath();
        g.moveTo(x, y + step / 2);
        g.lineTo(x + Math.cos(a) * r, y + step / 2 + Math.sin(a) * r);
        g.stroke();
      }
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/** Soft blob for contact shadows. */
export function makeShadowTexture(): THREE.Texture {
  return makeGlowTexture(128, 'rgba(0,0,0,0.75)', [
    [0.4, 'rgba(0,0,0,0.35)'],
    [0.75, 'rgba(0,0,0,0.08)'],
  ]);
}

/** Night-time environment map with warm "light" patches for soft reflections. */
export function makeEnvironmentMap(renderer: THREE.WebGLRenderer): THREE.Texture {
  const env = new THREE.Scene();
  const room = new THREE.Mesh(
    new THREE.SphereGeometry(20, 32, 16),
    new THREE.MeshBasicMaterial({ color: new THREE.Color('#0d1d3a'), side: THREE.BackSide }),
  );
  env.add(room);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(6, 16, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.35, 0.55, 0.9) }));
  sky.position.set(-6, 14, -6);
  env.add(sky);
  const warm = new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 2.6, 1.2) });
  for (let i = 0; i < 9; i++) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.9 + (i % 3) * 0.4, 12, 8), warm);
    const a = (i / 9) * Math.PI * 2;
    m.position.set(Math.cos(a) * 15, -2 + (i % 4) * 3, Math.sin(a) * 15);
    env.add(m);
  }
  const floor = new THREE.Mesh(new THREE.CircleGeometry(19, 24), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 0.58, 0.72) }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -8;
  env.add(floor);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(env, 0.03);
  pmrem.dispose();
  env.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    (m.material as THREE.Material | undefined)?.dispose?.();
  });
  return rt.texture;
}
