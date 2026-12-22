/**
 * Original score for Christmas Magic (written for this project, free to use with it):
 * a slow 4/4 lullaby in C major for piano, celesta and strings. Two eight-bar phrases.
 * Notes are names (C4 = middle C); a melody note is [name, beats], '-' is a rest.
 */

export const BPM = 64;
export const BEAT = 60 / BPM;
export const BAR = BEAT * 4;

export interface Bar {
  /** Bass note and the upper voicing the strings hold and the piano arpeggiates. */
  bass: string;
  chord: string[];
  melody: [string, number][];
}

export const SCORE: Bar[] = [
  // A
  { bass: 'C3', chord: ['E4', 'G4', 'B4'], melody: [['E5', 1.5], ['G5', 0.5], ['B5', 2]] },
  { bass: 'B2', chord: ['E4', 'G4', 'D5'], melody: [['A5', 1], ['G5', 1], ['E5', 2]] },
  { bass: 'A2', chord: ['E4', 'G4', 'C5'], melody: [['C6', 1.5], ['B5', 0.5], ['A5', 1], ['E5', 1]] },
  { bass: 'F2', chord: ['E4', 'A4', 'C5'], melody: [['F5', 3], ['-', 1]] },
  { bass: 'D3', chord: ['F4', 'A4', 'C5'], melody: [['D5', 1], ['F5', 1], ['A5', 1], ['C6', 1]] },
  { bass: 'G2', chord: ['F4', 'C5', 'D5'], melody: [['B5', 2], ['A5', 1], ['G5', 1]] },
  { bass: 'E3', chord: ['G4', 'C5', 'E5'], melody: [['G5', 1.5], ['E5', 0.5], ['D5', 1], ['C5', 1]] },
  { bass: 'G2', chord: ['F4', 'B4', 'D5'], melody: [['D5', 4]] },
  // B
  { bass: 'F2', chord: ['A4', 'C5', 'E5'], melody: [['A5', 1.5], ['C6', 0.5], ['E6', 2]] },
  { bass: 'G2', chord: ['B4', 'D5', 'E5'], melody: [['D6', 1], ['B5', 1], ['G5', 2]] },
  { bass: 'E3', chord: ['G4', 'B4', 'D5'], melody: [['B5', 1.5], ['A5', 0.5], ['G5', 1], ['E5', 1]] },
  { bass: 'A2', chord: ['G4', 'C5', 'E5'], melody: [['A5', 3], ['-', 1]] },
  { bass: 'D3', chord: ['F4', 'A4', 'E5'], melody: [['F5', 1], ['A5', 1], ['E6', 1], ['D6', 1]] },
  { bass: 'G2', chord: ['F4', 'C5', 'D5'], melody: [['C6', 2], ['B5', 1], ['D5', 1]] },
  { bass: 'C3', chord: ['E4', 'B4', 'D5'], melody: [['E5', 2], ['G5', 1], ['D6', 1]] },
  { bass: 'C3', chord: ['E4', 'G4', 'D5'], melody: [['C6', 4]] },
];

/** Piano arpeggio pattern over one bar, in eighths: indexes into [bass, ...chord, bass+octave]. */
export const ARPEGGIO = [0, 2, 3, 1, 4, 3, 2, 1];

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function freq(name: string): number {
  const m = /^([A-G]#?)(\d)$/.exec(name);
  if (!m) return 0;
  const i = NAMES.indexOf(m[1]);
  return 440 * Math.pow(2, Number(m[2]) - 4 + (i - 9) / 12);
}

/** Ascending celesta notes for the circle gesture (one per eighth of the circle). */
export const CIRCLE_NOTES = ['C6', 'D6', 'E6', 'G6', 'A6', 'C7', 'D7', 'E7'];
export const PENTA = ['C6', 'D6', 'E6', 'G6', 'A6', 'C7', 'E6', 'G6'];
