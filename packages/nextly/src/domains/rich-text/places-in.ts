/**
 * Finds one sequence in another in time that grows with their lengths alone, whatever is in them:
 * a text of one letter, repeated, and a long part of it is found as fast as any other. The search
 * is the one of Knuth, Morris and Pratt.
 *
 * @module domains/rich-text/places-in
 */

/** For each length of a start of `wanted`, the longest shorter start that it also ends with. */
function restarts(wanted: ArrayLike<unknown>): Int32Array {
  const table = new Int32Array(wanted.length + 1);
  let matched = 0;
  for (let i = 1; i < wanted.length; i += 1) {
    while (matched > 0 && wanted[i] !== wanted[matched]) {
      matched = table[matched];
    }
    if (wanted[i] === wanted[matched]) matched += 1;
    table[i + 1] = matched;
  }
  return table;
}

/** Where `wanted` stands in `within`, those that overlap included: the first `most`, from a place on. */
export function placesIn<T>(
  within: ArrayLike<T>,
  wanted: ArrayLike<T>,
  { from = 0, most = Infinity }: { from?: number; most?: number } = {}
): number[] {
  const places: number[] = [];
  const size = wanted.length;
  if (size === 0 || within.length - from < size) return places;
  const table = restarts(wanted);
  let matched = 0;
  for (let i = from; i < within.length && places.length < most; i += 1) {
    while (matched > 0 && within[i] !== wanted[matched]) {
      matched = table[matched];
    }
    if (within[i] === wanted[matched]) matched += 1;
    if (matched === size) {
      places.push(i - size + 1);
      matched = table[matched];
    }
  }
  return places;
}

/** The characters of a text as numbers, which are compared faster. */
export function codesOf(text: string): Uint16Array {
  const codes = new Uint16Array(text.length);
  for (let i = 0; i < text.length; i += 1) codes[i] = text.charCodeAt(i);
  return codes;
}
