/**
 * Whether a key press belongs to a word being composed (Japanese, Chinese,
 * Korean and others): its Enter accepts the word, and must neither submit a
 * form nor be taken from the keyboard. Browsers say so with `isComposing`;
 * some report the key as code 229 instead, with the flag unset.
 *
 * Takes the native event: React's own carries no `isComposing`.
 */
export function isComposingKey(
  event: Pick<KeyboardEvent, "isComposing" | "keyCode">
): boolean {
  return event.isComposing || event.keyCode === 229;
}
