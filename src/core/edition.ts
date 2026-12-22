/**
 * Two stories are built from this code base:
 *  - classic: greeting -> gift -> Santa's surprise
 *  - family:  the snow gathers into the family photo, then the greeting; no gift and no surprise
 * Chosen at build time (`npm run build:family`), so each build drops the UI of the other.
 */
export type Edition = 'classic' | 'family';
export const EDITION: Edition = import.meta.env.MODE === 'family' ? 'family' : 'classic';
export const IS_FAMILY = import.meta.env.MODE === 'family';
