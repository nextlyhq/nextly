/**
 * Text the same as another, read as a person would: spaces and case aside.
 */

/** Text the same as another, read as a person would: spaces and case aside. */
export function same(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  const tidy = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
  return tidy(a) === tidy(b);
}
