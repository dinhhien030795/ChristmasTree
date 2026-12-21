import fx from './fixtures/mediapipe-landmarks.json';
import { GestureRecognizer, type GestureEvent } from '../tracking/GestureRecognizer';
import { toMirroredSpace, type P3 } from '../tracking/handFeatures';
import type { Frame } from './handModel';

interface RawFrame {
  t: number;
  lm: number[][] | null;
  score: number | null;
}
interface Scenario {
  aspect: number;
  frames: RawFrame[];
}

const SCENARIOS = (fx as unknown as { scenarios: Record<string, Scenario> }).scenarios;
export const scenarioNames = Object.keys(SCENARIOS);

/** Real MediaPipe frames of a recorded scenario, converted to the recognizer's space. */
export function realFrames(name: string): { aspect: number; frames: { t: number; lm: P3[] | null; score: number }[] } {
  const sc = SCENARIOS[name];
  if (!sc) throw new Error(`unknown scenario ${name}`);
  return {
    aspect: sc.aspect,
    frames: sc.frames.map((f) => ({
      t: f.t,
      lm: f.lm ? toMirroredSpace(f.lm.map(([x, y, z]) => ({ x, y, z })), sc.aspect) : null,
      score: f.score ?? 1,
    })),
  };
}

export interface ReplayResult {
  events: { e: GestureEvent; t: number }[];
  g: GestureRecognizer;
  maxRotation: number;
}

/** Feeds frames to a recognizer; optional prepare() runs before (e.g. resetRotation). */
export function replay(frames: { t: number; lm: P3[] | null; score?: number }[], aspect = 1, g = new GestureRecognizer(), tail = 600): ReplayResult {
  const events: { e: GestureEvent; t: number }[] = [];
  let now = 0;
  g.on((e) => events.push({ e, t: now }));
  let maxRotation = 0;
  for (const f of frames) {
    now = f.t;
    g.update(f.lm, f.t, aspect, f.score ?? 1);
    maxRotation = Math.max(maxRotation, g.snapshot.rotationProgress);
  }
  // let trailing loss / stability windows play out
  const end = frames.length ? frames[frames.length - 1].t : 0;
  for (let t = end + 33; t <= end + tail; t += 33) {
    now = t;
    g.update(null, t, aspect);
  }
  return { events, g, maxRotation };
}

export function replayReal(name: string, g?: GestureRecognizer): ReplayResult {
  const { aspect, frames } = realFrames(name);
  return replay(frames, aspect, g);
}

export function replaySynthetic(frames: Frame[], g?: GestureRecognizer): ReplayResult {
  return replay(frames, 1, g);
}

export const count = (r: ReplayResult, e: GestureEvent) => r.events.filter((x) => x.e === e).length;
