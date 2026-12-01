// SPDX-License-Identifier: MIT
import { finite, nonnegative, positive, unit } from './scalars.ts';
import { fields, vector, type Vec2 } from './visual.ts';

export interface TypographySpec {
  position_px: readonly [Vec2, Vec2];
  wght: Vec2;
  letter_spacing_px: Vec2;
  line_height: Vec2;
  reveal: Vec2;
  stroke_length_px: number;
  word_windows: readonly { start_s: number; end_s: number }[];
}

/** t is absolute project time. p controls independent, continuously interpolated axes.
 * The CSS consumer sets left/top in integer pixels and applies clip_path to the text box.
 */
export function typographyAt(t: number, p: number, spec: TypographySpec) {
  nonnegative(t, 'time');
  unit(p);
  fields(spec, 'position_px wght letter_spacing_px line_height reveal stroke_length_px word_windows');
  if (!Array.isArray(spec.position_px) || spec.position_px.length !== 2) throw new TypeError('Invalid position_px');
  const [from, to] = spec.position_px;
  vector(from, 2, 'from position');
  vector(to, 2, 'to position');
  for (const key of ['wght', 'letter_spacing_px', 'line_height', 'reveal'] as const) vector(spec[key], 2, key);
  if (spec.wght.some(value => value < 1 || value > 1000)) throw new RangeError('wght must be in [1, 1000]');
  for (const height of spec.line_height) positive(height, 'line_height');
  for (const reveal of spec.reveal) unit(reveal, 'reveal');
  const length = nonnegative(spec.stroke_length_px, 'stroke_length_px');

  if (!Array.isArray(spec.word_windows)) throw new TypeError('Expected word_windows array');
  const active_words: number[] = [];
  for (const [i, word] of spec.word_windows.entries()) {
    fields(word, 'start_s end_s');
    nonnegative(word.start_s, 'start_s');
    if (finite(word.end_s, 'end_s') <= word.start_s) throw new RangeError('Expected end_s > start_s');
    if (word.start_s <= t && t < word.end_s) active_words.push(i);
  }

  const lerp = (a: number, b: number) => (1-p)*a + p*b;
  return {
    left_px: Math.round(lerp(from[0], to[0])), top_px: Math.round(lerp(from[1], to[1])),
    wght: lerp(...spec.wght), letter_spacing_px: lerp(...spec.letter_spacing_px),
    line_height: lerp(...spec.line_height), clip_path: `inset(0 ${100*(1-lerp(...spec.reveal))}% 0 0)`,
    stroke_dasharray: length, stroke_dashoffset: length*(1-p), active_words,
  };
}
