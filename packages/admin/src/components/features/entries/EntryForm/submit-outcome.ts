/**
 * What one submission of a document form came to.
 *
 * The entry and Single editors used to resolve every submission alike, success
 * or not: errors went to a toast and the field messages, and the caller learned
 * nothing. A caller that has to act on the result — "save, then open the
 * builder", or a document action reporting back to the plugin that started it —
 * needs the outcome itself, so the one gate every submission passes through
 * resolves to this instead. The toasts and field messages are unchanged; this
 * is what the caller hears as well.
 *
 * @module components/features/entries/EntryForm/submit-outcome
 */
import { apiErrorMessage } from "@admin/lib/api/parseApiError";

/** Why a submission stored nothing. */
export type SubmitRefusal =
  /** The form's own validation refused it, before any request. */
  | "invalid"
  /** Writes are held: a colleague holds the document, or a past version is on screen. */
  | "refused"
  /** The request was made and the server, or the network, refused it. */
  | "failed"
  /** Another submission was still in flight. */
  | "busy";

export type SubmitOutcome =
  | { ok: true; item: { id: string } }
  | { ok: false; reason: SubmitRefusal; message: string };

/** A submission refused before it reached validation or the server. */
export const submitBusy: SubmitOutcome = {
  ok: false,
  reason: "busy",
  message:
    "A save is already in progress. Wait for it to finish, then try again.",
};

export const submitHeld: SubmitOutcome = {
  ok: false,
  reason: "refused",
  message:
    "This document can't be saved right now: someone else is editing it, or a past version is on screen.",
};

/** What a write refused after the editor moved says, wherever it stopped. */
export const MOVED_MESSAGE =
  "You moved to another language or document before this was saved; nothing was stored.";

/**
 * A submission refused because the editor moved to another document or
 * language after it started: the form now holds that one's values, which
 * would be written into the one the submission is for.
 */
export const submitMoved: SubmitOutcome = {
  ok: false,
  reason: "refused",
  message: MOVED_MESSAGE,
};

/**
 * A submission abandoned because the form started again from a newer copy of
 * the document while it was being checked: nothing was written, and what is
 * on screen now is that copy.
 */
export const submitRestarted: SubmitOutcome = {
  ok: false,
  reason: "refused",
  message:
    "This document changed while it was being checked, so nothing was stored. Look it over and save again.",
};

export const submitInvalid: SubmitOutcome = {
  ok: false,
  reason: "invalid",
  message: "Some fields need attention before this can be saved.",
};

/**
 * What a request with no answer says beside "Not saved" or "Not published".
 * Not that nothing was stored: the request may have arrived and its answer
 * been lost, and nothing here can tell.
 */
export const SERVER_UNREACHED =
  "The server couldn't be reached. Check your connection, then try again.";

/**
 * What `fetch` rejects with in each browser when a request gets no answer
 * (refused, dropped, or the browser offline): read from each by making such
 * requests, with Chromium 156, Firefox 157 and WebKit 27.2.
 */
const NO_ANSWER: ReadonlySet<string> = new Set([
  // Chromium: Chrome, Edge.
  "Failed to fetch",
  // Firefox.
  "NetworkError when attempting to fetch resource.",
  // WebKit: Safari, and every browser on an iPhone.
  "Load failed",
]);

/**
 * Whether a request got no answer at all. Told by the browser's whole
 * message: a mistake in code throws a `TypeError` too, and may well say
 * "fetch" in it.
 */
function gotNoAnswer(error: unknown): boolean {
  return error instanceof TypeError && NO_ANSWER.has(error.message);
}

/**
 * Why a save or publish failed, in words for the notice: that the server was
 * never reached, the server's own reason, or `fallback` where there is none.
 * For every request on the way to a store, not the store's own alone: the
 * checks made before a publish meet a lost connection first.
 */
export function failureWords(error: unknown, fallback: string): string {
  return gotNoAnswer(error)
    ? SERVER_UNREACHED
    : apiErrorMessage(error, fallback);
}

/** A request the server refused, in its words, or one it never answered. */
export function submitFailed(error: unknown): SubmitOutcome {
  return {
    ok: false,
    reason: "failed",
    message: failureWords(error, "The document couldn't be saved."),
  };
}

/**
 * What one delete came to: the document is gone, or why it is not. A caller
 * that acts on a delete (a plugin view that leaves the document) has to hear
 * the answer the request gave, not that the request was started.
 */
export type DeleteOutcome =
  | { ok: true }
  | { ok: false; reason: SubmitRefusal; message: string };

export const deleteHeld: DeleteOutcome = {
  ok: false,
  reason: "refused",
  message:
    "This document can't be deleted right now: someone else is editing it, or a past version is on screen.",
};

/** A delete the server or the network refused, in the words the toast uses. */
export function deleteFailed(error: unknown): DeleteOutcome {
  return {
    ok: false,
    reason: "failed",
    message: apiErrorMessage(error, "The document couldn't be deleted."),
  };
}
