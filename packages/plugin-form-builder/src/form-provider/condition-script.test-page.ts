/**
 * What the conditions' page tests share: a stored form described by the
 * plugin's provider, drawn as the Form block draws a description (the
 * plugin may not import the block, so `drawForm` draws the same markup),
 * and run with the module the plugin's route serves in a browser window of
 * its own (jsdom's), as a page loads it; and a send posted to the provider
 * as the page posts it, judged by the server's own checks, in the tests'
 * Node. A test file using it mocks `../handlers/submit-form` and calls
 * `afterEach(forgetPage)`.
 */
import { createRequire } from "node:module";

import type { FormFieldDescription } from "@nextlyhq/plugin-sdk/blocks";
import { vi } from "vitest";

import { prepareSubmission } from "../handlers/prepare-submission";
import { submitForm } from "../handlers/submit-form";
import { formBuilder } from "../plugin";
import type { AnyFormField } from "../types";
import { fieldsHiddenByCondition } from "../utils/condition-visibility";

import { botCheckScriptRoute } from "./bot-check-script";
import { formsProvider } from "./provider";

/** A page drawing a form, with the plugin's module run on it. */
export interface Page {
  readonly fields: readonly FormFieldDescription[];
  readonly script: unknown;
  /** The page as it was drawn, before the module ran. */
  readonly drawn: string;
  readonly form: HTMLFormElement;
  /** The names the page hides now. */
  readonly hidden: () => Set<string>;
  /** Whether the field named `name` has its star. */
  readonly starred: (name: string) => boolean;
  readonly control: (name: string) => HTMLInputElement;
  readonly choice: (name: string, value: string) => HTMLInputElement;
}

/** A stored form, as the forms collection keeps one. */
export interface StoredForm {
  id: string;
  name: string;
  slug: string;
  status: string;
  fields: readonly object[];
  settings: Record<string, unknown>;
}

/** A form whose fields are `fields`, as the forms collection stores one. */
export const formOf = (fields: readonly object[]): StoredForm => ({
  id: "f1",
  name: "Order",
  slug: "order",
  status: "published",
  fields,
  settings: { confirmationType: "message", successMessage: "Thanks" },
});

/** The plugin's provider over one stored form. */
function providerOf(row: StoredForm): ReturnType<typeof formsProvider> {
  const context = {
    self: {
      name: "@nextlyhq/plugin-form-builder",
      collections: {},
      singles: {},
    },
    services: {
      collections: {
        listEntries: vi.fn(() =>
          Promise.resolve({
            data: [row],
            pagination: { total: 1, limit: 1, offset: 0, hasMore: false },
          })
        ),
      },
      ownCollections: { count: vi.fn(() => Promise.resolve(0)) },
    },
    files: { storageOf: () => ({ local: false }) },
  };
  const { config } = formBuilder({});
  return formsProvider({ config, context: () => context as never });
}

/** The form's description, as a page builder page is handed it. */
export async function described(row: StoredForm): Promise<{
  fields: readonly FormFieldDescription[];
  script?: unknown;
}> {
  const result = await providerOf(row).describe("f1", {
    access: { as: "public" },
  });
  if (!("fields" in result)) throw new Error("the form was not described");
  return result;
}

/** Text for an HTML attribute. */
const attr = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** A field's `data-*` values, as the Form block draws a provider's. */
const dataOf = (field: FormFieldDescription) =>
  Object.entries(field.provider ?? {})
    .map(([key, value]) => ` data-${key}="${attr(value)}"`)
    .join("");

/** The label's required marks, as the Form block draws them. */
const marks = (field: FormFieldDescription) =>
  field.required === true
    ? '<span aria-hidden="true"> *</span><span class="spoken"> (required)</span>'
    : "";

/** What every drawn field shares: its id, its error slot, and its marks. */
interface Drawn {
  readonly id: string;
  /** The attributes every control of the field carries. */
  readonly required: string;
  readonly described: string;
  /** The empty error slot every field ends with. */
  readonly end: string;
}

/** The options a field starts on: its default, as a set. */
function pickedOf(field: FormFieldDescription): Set<string> {
  const value = field.defaultValue;
  if (typeof value === "string") return new Set([value]);
  return new Set(Array.isArray(value) ? value : []);
}

/** A choice group's "Other" choice and its box, or nothing. */
function drawOther(field: FormFieldDescription): string {
  const other = field.other;
  if (other === undefined) return "";
  return `<div data-nx-choice-other=""><label class="choice"><input type="${field.kind}" name="${field.name}" value="${other.value}">${other.label}</label><input type="text" name="${other.textName}" maxlength="${other.maxLength}"></div>`;
}

/** A radio list or a group of checkboxes: a fieldset of choices. */
function drawChoices(field: FormFieldDescription, at: Drawn): string {
  const picked = pickedOf(field);
  const native =
    field.kind === "radio" && field.required === true && !field.other
      ? " required"
      : "";
  const boxes = (field.options ?? [])
    .map(
      option =>
        `<label class="choice"><input type="${field.kind}" name="${field.name}" value="${attr(option.value)}"${picked.has(option.value) ? " checked" : ""}${native}>${option.label}</label>`
    )
    .join("");
  return `<fieldset class="field"${at.described}${dataOf(field)}><legend>${field.label}${marks(field)}</legend>${boxes}${drawOther(field)}${at.end}</fieldset>`;
}

/** A lone checkbox, its label beside it. */
function drawCheckbox(field: FormFieldDescription, at: Drawn): string {
  // Ticked where its default is, as the block draws it (`defaultChecked`).
  const ticked = field.defaultValue === true ? " checked" : "";
  return `<div class="field"><label class="choice" for="${at.id}"><input id="${at.id}" type="checkbox" name="${field.name}" value="yes"${ticked}${at.required}${at.described}${dataOf(field)}>${field.label}${marks(field)}</label>${at.end}</div>`;
}

/**
 * A dropdown, as the block draws one (`drawSelect`): on its default where it
 * has one; otherwise on its empty first choice, worded by its placeholder,
 * or, with none (`startEmpty: false`), on its first option.
 */
function drawSelect(field: FormFieldDescription, shared: string): string {
  const chosen = [...pickedOf(field)][0];
  const empty = field.startEmpty !== false;
  const words =
    field.placeholder === undefined || field.placeholder === ""
      ? "Choose…"
      : field.placeholder;
  const first = empty
    ? `<option value=""${chosen === undefined ? " selected" : ""}>${text(words)}</option>`
    : "";
  const options = (field.options ?? [])
    .map(
      option =>
        `<option value="${attr(option.value)}"${option.value === chosen ? " selected" : ""}>${text(option.label)}</option>`
    )
    .join("");
  return `<select ${shared}>${first}${options}</select>`;
}

/** Text for an element's content. */
function text(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** A text-like field's placeholder, where it has one. */
function placeholderOf(field: FormFieldDescription): string {
  return field.placeholder === undefined || field.placeholder === ""
    ? ""
    : ` placeholder="${attr(field.placeholder)}"`;
}

/** An input's limits, its number's step and a text-like default. */
function inputLimits(field: FormFieldDescription): string {
  return [
    placeholderOf(field),
    field.pattern === undefined ? "" : ` pattern="${attr(field.pattern)}"`,
    field.min === undefined ? "" : ` min="${field.min}"`,
    field.max === undefined ? "" : ` max="${field.max}"`,
    field.kind === "number" ? ' step="any"' : "",
    // A text-like field's default, as the block draws it (`textDefault`).
    typeof field.defaultValue === "string" && field.kind !== "file"
      ? ` value="${attr(field.defaultValue)}"`
      : "",
  ].join("");
}

/** A labelled field's control: a dropdown, a text area or an input. */
function drawControl(field: FormFieldDescription, at: Drawn): string {
  const shared = `id="${at.id}" name="${field.name}"${at.required}${at.described}${dataOf(field)}`;
  if (field.kind === "select") return drawSelect(field, shared);
  if (field.kind === "textarea") {
    // Its default as its text, as the block draws it (`textDefault`).
    const start =
      typeof field.defaultValue === "string" ? text(field.defaultValue) : "";
    return `<textarea ${shared}${placeholderOf(field)} rows="4">${start}</textarea>`;
  }
  return `<input ${shared} type="${field.kind}"${inputLimits(field)}>`;
}

/** One field, drawn as the Form block draws its kind (`form-draw.tsx`). */
function drawField(field: FormFieldDescription, id: string): string {
  const at: Drawn = {
    id,
    required: field.required === true ? " required" : "",
    described: ` aria-describedby="${id}-error"`,
    end: `<p id="${id}-error" data-nx-form-error="" hidden></p>`,
  };
  const grouped =
    field.options !== undefined &&
    (field.kind === "radio" || field.kind === "checkbox");
  if (grouped) return drawChoices(field, at);
  if (field.kind === "checkbox") return drawCheckbox(field, at);
  return `<div class="field"><label for="${id}">${field.label}${marks(field)}</label>${drawControl(field, at)}${at.end}</div>`;
}

/** A described form, drawn: each field's control id is `f-<its place>`. */
export function drawForm(fields: readonly FormFieldDescription[]): string {
  const drawn = fields
    .map((field, index) =>
      field.kind === "hidden"
        ? `<input type="hidden" name="${field.name}"${dataOf(field)}>`
        : drawField(field, `f-${index}`)
    )
    .join("");
  return `<form method="post">${drawn}<button>Send</button></form>`;
}

/** The module as the plugin's route serves it. */
export async function servedModule(): Promise<string> {
  const route = botCheckScriptRoute();
  // The route answers at once, with the module alone.
  const answer = (route.handler as () => Response)();
  return await answer.text();
}

/** A browser window, as the page's script meets it. */
export type PageWindow = Window & typeof globalThis;

/**
 * jsdom's window maker. jsdom ships no types and the repo carries none, so
 * the little used here is typed here.
 */
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html: string,
    options: { runScripts: "outside-only"; url?: string }
  ) => { window: PageWindow };
};

/** The rules the document adopted from the script, as it last set them. */
export let adopted: string[] = [];

/** One upload the page's script started, as a test answers it. */
interface UploadStandIn {
  /** The upload route's answer: the file kept under `fileId`. */
  done(fileId: string): void;
  /** The upload broken off, as a lost connection breaks it. */
  failed(): void;
}

/** One upload the page's script started, answered by the test. */
class FakeUpload implements UploadStandIn {
  private loaded: (() => void)[] = [];
  private errored: (() => void)[] = [];
  status = 0;
  responseText = "";
  upload: { addEventListener: () => undefined } = {
    addEventListener: () => undefined,
  };
  constructor() {
    uploads.push(this);
  }
  addEventListener(type: string, listener: () => void): void {
    if (type === "load") this.loaded.push(listener);
    if (type === "error") this.errored.push(listener);
  }
  open(): void {}
  send(): void {}
  abort(): void {}
  /** The upload route's answer: the file kept under `fileId`. */
  done(fileId: string): void {
    this.status = 201;
    this.responseText = JSON.stringify({ fileId });
    for (const listener of this.loaded) listener();
  }
  /** The upload broken off, as a lost connection breaks it. */
  failed(): void {
    for (const listener of this.errored) listener();
  }
}

/** The uploads the page started, in order. */
export let uploads: UploadStandIn[] = [];

/** The page's window: a browser's, of jsdom's making. */
let win: PageWindow | undefined;

/**
 * A page drawing `html`, in a window of its own, no script run yet; one
 * that can adopt a constructed style sheet, unless `styles` is false.
 */
export function browser(
  html: string,
  { styles = true, url }: { styles?: boolean; url?: string } = {}
): Document {
  adopted = [];
  win = new JSDOM(`<!doctype html><body>${html}</body>`, {
    runScripts: "outside-only",
    ...(url === undefined ? {} : { url }),
  }).window;
  uploads = [];
  Object.assign(win, { XMLHttpRequest: FakeUpload });
  if (!styles) {
    Object.assign(win, { CSSStyleSheet: undefined });
    return win.document;
  }
  // jsdom has no constructed style sheets; the stand-in keeps the rules.
  class FakeSheet {
    replaceSync(text: string) {
      adopted = text === "" ? [] : text.split("\n");
    }
    insertRule() {
      return 0;
    }
    cssRules = [];
  }
  Object.assign(win, { CSSStyleSheet: FakeSheet });
  Object.defineProperty(win.document, "adoptedStyleSheets", {
    configurable: true,
    writable: true,
    value: [],
  });
  return win.document;
}

/** The page's window, once `browser` has made one. */
export function windowOf(): PageWindow {
  if (win === undefined) throw new Error("no page yet");
  return win;
}

/** The plugin's module, run in the page as the page loads it. */
export async function runModule(): Promise<void> {
  windowOf().eval(await servedModule());
}

/**
 * After each test (`afterEach(forgetPage)`): the page's window is let go,
 * never closed, since closing empties its document, which its observers
 * would then be called for.
 */
export function forgetPage(): void {
  vi.mocked(submitForm).mockReset();
  win = undefined;
}

/** Lets the page's observers see what changed. */
export const settled = (): Promise<unknown> =>
  new Promise(resolve => setTimeout(resolve, 0));

/** A page drawing the form, with the plugin's module run on it. */
export async function page(
  row: StoredForm,
  { styles = true, url }: { styles?: boolean; url?: string } = {}
): Promise<Page> {
  const { fields, script } = await described(row);
  const document = browser(drawForm(fields), {
    styles,
    ...(url === undefined ? {} : { url }),
  });
  const drawn = document.body.innerHTML;
  await runModule();
  const form = document.querySelector("form")!;
  /** The field named `name`'s error slot id. */
  const slotOf = (name: string) =>
    `f-${fields.findIndex(field => field.name === name)}-error`;
  return {
    fields,
    script,
    drawn,
    form,
    /** The names the page hides now. */
    hidden: () =>
      new Set(
        fields
          .map(field => field.name)
          .filter(name =>
            adopted.includes(
              `:has(> [id="${slotOf(name)}"]){display:none!important}` // design-lint-ok: the script's own rule, read back
            )
          )
      ),
    /** Whether the field named `name` has its star. */
    starred: (name: string) =>
      adopted.some(
        rule =>
          rule.startsWith(`:has(> [id="${slotOf(name)}"]) > `) &&
          rule.includes('::after{content:" *"')
      ),
    control: (name: string) =>
      document.getElementById(
        `f-${fields.findIndex(field => field.name === name)}`
      ) as HTMLInputElement,
    choice: (name: string, value: string) =>
      document.querySelector<HTMLInputElement>(
        `input[name="${name}"][value="${value}"]`
      )!,
  };
}

/** Types `value` into a control, as a visitor does. */
export function type(
  control: HTMLInputElement | HTMLTextAreaElement,
  value: string
): void {
  control.value = value;
  control.dispatchEvent(new (windowOf().Event)("input", { bubbles: true }));
}

/** Picks a dropdown's option, as a visitor does. */
export function choose(control: HTMLSelectElement, value: string): void {
  control.value = value;
  control.dispatchEvent(new (windowOf().Event)("change", { bubbles: true }));
}

/**
 * A form's answers as a browser reads them for a send: it fires `formdata`
 * with them, letting the page's scripts change what is sent. jsdom reads
 * them without the event, so it is fired here as a browser fires it.
 */
function formDataOf(form: HTMLFormElement): FormData {
  const win = windowOf();
  const data = new win.FormData(form);
  const event = new win.Event("formdata");
  Object.defineProperty(event, "formData", { value: data });
  form.dispatchEvent(event);
  return data;
}

/** The page's answers as a plain post sends them, each line break as `\r\n`. */
export function postOf(form: HTMLFormElement): {
  answers: Map<string, string[]>;
  request: Request;
} {
  const answers = new Map<string, string[]>();
  for (const [name, value] of formDataOf(form)) {
    if (typeof value !== "string") continue;
    const sent = value.replace(/\r\n?|\n/g, "\r\n");
    answers.set(name, [...(answers.get(name) ?? []), sent]);
  }
  return {
    answers,
    request: new Request("https://site.example/forms/send", { method: "POST" }),
  };
}

/** What the page's post hands the server to keep. */
export async function serverData(
  row: StoredForm,
  form: HTMLFormElement
): Promise<{ data: Record<string, unknown> }> {
  vi.mocked(submitForm).mockResolvedValue({
    success: true,
    outcome: "accepted",
  });
  await providerOf(row).accept("f1", postOf(form));
  return {
    data: vi.mocked(submitForm).mock.calls.at(-1)?.[0].data as Record<
      string,
      unknown
    >,
  };
}

/** What the server makes of a post of the page as it stands: its checks. */
export async function serverJudges(
  row: StoredForm,
  form: HTMLFormElement
): Promise<{ hidden: Set<string>; refused: string[] }> {
  vi.mocked(submitForm).mockResolvedValue({
    success: true,
    outcome: "accepted",
  });
  await providerOf(row).accept("f1", postOf(form));
  const data = vi.mocked(submitForm).mock.calls.at(-1)?.[0].data as Record<
    string,
    unknown
  >;
  const stored = row.fields as AnyFormField[];
  // As the server judges a send: its answers transformed and sanitized
  // (`prepareSubmission`), then the conditions.
  const kept = prepareSubmission({ data, fields: stored, validate: false });
  return {
    hidden: fieldsHiddenByCondition(stored, kept.data),
    refused: Object.keys(
      prepareSubmission({ data, fields: stored, validate: true })
        .validationErrors ?? {}
    ).sort(),
  };
}

export const forDelivery: {
  enabled: boolean;
  action: string;
  operator: string;
  conditions: { field: string; comparison: string; value: string }[];
} = {
  enabled: true,
  action: "show",
  operator: "AND",
  conditions: [{ field: "method", comparison: "equals", value: "delivery" }],
};

/** A condition on `field`s answers, `action` taken when it is met. */
export const when = (
  conditions: { field: string; comparison: string; value?: unknown }[],
  {
    action = "show",
    operator = "AND",
  }: { action?: string; operator?: string } = {}
): {
  enabled: boolean;
  action: string;
  operator: string;
  conditions: { field: string; comparison: string; value?: unknown }[];
} => ({ enabled: true, action, operator, conditions });

/** A file picked in `input`, as a visitor picks one. */
export function pickFile(input: HTMLInputElement, name: string): void {
  const win = windowOf();
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [new win.File(["x"], name, { type: "application/pdf" })],
  });
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
}

/** Asks the form to send, as its button does; whether a send went. */
export function sendCounter(form: HTMLFormElement): {
  send: () => void;
  sent: () => number;
} {
  let sent = 0;
  form.addEventListener("submit", event => {
    if (!event.defaultPrevented) sent += 1;
    event.preventDefault();
  });
  return {
    send: () => form.requestSubmit(),
    sent: () => sent,
  };
}
