/**
 * The forms plugin's script for hidden fields filled from the page, served
 * in the plugin's one page module after the bot check, uploads and choices.
 *
 * A hidden field set to be filled from the page carries where from
 * (`data-forms-prefill`: `query` with `data-forms-prefill-param`, `path`,
 * `title`, `url` or `referrer`). Each is filled as its form is sent, so the
 * value is the page's as it is then; and once the module runs, for a script
 * of the site's own reading it sooner (a framework hydrating the form may
 * clear that early fill, which the send's fill restores). A
 * source that gives nothing leaves the field empty, and the server sends the
 * field's own value instead; so does a page with no script.
 *
 * @module form-provider/prefill-script
 */
import { PREFILL_MOST_CHARACTERS } from "../config/hidden-prefill";

/** The module part. Plain browser JavaScript, written once. */
export const PREFILL_SCRIPT: string = `
// What has been readied, kept here rather than marked on the page, as the
// choices' part keeps its own.
const prefillReady = new WeakSet();
// The value a field's source gives on this page now; "" for none.
function prefillValue(input) {
  switch (input.dataset.formsPrefill) {
    case "query": {
      const param = input.dataset.formsPrefillParam;
      return param ? new URLSearchParams(location.search).get(param) || "" : "";
    }
    case "path":
      return location.pathname;
    case "title":
      return document.title;
    case "url":
      // The fragment is the page's own place on it, never sent anywhere.
      return location.origin + location.pathname + location.search;
    case "referrer":
      return document.referrer;
    default:
      return "";
  }
}
// Kept to the most a filled value holds, cut between whole characters, as
// the server cuts it.
function prefill(input) {
  input.value = Array.from(prefillValue(input)).slice(0, ${PREFILL_MOST_CHARACTERS}).join("");
}
function readyPrefills() {
  for (const input of document.querySelectorAll("input[data-forms-prefill]")) {
    if (prefillReady.has(input)) continue;
    prefillReady.add(input);
    prefill(input);
    // Again as the form is sent, before anything reads its answers.
    input.form?.addEventListener("submit", () => prefill(input), true);
  }
}
readyPrefills();
new MutationObserver(readyPrefills).observe(document.documentElement, { childList: true, subtree: true });
`;
