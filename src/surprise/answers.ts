import type { RiddleId } from '../core/ExperienceStateManager';

/**
 * Deterministic riddle answers: normalise what was said or typed, strip the little words people
 * wrap an answer in ("I think it's…"), map a few known speech-recognition spellings, then look
 * the result up in a fixed list. No fuzzy matching: an unrelated phrase never passes.
 */

/** Ways recognisers (and people) spell the accepted answers. Applied after normalisation. */
const SPELLINGS: [RegExp, string][] = [
  [/\b(rain|rein|reign)[ -]?(deers?|dear)\b/g, 'reindeer'],
  [/\breindeers\b/g, 'reindeer'],
  [/\b(rudolf|rudolphe|rudolfo)\b/g, 'rudolph'],
  [/\bsanta( s|s|) (reindeer|deer)\b/g, 'reindeer'],
  [/\b(rednosed|red-nosed|red nose)\b/g, 'red nosed'],
  [/\bgift box\b/g, 'giftbox'],
  [/\bgift-box\b/g, 'giftbox'],
  [/\blittle\b/g, 'small'],
  [/\btiny\b/g, 'small'],
  [/\bsquared\b/g, 'square'],
];

/** Words around an answer that change nothing ("it's a…", "I think…", "the answer is…"). */
const FILLER = /^(?:(?:um+|uh+|er+|hmm+|ok|okay|so|well|oh|i think|i guess|i believe|maybe|probably|is it|it is|its|it s|that is|thats|that s|you are|youre|you re|the answer is|my answer is|answer|a|an|the)\s+)+/;
const TRAIL = /(?:\s+(?:right|of course|maybe|i think|please))+$/;

export function normalizeAnswer(text: string): string {
  let s = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, ' ') // "it's" -> "it s"
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (const [re, to] of SPELLINGS) s = s.replace(re, to);
  s = s.replace(FILLER, '').replace(TRAIL, '').trim();
  return s;
}

/** The accepted answers, already in normalised form (see normalizeAnswer). */
export const ACCEPTED: Record<RiddleId, ReadonlySet<string>> = {
  first: new Set(['reindeer', 'deer', 'christmas reindeer', 'flying reindeer', 'rudolph', 'rudolph the reindeer', 'rudolph the red nosed reindeer', 'red nosed reindeer', 'tuan loc', 'con tuan loc']),
  final: new Set([
    // the brief's list
    'white gift',
    'white present',
    'white box',
    'small white box',
    'white square box',
    'small white present',
    // the expected answer and its natural variants
    'small white square giftbox',
    'small white square gift',
    'small white square box',
    'white square giftbox',
    'white giftbox',
    'small white giftbox',
    'small white gift',
    'white cube',
    'small white cube',
    'white square',
    'white square gift',
    'white square present',
  ]),
};

export const EXPECTED: Record<RiddleId, string> = {
  first: 'reindeer',
  final: 'A small white square gift box',
};

/** Friendly nudges after a wrong answer, in order; the last one repeats. */
export const HINTS: Record<RiddleId, string[]> = {
  first: ['Not quite! My crown grows on my head, and it isn’t made of gold.', 'Close your eyes: antlers, four hooves, and a sleigh to pull through the sky…'],
  final: ['Not quite! Think small, white and square… and wrapped up.', 'It has four equal sides and a ribbon, and it’s waiting for you somewhere nearby.'],
};

/** True when any of the alternatives is an accepted answer. */
export function checkAnswer(riddle: RiddleId, alternatives: readonly string[]): boolean {
  const ok = ACCEPTED[riddle];
  return alternatives.some((a) => ok.has(normalizeAnswer(a)));
}
