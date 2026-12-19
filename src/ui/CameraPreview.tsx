import { useEffect, useRef } from 'react';
import type { Experience } from '../core/Experience';

const BONES: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];

/** Optional mirrored camera preview with the tracked hand skeleton drawn on top. */
export function CameraPreview({ exp }: { exp: Experience }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const video = exp.tracking.video;
    video.className = 'preview-video';
    video.style.cssText = '';
    host.current?.prepend(video);
    video.play().catch(() => {});
    let id = 0;
    const draw = () => {
      id = requestAnimationFrame(draw);
      const c = canvas.current;
      if (!c) return;
      const w = c.clientWidth * devicePixelRatio;
      const h = c.clientHeight * devicePixelRatio;
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const g = c.getContext('2d')!;
      g.clearRect(0, 0, w, h);
      const f = exp.live.lastFrame;
      if (!f?.raw || performance.now() - f.time > 300) return;
      const pose = exp.recognizer.snapshot.pose;
      const color = pose === 'fist' ? '#FFD78A' : pose === 'open' ? '#A9D9FF' : '#FFF8E9';
      // video is object-fit: cover — map normalized coords accordingly
      const va = f.aspect;
      const ca = w / h;
      let sx = w, sy = h, ox = 0, oy = 0;
      if (va > ca) {
        sx = h * va;
        ox = (w - sx) / 2;
      } else {
        sy = w / va;
        oy = (h - sy) / 2;
      }
      const P = (i: number) => [ox + f.raw![i].x * sx, oy + f.raw![i].y * sy] as const;
      g.strokeStyle = color;
      g.lineWidth = 2 * devicePixelRatio;
      g.globalAlpha = 0.9;
      for (const [a, b] of BONES) {
        const [x1, y1] = P(a);
        const [x2, y2] = P(b);
        g.beginPath();
        g.moveTo(x1, y1);
        g.lineTo(x2, y2);
        g.stroke();
      }
      g.fillStyle = color;
      for (let i = 0; i < 21; i++) {
        const [x, y] = P(i);
        g.beginPath();
        g.arc(x, y, 2.5 * devicePixelRatio, 0, Math.PI * 2);
        g.fill();
      }
    };
    draw();
    return () => {
      cancelAnimationFrame(id);
      if (exp.tracking.isRunning) exp.tracking.parkVideo();
      else video.remove();
    };
  }, [exp]);

  return (
    <div className="preview" ref={host} aria-label="Camera preview">
      <canvas ref={canvas} className="preview-overlay" />
    </div>
  );
}
