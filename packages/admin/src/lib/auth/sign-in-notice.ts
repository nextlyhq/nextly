/**
 * What the sign-in page has to say to a person who was just signed out for a
 * reason of their own, such as their password being changed: kept from the
 * moment the reason is known, and said once by whichever sign-in page the
 * browser draws next.
 *
 * Kept in the tab's session storage, since the sign-in page is often a new
 * page: any request the server refuses opens it, and nothing of this one is
 * left then. It holds a sentence and nothing of the person.
 *
 * @module lib/auth/sign-in-notice
 */

/**
 * Not spelled as the admin's other keys are (`nextly:`): those are cleared
 * when a person is forgotten, which is what happens between this being kept
 * and being said.
 */
const NOTICE_KEY = "admin-sign-in-notice";

/**
 * How long it may wait. The sign-in page follows within seconds; one drawn
 * long after is another visit, which has nothing to do with it.
 */
const NOTICE_WAITS_MS = 5 * 60_000;

/** Where session storage is refused: said still, where no new page is opened. */
let heldHere: string | null = null;

/** Keep `text` for the next sign-in page to say. */
export function keepSignInNotice(text: string): void {
  heldHere = JSON.stringify({ text, at: Date.now() });
  try {
    window.sessionStorage.setItem(NOTICE_KEY, heldHere);
  } catch {
    // Refused (a private window, a full quota): held in memory above.
  }
}

/** What the sign-in page has to say, taken so it is said once; null for nothing. */
export function takeSignInNotice(): string | null {
  let kept = heldHere;
  heldHere = null;
  try {
    kept = window.sessionStorage.getItem(NOTICE_KEY) ?? kept;
    window.sessionStorage.removeItem(NOTICE_KEY);
  } catch {
    // Refused: only what this page held.
  }
  if (kept === null) return null;
  try {
    const { text, at } = JSON.parse(kept) as { text?: unknown; at?: unknown };
    const age = typeof at === "number" ? Date.now() - at : -1;
    return typeof text === "string" && age >= 0 && age < NOTICE_WAITS_MS
      ? text
      : null;
  } catch {
    return null;
  }
}
