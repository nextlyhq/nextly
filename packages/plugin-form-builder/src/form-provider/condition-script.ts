/**
 * The forms plugin's script for a form's conditional fields on a page
 * builder page, served last in the plugin's one page module:
 *
 * - **Shown or hidden as the visitor answers.** A conditional field carries
 *   its stored condition (`data-forms-condition`) and the kind of answer
 *   each field it reads gives (`data-forms-answer-types`). The script reads
 *   the form's answers as the server reads a post of them, and asks the
 *   server's own rules (`CONDITION_RULES`, carried into the module as they
 *   are written) which fields they hide. A hidden field is hidden whole:
 *   its label, control, help and error slot.
 * - **Required while it shows.** A required conditional field
 *   (`data-forms-required`, the words a group of checkboxes is refused
 *   with) holds the send while it shows and is empty, the browser saying
 *   why in its own words, as for any required field, and its label gains
 *   the star. Hidden, it asks for nothing.
 * - **A hidden field never holds the send.** Its refusal is cleared, a
 *   text it holds that the browser would refuse (an email it can't read) is
 *   set aside while it is hidden and put back if it shows again, and its
 *   files, still uploading or failed, are passed over by the uploads' part
 *   (`uploadsOutOfSight`, which that part declares).
 * - **A hidden field's answer is not sent.** Each send made from the
 *   form's answers leaves it out, files and "Other" words too (the
 *   `formdata` event), and sends it again once the field shows. The server
 *   checks only the fields that show, but keeps whatever it is sent, so a
 *   consent ticked or a file attached before the field was hidden would
 *   otherwise be kept though the visitor could no longer take it back.
 *
 * As the choices' part does, it never changes what the framework drew: it
 * shows and hides through a style sheet the document adopts, and refuses
 * through the controls' own validity.
 *
 * Without JavaScript every field shows, none of them asks for an answer in
 * the browser, and the server alone judges which apply, refusing an empty
 * required field only where its condition shows it.
 *
 * @module form-provider/condition-script
 */
import {
  CONDITION_RULES,
  fieldsHiddenByCondition,
} from "../utils/evaluate-conditions";
import { OTHER_VALUE } from "../utils/other-choice";

/**
 * The server's own condition rules, as one expression the module runs:
 * each function as it is written, under the name it has here (a bundler
 * may rename them, and their calls to each other follow), the whole kept
 * in its own scope so nothing else in the module meets those names.
 */
const RULES = `(() => {
// A bundler keeping function names (esbuild's \`keepNames\`) names inner
// functions through a helper of its own, which the page lacks.
const __name = target => target;
${CONDITION_RULES.map(rule => `const ${rule.name} = ${String(rule)};`).join("\n")}
return ${fieldsHiddenByCondition.name};
})()`;

/**
 * A text answer as the server keeps it before judging a condition on it:
 * its markup removed and its spaces collapsed and trimmed, as nextly's
 * `stripHtmlTags` does for the plugin's text fields (`prepareSubmission`).
 * Carried into the module as written. The page can't load nextly's own,
 * which reads a helper of its module, so this one is kept to it by a test
 * over its cases (`condition-script.test.ts`).
 */
export function conditionText(input: string): string {
  /** Whether this character would make the `<` before it open a tag. */
  const opensTag = (character: string | undefined): boolean =>
    character !== undefined &&
    (character === "/" ||
      character === "!" ||
      character === "?" ||
      (character >= "a" && character <= "z") ||
      (character >= "A" && character <= "Z"));
  const kept: string[] = [];
  for (let at = 0; at < input.length; at += 1) {
    const character = input[at] ?? "";
    if (character === "<" && opensTag(input[at + 1])) {
      const close = input.indexOf(">", at + 1);
      at = close === -1 ? input.length : close;
      continue;
    }
    while (
      kept.length > 0 &&
      kept[kept.length - 1] === "<" &&
      opensTag(character)
    ) {
      kept.pop();
    }
    kept.push(character);
  }
  return kept.join("").replace(/\s+/g, " ").trim();
}

/** The module part. Plain browser JavaScript, its rules the server's own. */
export const CONDITION_SCRIPT: string = `
{
// Which of a form's fields its conditions hide: the server's own function.
const conditionsHidden = ${RULES};
// A text answer as the server keeps it: no markup, its spaces collapsed.
const conditionText = ${String(conditionText)};
// The forms readied, kept here rather than marked on the page, as the
// choices' part keeps its own; each is judged again as it is answered.
const conditionForms = new Set();
// A text set aside while its field is hidden, put back when it shows.
const conditionKept = new WeakMap();
// The rules each form shows and hides by, in one sheet the document adopts.
const conditionRules = new Map();
// The names of the fields each form hides now, whose answers its sends
// leave out; and whether the script is reading a form's answers itself.
const conditionHiddenNames = new Map();
let conditionReading = false;
let conditionSheet;
// A page that can't adopt the script's own style sheet can't hide a field,
// so judges none: every field shows and asks for nothing, as with no script.
const conditionsStyled =
  typeof CSSStyleSheet !== "undefined" &&
  "adoptedStyleSheets" in document &&
  typeof CSSStyleSheet.prototype.replaceSync === "function";
function conditionStyle() {
  if (!conditionSheet) {
    conditionSheet = new CSSStyleSheet();
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, conditionSheet];
  }
  conditionSheet.replaceSync([...conditionRules.values()].flat().join("\\n"));
}
function conditionJson(text, fallback) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" ? value : fallback;
  } catch {
    return fallback;
  }
}
// One conditional field: the control carrying its data (a group's
// fieldset), its name and condition, and its error slot, a direct child of
// the element that holds the whole field. Its name is the description's,
// which stays: a file input is named nothing while its files are listed.
function conditionField(element) {
  const group = element.tagName === "FIELDSET";
  const name = element.dataset.formsName || (group ? element.querySelector("input[name]")?.name : element.getAttribute("name"));
  const logic = conditionJson(element.dataset.formsCondition, undefined);
  const slotId = (element.getAttribute("aria-describedby") || "").split(/\\s+/).find(id => id.endsWith("-error"));
  if (!name || !logic || !slotId) return undefined;
  const types = conditionJson(element.dataset.formsAnswerTypes || "{}", {});
  return { element, group, name, logic, slotId, types };
}
// A field's posted values, as the server reads them: empty ones left out,
// a file by its name, and "Other" folded into what was typed in its box.
function conditionValues(posted, name) {
  const sent = posted.getAll(name)
    .map(value => (typeof value === "string" ? value : value.name))
    .filter(value => value !== "");
  if (!posted.has(name + ":other")) return sent;
  const text = posted.getAll(name + ":other").at(-1);
  const typed = typeof text === "string" ? text.trim() : "";
  if (sent.includes(${JSON.stringify(OTHER_VALUE)})) {
    return typed === "" ? sent : sent.map(pick => (pick === ${JSON.stringify(OTHER_VALUE)} ? typed : pick));
  }
  if (sent.length === 0 && typed !== "") return [typed];
  return sent;
}
// A field's answer as the server keeps it for its conditions
// (\`transformFormData\`), by the kind of answer it gives.
function conditionAnswer(type, values) {
  if (values.length === 0) return undefined;
  const last = values[values.length - 1];
  switch (type.kind) {
    case "number": {
      const number = parseFloat(last);
      return Number.isNaN(number) ? last : number;
    }
    case "checkbox":
      // A ticked box, whatever it sends, as the server reads one: "on".
      return true;
    case "consent":
      return { agreed: true, text: type.text };
    case "many":
    case "files":
      return values;
    case "text":
      return conditionText(last);
    default:
      return last;
  }
}
function conditionBlank(value) {
  return value === undefined || value === "" || (Array.isArray(value) && value.length === 0);
}
// The control the field's refusal is set on, where the browser says it.
function conditionCarrier(field) {
  return field.group ? field.element.querySelector('input[type="checkbox"], input[type="radio"]') : field.element;
}
// The words the browser refuses an empty required control of this kind
// with, so a visitor reads one voice; the field's own where it has none.
function conditionWords(field, carrier) {
  const own = field.element.dataset.formsRequired || "";
  if (field.group && carrier.type === "checkbox") return own;
  const probe = document.createElement(carrier.tagName === "INPUT" ? "input" : carrier.tagName.toLowerCase());
  if (carrier.tagName === "INPUT") probe.type = carrier.type;
  probe.required = true;
  return probe.validationMessage || own;
}
// The controls inside the element that holds the whole field.
function conditionControls(field) {
  const holder = document.getElementById(field.slotId)?.parentElement;
  return holder ? [...holder.querySelectorAll("input, select, textarea")] : [field.element];
}
// A text the browser would refuse in a hidden field, set aside so it can't
// hold the send (a hidden control the browser can't focus would); put back
// when the field shows.
function conditionHide(field) {
  // Its files, uploading or failed, hold no send while it is hidden.
  if (field.element.type === "file") uploadsOutOfSight.add(field.element);
  for (const control of conditionControls(field)) {
    if (typeof control.setCustomValidity === "function") control.setCustomValidity("");
    const text = control.tagName === "TEXTAREA" || (control.tagName === "INPUT" && !/^(checkbox|radio|file|hidden)$/.test(control.type));
    if (text && control.validity && !control.validity.valid && !conditionKept.has(control)) {
      conditionKept.set(control, control.value);
      control.value = "";
    }
  }
}
// Whether a text was put back, which the fields reading it must then see.
function conditionShow(field) {
  uploadsOutOfSight.delete(field.element);
  let restored = false;
  for (const control of conditionControls(field)) {
    if (!conditionKept.has(control)) continue;
    if (control.value === "") {
      control.value = conditionKept.get(control);
      restored = true;
    }
    conditionKept.delete(control);
  }
  return restored;
}
// Whether a file field's files are listed by the uploads' part: picked,
// they are its answer even before their upload ends, which holds the send.
function conditionFilesListed(field) {
  const list = field.element.nextElementSibling;
  return field.element.type === "file" && !!list && list.matches(".nx-forms-files") && list.children.length > 0;
}
// The field's holder, named by its error slot: nothing on the page changes.
function conditionHolder(field) {
  return ":has(> [id=" + JSON.stringify(field.slotId) + "])";
}
// The names of the fields a field's condition reads, a path by its first part.
function conditionReads(field) {
  return (Array.isArray(field.logic.conditions) ? field.logic.conditions : [])
    .map(condition => String(condition && condition.field).split(".")[0]);
}
// Whether a field's condition reads, directly or through others, its own
// field: a loop, which no order settles. The server judges a loop from the
// answers it is sent, so the page can't say which of its fields shows.
function conditionInLoop(field, byName) {
  const seen = new Set();
  const pending = conditionReads(field);
  while (pending.length > 0) {
    const name = pending.pop();
    if (name === field.name) return true;
    if (seen.has(name)) continue;
    seen.add(name);
    const read = byName.get(name);
    if (read) pending.push(...conditionReads(read));
  }
  return false;
}
// The fields left to the server: the field shows and asks for nothing, and
// its answer is sent, as without a script. One whose condition reads an
// answer the page never has (a hidden field's stored value), one in a loop
// of conditions, and one whose condition reads such a field, directly or
// through others: the page can't know whether that one shows, so whether its
// answer counts.
function conditionServerOnly(fields) {
  const byName = new Map(fields.map(field => [field.name, field]));
  const left = new Set(
    fields
      .filter(field => Object.values(field.types).some(type => type && type.kind === "stored") || conditionInLoop(field, byName))
      .map(field => field.name)
  );
  for (let grew = true; grew; ) {
    grew = false;
    for (const field of fields) {
      if (left.has(field.name)) continue;
      if (conditionReads(field).some(name => left.has(name))) {
        left.add(field.name);
        grew = true;
      }
    }
  }
  return left;
}
function judgeConditions(form) {
  // Judged again while a pass puts a set-aside text back: the fields reading
  // it are judged on what the visitor sees. Each text is put back once.
  for (let pass = 0; pass < 8 && judgeConditionsOnce(form); pass += 1);
}
// One judging of the form; whether it put a set-aside text back.
function judgeConditionsOnce(form) {
  if (!form.isConnected) {
    conditionForms.delete(form);
    conditionRules.delete(form);
    conditionHiddenNames.delete(form);
    // Its rules go with it: a form drawn in its place may give its fields
    // the same ids, which those rules would hide.
    conditionStyle();
    return false;
  }
  const fields = [...form.querySelectorAll("[data-forms-condition]")].map(conditionField).filter(Boolean);
  const left = conditionServerOnly(fields);
  const judged = fields.filter(field => !left.has(field.name));
  // The hidden fields filled from the page, filled again first (the fills'
  // part's \`prefill\`): a send fills them as it goes, so its answers are the
  // page's as it is now.
  for (const input of form.querySelectorAll("input[data-forms-prefill]")) prefill(input);
  conditionReading = true;
  let posted;
  try {
    posted = new FormData(form);
  } finally {
    conditionReading = false;
  }
  const answers = {};
  const types = Object.assign({}, ...judged.map(field => field.types));
  for (const [name, type] of Object.entries(types)) {
    const answer = conditionAnswer(type || {}, conditionValues(posted, name));
    if (answer !== undefined) answers[name] = answer;
  }
  let hidden;
  try {
    hidden = conditionsHidden(judged.map(field => ({ name: field.name, conditionalLogic: field.logic })), answers);
  } catch {
    hidden = new Set();
  }
  const rules = [];
  let restored = false;
  for (const field of judged) {
    const holder = conditionHolder(field);
    if (hidden.has(field.name)) {
      rules.push(holder + "{display:none!important}");
      conditionHide(field);
      continue;
    }
    if (conditionShow(field)) restored = true;
    if (field.element.dataset.formsRequired === undefined) continue;
    const carrier = conditionCarrier(field);
    if (!carrier) continue;
    const empty = conditionBlank(answers[field.name]) && !conditionFilesListed(field);
    carrier.setCustomValidity(empty ? conditionWords(field, carrier) : "");
    // The star the page draws beside a required field's label, unread by a
    // screen reader, which is told the field is required instead.
    const said = field.element.dataset.formsRequiredSaid || "";
    rules.push(
      holder + " > " + (field.group ? "legend" : "label") + "::after" +
        '{content:" *";content:" *" / ' + JSON.stringify(said === "" ? "" : " (" + said + ")") + "}"
    );
  }
  conditionRules.set(form, rules);
  conditionHiddenNames.set(form, new Set(judged.filter(field => hidden.has(field.name)).map(field => field.name)));
  conditionStyle();
  return restored;
}
function readyConditions() {
  if (!conditionsStyled) return;
  for (const element of document.querySelectorAll("[data-forms-condition]")) {
    const form = element.form || element.closest("form");
    if (!form || conditionForms.has(form)) continue;
    // A form drawn from an older description (a page cached before this
    // script judged conditions) doesn't say how to read its answers: it is
    // judged by none, every field shown and the server asking, as with no
    // script.
    const conditional = [...form.querySelectorAll("[data-forms-condition]")];
    if (conditional.some(each => each.dataset.formsAnswerTypes === undefined)) continue;
    conditionForms.add(form);
    const judge = () => judgeConditions(form);
    // A hidden field's answer is left out of every send made from the
    // form's answers (a plain post, or a page's own read of them), its
    // files and an "Other" box's words too: the visitor can't take back
    // what they can't see. Nothing on the page is cleared, so it is sent
    // again once the field shows.
    form.addEventListener("formdata", event => {
      if (conditionReading) return;
      for (const name of conditionHiddenNames.get(form) || []) {
        event.formData.delete(name);
        event.formData.delete(name + ":other");
      }
    });
    form.addEventListener("input", judge);
    form.addEventListener("change", judge);
    // A reset puts the answers back after its event: judged once it has.
    // A text set aside for a hidden field goes with the answers a reset
    // clears, unless something stopped the reset.
    form.addEventListener("reset", event => {
      setTimeout(() => {
        if (!event.defaultPrevented) {
          for (const control of form.querySelectorAll("input, textarea")) conditionKept.delete(control);
        }
        judge();
      }, 0);
    });
  }
  // Judged again as the page changes: a framework drawing a form again, or
  // a file's upload ending, changes its answers without an input event.
  for (const form of [...conditionForms]) judgeConditions(form);
}
// Judged on an upload's answer before the send it held is made again: the
// page's observer would see that answer only after the send.
uploadsBeforeSend.push(form => {
  if (conditionForms.has(form)) judgeConditions(form);
});
readyConditions();
new MutationObserver(readyConditions).observe(document.documentElement, { childList: true, subtree: true });
}
`;
