/**
 * The forms plugin's script for a form's choices on a page builder page,
 * served in the plugin's one page module after the bot check and uploads:
 *
 * - **The number of picks.** A set of checkboxes asking for a number of
 *   picks (`data-forms-picks-min`, `-max` and `-message` on its fieldset)
 *   holds the send until the count fits, the browser saying why in the
 *   rule's own words, in the page's language. Its server checks the same.
 * - **A new order for each visitor.** A list the form shuffles
 *   (`[data-nx-shuffle]`, drawn by the Form block) is put in a new order,
 *   "Other" kept last and each choice kept in place
 *   (`[data-nx-choice-kept]`) at the place it is stored at, inside a shadow root of the script's own with manual
 *   slots: the choices the page drew are never moved, so the framework that
 *   drew them finds them as it left them, however early this runs. The
 *   order shown, the order Tab moves in and the order a screen reader reads
 *   are the slots' order. The block keeps such a list out of sight until
 *   then; a rule the document adopts from the script shows it.
 *
 * Without JavaScript the browser shows the choices in the order stored and
 * the server alone holds the count, saying why beside the field.
 *
 * @module form-provider/choice-script
 */

/** The module part. Plain browser JavaScript, written once. */
export const CHOICE_SCRIPT = `
// What has been readied, kept here rather than marked on the page: the page
// a framework drew must stay exactly as drawn until it has hydrated it.
const choicesReady = new WeakSet();
// The count a set of checkboxes asks for, held by the browser's own check:
// the first box carries the refusal, so the browser shows it there on send.
function readyPicks(fieldset) {
  choicesReady.add(fieldset);
  const min = Number(fieldset.dataset.formsPicksMin) || 0;
  const max = Number(fieldset.dataset.formsPicksMax) || Infinity;
  const message = fieldset.dataset.formsPicksMessage || "";
  function check() {
    const boxes = [...fieldset.querySelectorAll('input[type="checkbox"]')];
    if (boxes.length === 0) return;
    const picked = boxes.filter(box => box.checked).length;
    // None picked is the field's "required" to judge, as on the server.
    const outside = picked > 0 && (picked < min || picked > max);
    boxes[0].setCustomValidity(outside ? message : "");
  }
  fieldset.addEventListener("change", check);
  check();
}
// Shown once ordered: the block keeps the list out of sight until then. A
// rule of the script's own, adopted by the document rather than written into
// the page, names this list by its field's error slot and outranks the
// block's hiding rule, so nothing the framework drew is changed.
let revealSheet;
function revealOrdered(host) {
  const slotId = host.parentElement?.querySelector(":scope > [data-nx-form-error][id]")?.id;
  if (!slotId || typeof CSSStyleSheet === "undefined" || !("adoptedStyleSheets" in document)) return;
  if (!revealSheet) {
    revealSheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, revealSheet];
  }
  revealSheet.insertRule(
    "fieldset:has(> [id=" + JSON.stringify(slotId) + "]) > [data-nx-shuffle]{opacity:1;animation:none}",
    revealSheet.cssRules.length
  );
}
// A list's choices in a new order, "Other" last and each choice kept in place
// where it is stored, through slots the script owns. A browser without manual
// slots keeps the order stored.
function readyShuffle(host) {
  choicesReady.add(host);
  if (host.shadowRoot || typeof host.attachShadow !== "function") return;
  if (typeof HTMLSlotElement === "undefined" || typeof HTMLSlotElement.prototype.assign !== "function") return;
  let root;
  try {
    root = host.attachShadow({ mode: "open", slotAssignment: "manual" });
  } catch {
    return;
  }
  revealOrdered(host);
  let order = [];
  function place() {
    const children = [...host.children];
    const last = children.filter(child => child.hasAttribute("data-nx-choice-other"));
    const choices = children.filter(child => !last.includes(child));
    // A choice kept in place holds the place it is stored at; the rest move.
    const moving = choices.filter(child => !child.hasAttribute("data-nx-choice-kept"));
    // Kept: the order a visitor was shown, a choice drawn later added at its end.
    const shown = order.filter(child => moving.includes(child));
    const added = moving.filter(child => !shown.includes(child));
    for (let i = added.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [added[i], added[j]] = [added[j], added[i]];
    }
    order = shown.length === 0 ? added : [...shown, ...added];
    // The moving choices fill the places the kept ones leave, in turn.
    let next = 0;
    const placed = choices.map(child =>
      child.hasAttribute("data-nx-choice-kept") ? child : order[next++]
    );
    for (const slot of root.querySelectorAll("slot")) slot.remove();
    for (const child of [...placed, ...last]) {
      const slot = document.createElement("slot");
      root.append(slot);
      slot.assign(child);
    }
  }
  place();
  new MutationObserver(place).observe(host, { childList: true });
}
function readyChoices() {
  for (const fieldset of document.querySelectorAll("fieldset[data-forms-picks-message]")) {
    if (!choicesReady.has(fieldset)) readyPicks(fieldset);
  }
  for (const host of document.querySelectorAll("[data-nx-shuffle]")) {
    if (!choicesReady.has(host)) readyShuffle(host);
  }
}
readyChoices();
new MutationObserver(readyChoices).observe(document.documentElement, { childList: true, subtree: true });
`;
