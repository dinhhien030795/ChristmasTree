import type { AudioManager } from '../audio/AudioManager';
import type { ClipSource } from './Narrator';
import first1 from '../assets/voice/first-1.mp3';
import first2 from '../assets/voice/first-2.mp3';
import first3 from '../assets/voice/first-3.mp3';
import first4 from '../assets/voice/first-4.mp3';
import final1 from '../assets/voice/final-1.mp3';
import final2 from '../assets/voice/final-2.mp3';
import final3 from '../assets/voice/final-3.mp3';
import final4 from '../assets/voice/final-4.mp3';
import final5 from '../assets/voice/final-5.mp3';

/**
 * Santa's recorded lines, keyed by the exact text on screen. They are made ahead of time by
 * scripts/santa-voice/generate.py (an open-source model run offline), so nothing is sent anywhere
 * while the page runs. Change a riddle line -> run the script again; a line without a clip falls
 * back to the browser's voice.
 */
export const SANTA_CLIPS: Readonly<Record<string, string>> = {
  'I wear a crown, but I am no king.': first1,
  'I fly through the night without a wing.': first2,
  'I work one night a year, when the sleigh bells ring.': first3,
  'Who could I be?': first4,
  'I’m not dressed in red, nor wrapped in gold,': final1,
  'I’m a little white secret waiting to unfold.': final2,
  'Four equal sides, a tiny square,': final3,
  'A lovely surprise is waiting there.': final4,
  'Find me, and Christmas magic becomes real.': final5,
};

export function santaClips(audio: AudioManager): ClipSource {
  return {
    play(text, onEnd) {
      const url = SANTA_CLIPS[text];
      return url ? audio.playClip(url, onEnd) : null;
    },
  };
}
