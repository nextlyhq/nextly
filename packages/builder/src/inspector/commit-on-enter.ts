/**
 * Committing a single-line field with Enter, without submitting what contains it.
 *
 * One policy rather than a copy per field. Every builder panel that edits a
 * value in place mounts inside the entry form, where an unprevented Enter
 * submits it — saving or publishing the entry when the author only meant to
 * finish typing. Two fields deciding that separately is two chances to omit the
 * `preventDefault`, and the omission is invisible until the form is what moves.
 *
 * @module commit-on-enter
 */
import type * as React from "react";

/**
 * Whether a key belongs to an input method composing text, whose Enter picks
 * a word rather than ending anything: `isComposing`, or the keyCode 229 Safari
 * sends for the Enter that confirms a candidate without marking it composing.
 */
export function composingKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/**
 * Whether this key event was the commit, having performed it. An Enter an
 * input method is composing with is not one.
 *
 * Returns a boolean rather than swallowing the event, because callers have
 * their own keys to handle afterwards — a stepper reads the arrows, a rename
 * reads Escape — and a handler that could not tell whether the commit ran would
 * have to re-test the key it was just given.
 */
export function commitOnEnter(
  event: React.KeyboardEvent,
  commit: () => void
): boolean {
  if (event.key !== "Enter") return false;
  // The Enter that confirms an input method's candidate belongs to the IME:
  // committing on it would write the characters still being composed.
  if (composingKey(event.nativeEvent)) return false;
  event.preventDefault();
  commit();
  return true;
}
