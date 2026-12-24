/**
 * A form's conditional fields on a page builder page: shown, hidden and
 * required as the visitor answers, by the server's own condition rules, and
 * every field shown and none required in the browser without a script.
 *
 * Each form is described by the plugin's provider, drawn as the Form block
 * draws a description (the plugin may not import the block, so `drawForm`
 * draws the same markup), and run with the module the plugin's route serves
 * in a browser window of its own (jsdom's), as a page loads it. A send is
 * then posted to the provider as the page posts it, and judged by the
 * server's own checks, in this test's Node: the server's modules refuse to
 * load in a browser.
 */
import { createRequire } from "node:module";

import type { FormFieldDescription } from "@nextlyhq/plugin-sdk/blocks";
import { stripHtmlTags } from "nextly";
import { afterEach, describe, expect, it, vi } from "vitest";

const submitForm = vi.hoisted(() => vi.fn());
vi.mock("../handlers/submit-form", () => ({ submitForm }));

import { prepareSubmission } from "../handlers/prepare-submission";
import { formBuilder } from "../plugin";
import type { AnyFormField } from "../types";
import { fieldsHiddenByCondition } from "../utils/condition-visibility";
import { CONDITION_RULES } from "../utils/evaluate-conditions";

import { botCheckScriptRoute } from "./bot-check-script";
import { conditionText } from "./condition-script";
import { formsProvider } from "./provider";

/** A form whose fields are `fields`, as the forms collection stores one. */
const formOf = (fields: readonly object[]) => ({
  id: "f1",
  name: "Order",
  slug: "order",
  status: "published",
  fields,
  settings: { confirmationType: "message", successMessage: "Thanks" },
});

/** The plugin's provider over one stored form. */
function providerOf(row: ReturnType<typeof formOf>) {
  const context = {
    self: {
      name: "@nextlyhq/plugin-form-builder",
      collections: {},
      singles: {},
    },
    services: {
      collections: {
        listEntries: vi.fn(async () => ({
          data: [row],
          pagination: { total: 1, limit: 1, offset: 0, hasMore: false },
        })),
      },
      ownCollections: { count: vi.fn(async () => 0) },
    },
    files: { storageOf: () => ({ local: false }) },
  };
  const { config } = formBuilder({});
  return formsProvider({ config, context: () => context as never });
}

/** The form's description, as a page builder page is handed it. */
async function described(row: ReturnType<typeof formOf>) {
  const result = await providerOf(row).describe("f1", {
    access: { as: "public" },
  });
  if (!("fields" in result)) throw new Error("the form was not described");
  return result as unknown as {
    fields: readonly FormFieldDescription[];
    script?: unknown;
  };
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

/** One field, drawn as the Form block draws its kind (`form-draw.tsx`). */
function drawField(field: FormFieldDescription, id: string): string {
  const required = field.required === true ? " required" : "";
  const end = `<p id="${id}-error" data-nx-form-error="" hidden></p>`;
  const described = ` aria-describedby="${id}-error"`;
  if (
    field.options !== undefined &&
    (field.kind === "radio" || field.kind === "checkbox")
  ) {
    const picked = new Set(
      typeof field.defaultValue === "string"
        ? [field.defaultValue]
        : Array.isArray(field.defaultValue)
          ? field.defaultValue
          : []
    );
    const native =
      field.kind === "radio" && field.required === true && !field.other
        ? " required"
        : "";
    const boxes = field.options
      .map(
        option =>
          `<label class="choice"><input type="${field.kind}" name="${field.name}" value="${attr(option.value)}"${picked.has(option.value) ? " checked" : ""}${native}>${option.label}</label>`
      )
      .join("");
    const other =
      field.other === undefined
        ? ""
        : `<div data-nx-choice-other=""><label class="choice"><input type="${field.kind}" name="${field.name}" value="${field.other.value}">${field.other.label}</label><input type="text" name="${field.other.textName}" maxlength="${field.other.maxLength}"></div>`;
    return `<fieldset class="field"${described}${dataOf(field)}><legend>${field.label}${marks(field)}</legend>${boxes}${other}${end}</fieldset>`;
  }
  if (field.kind === "checkbox") {
    return `<div class="field"><label class="choice" for="${id}"><input id="${id}" type="checkbox" name="${field.name}" value="yes"${required}${described}${dataOf(field)}>${field.label}${marks(field)}</label>${end}</div>`;
  }
  const shared = `id="${id}" name="${field.name}"${required}${described}${dataOf(field)}`;
  let control: string;
  if (field.kind === "select") {
    const options = (field.options ?? [])
      .map(
        option =>
          `<option value="${attr(option.value)}">${option.label}</option>`
      )
      .join("");
    control = `<select ${shared}><option value="">Choose…</option>${options}</select>`;
  } else if (field.kind === "textarea") {
    control = `<textarea ${shared} rows="4"></textarea>`;
  } else {
    const limits = [
      field.pattern === undefined ? "" : ` pattern="${attr(field.pattern)}"`,
      field.min === undefined ? "" : ` min="${field.min}"`,
      field.max === undefined ? "" : ` max="${field.max}"`,
      field.kind === "number" ? ' step="any"' : "",
      // A text-like field's default, as the block draws it (`textDefault`).
      typeof field.defaultValue === "string" && field.kind !== "file"
        ? ` value="${attr(field.defaultValue)}"`
        : "",
    ].join("");
    control = `<input ${shared} type="${field.kind}"${limits}>`;
  }
  return `<div class="field"><label for="${id}">${field.label}${marks(field)}</label>${control}${end}</div>`;
}

/** A described form, drawn: each field's control id is `f-<its place>`. */
function drawForm(fields: readonly FormFieldDescription[]): string {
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
async function servedModule(): Promise<string> {
  const route = botCheckScriptRoute();
  return await (await (route.handler as () => Response)()).text();
}

/** A browser window, as the page's script meets it. */
type PageWindow = Window & typeof globalThis;

/**
 * jsdom's window maker. jsdom ships no types and the repo carries none, so
 * the little used here is typed here.
 */
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    html: string,
    options: { runScripts: "outside-only" }
  ) => { window: PageWindow };
};

/** The rules the document adopted from the script, as it last set them. */
let adopted: string[] = [];

/** One upload the page's script started, answered by the test. */
class FakeUpload {
  private loaded: (() => void)[] = [];
  private errored: (() => void)[] = [];
  status = 0;
  responseText = "";
  upload = { addEventListener: () => undefined };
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
let uploads: FakeUpload[] = [];

/** The page's window: a browser's, of jsdom's making. */
let win: PageWindow | undefined;

/**
 * A page drawing `html`, in a window of its own, no script run yet; one
 * that can adopt a constructed style sheet, unless `styles` is false.
 */
function browser(html: string, { styles = true } = {}): Document {
  adopted = [];
  win = new JSDOM(`<!doctype html><body>${html}</body>`, {
    runScripts: "outside-only",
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
function windowOf(): PageWindow {
  if (win === undefined) throw new Error("no page yet");
  return win;
}

/** The plugin's module, run in the page as the page loads it. */
async function runModule(): Promise<void> {
  windowOf().eval(await servedModule());
}

// Each page's window is let go, never closed: closing empties its document,
// which its observers would then be called for.
afterEach(() => {
  submitForm.mockReset();
  win = undefined;
});

/** Lets the page's observers see what changed. */
const settled = () => new Promise(resolve => setTimeout(resolve, 0));

/** A page drawing the form, with the plugin's module run on it. */
async function page(row: ReturnType<typeof formOf>, { styles = true } = {}) {
  const { fields, script } = await described(row);
  const document = browser(drawForm(fields), { styles });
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
              `:has(> [id="${slotOf(name)}"]){display:none!important}`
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
function type(control: HTMLInputElement | HTMLTextAreaElement, value: string) {
  control.value = value;
  control.dispatchEvent(new (windowOf().Event)("input", { bubbles: true }));
}

/** Picks a dropdown's option, as a visitor does. */
function choose(control: HTMLSelectElement, value: string) {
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

/** The page's answers as a plain post sends them. */
function postOf(form: HTMLFormElement) {
  const answers = new Map<string, string[]>();
  for (const [name, value] of formDataOf(form)) {
    if (typeof value !== "string") continue;
    answers.set(name, [...(answers.get(name) ?? []), value]);
  }
  return {
    answers,
    request: new Request("https://site.example/forms/send", { method: "POST" }),
  };
}

/** What the page's post hands the server to keep. */
async function serverData(
  row: ReturnType<typeof formOf>,
  form: HTMLFormElement
): Promise<{ data: Record<string, unknown> }> {
  submitForm.mockResolvedValue({ success: true, outcome: "accepted" });
  await providerOf(row).accept("f1", postOf(form));
  return {
    data: submitForm.mock.calls.at(-1)?.[0].data as Record<string, unknown>,
  };
}

/** What the server makes of a post of the page as it stands: its checks. */
async function serverJudges(
  row: ReturnType<typeof formOf>,
  form: HTMLFormElement
) {
  submitForm.mockResolvedValue({ success: true, outcome: "accepted" });
  await providerOf(row).accept("f1", postOf(form));
  const data = submitForm.mock.calls.at(-1)?.[0].data as Record<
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

const forDelivery = {
  enabled: true,
  action: "show",
  operator: "AND",
  conditions: [{ field: "method", comparison: "equals", value: "delivery" }],
};

/** How an order is had: picked up, or delivered to five shipping fields. */
const ORDER = formOf([
  {
    type: "radio",
    name: "method",
    label: "How you get it",
    required: true,
    defaultValue: "pickup",
    options: [
      { value: "pickup", label: "Pick up" },
      { value: "delivery", label: "Delivery" },
    ],
  },
  { type: "text", name: "name", label: "Your name", required: true },
  {
    type: "text",
    name: "street",
    label: "Street",
    required: true,
    conditionalLogic: forDelivery,
  },
  {
    type: "text",
    name: "city",
    label: "City",
    required: true,
    conditionalLogic: forDelivery,
  },
  {
    type: "text",
    name: "postcode",
    label: "Postcode",
    required: true,
    validation: { pattern: "^\\d{5}$" },
    conditionalLogic: forDelivery,
  },
  {
    type: "phone",
    name: "phone",
    label: "Phone for the driver",
    conditionalLogic: forDelivery,
  },
  {
    type: "select",
    name: "days",
    label: "Delivery days",
    required: true,
    allowMultiple: true,
    options: [
      { value: "mon", label: "Monday" },
      { value: "tue", label: "Tuesday" },
    ],
    conditionalLogic: forDelivery,
  },
]);

const SHIPPING = ["street", "city", "postcode", "phone", "days"];

describe("the shipping fields, as the visitor answers", () => {
  it("are hidden while pickup is chosen and shown once delivery is", async () => {
    const order = await page(ORDER);
    expect(order.hidden()).toEqual(new Set(SHIPPING));
    order.choice("method", "delivery").click();
    expect(order.hidden()).toEqual(new Set());
    order.choice("method", "pickup").click();
    expect(order.hidden()).toEqual(new Set(SHIPPING));
  });

  it("are asked for only while they show, a hidden one never holding the send", async () => {
    const order = await page(ORDER);
    type(order.control("name"), "Ada");
    // Pickup: the empty shipping fields hold nothing.
    expect(order.form.checkValidity()).toBe(true);

    order.choice("method", "delivery").click();
    expect(order.form.checkValidity()).toBe(false);
    expect(order.control("street").validity.customError).toBe(true);
    expect(order.control("street").validationMessage).not.toBe("");
    type(order.control("street"), "1 Long Road");
    type(order.control("city"), "Leeds");
    type(order.control("postcode"), "12345");
    // The checkbox group still has nothing ticked.
    expect(order.form.checkValidity()).toBe(false);
    order.choice("days", "tue").click();
    expect(order.form.checkValidity()).toBe(true);
    // Not required: an empty phone never holds it.
    expect(order.control("phone").validity.valid).toBe(true);
  });

  it("need at least one box of a required group ticked while it shows, with the group's own words", async () => {
    const order = await page(ORDER);
    const first = order.choice("days", "mon");
    expect(first.validity.valid).toBe(true);
    order.choice("method", "delivery").click();
    expect(first.validationMessage).toBe("Please select at least one option");
    order.choice("days", "tue").click();
    expect(first.validity.valid).toBe(true);
    order.choice("days", "tue").click();
    expect(first.validity.valid).toBe(false);
    order.choice("method", "pickup").click();
    expect(first.validity.valid).toBe(true);
  });

  it("star a required field only while it shows, unread by a screen reader but for the word required", async () => {
    const order = await page(ORDER);
    expect(order.starred("street")).toBe(false);
    expect(order.starred("days")).toBe(false);
    order.choice("method", "delivery").click();
    expect(order.starred("street")).toBe(true);
    expect(order.starred("days")).toBe(true);
    // Not required, so no star while it shows either.
    expect(order.starred("phone")).toBe(false);
    expect(adopted).toContain(
      ':has(> [id="f-2-error"]) > label::after{content:" *";content:" *" / " (required)"}'
    );
    // A group's star follows its legend.
    expect(adopted).toContain(
      ':has(> [id="f-6-error"]) > legend::after{content:" *";content:" *" / " (required)"}'
    );
    order.choice("method", "pickup").click();
    expect(order.starred("street")).toBe(false);
  });

  it("set aside a text the browser would refuse while its field is hidden, and put it back", async () => {
    const order = await page(ORDER);
    type(order.control("name"), "Ada");
    order.choice("method", "delivery").click();
    type(order.control("postcode"), "nope");
    expect(order.control("postcode").validity.patternMismatch).toBe(true);
    order.choice("method", "pickup").click();
    // Hidden, it can't hold the send: a browser can't show a hidden refusal.
    expect(order.form.checkValidity()).toBe(true);
    order.choice("method", "delivery").click();
    expect(order.control("postcode").value).toBe("nope");
  });

  it("change nothing the page drew", async () => {
    const order = await page(ORDER);
    order.choice("method", "delivery").click();
    order.choice("method", "pickup").click();
    expect(windowOf().document.body.innerHTML).toBe(order.drawn);
  });

  it("are judged on a form drawn after the module ran", async () => {
    const { fields } = await described(ORDER);
    const document = browser("");
    await runModule();
    document.body.innerHTML = drawForm(fields);
    await settled();
    expect(adopted).toContain(
      ':has(> [id="f-2-error"]){display:none!important}'
    );
  });
});

/** A form with one required field of `field`'s kind shown for delivery. */
const oneOf = (field: object) =>
  formOf([
    {
      type: "radio",
      name: "method",
      label: "How you get it",
      defaultValue: "pickup",
      options: [
        { value: "pickup", label: "Pick up" },
        { value: "delivery", label: "Delivery" },
      ],
    },
    {
      name: "answer",
      label: "Answer",
      required: true,
      conditionalLogic: forDelivery,
      ...field,
    },
  ]);

type Page = Awaited<ReturnType<typeof page>>;

/** Each kind of control, and how a visitor answers it. */
const KINDS: [string, object, (on: Page) => void | Promise<void>][] = [
  ["text", { type: "text" }, on => type(on.control("answer"), "Yes")],
  ["email", { type: "email" }, on => type(on.control("answer"), "a@b.co")],
  ["number", { type: "number" }, on => type(on.control("answer"), "3")],
  ["date", { type: "date" }, on => type(on.control("answer"), "2026-12-24")],
  ["textarea", { type: "textarea" }, on => type(on.control("answer"), "Notes")],
  [
    "dropdown",
    { type: "select", options: [{ value: "a", label: "A" }] },
    on => choose(on.control("answer") as unknown as HTMLSelectElement, "a"),
  ],
  [
    "radio list",
    {
      type: "radio",
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
    },
    on => on.choice("answer", "b").click(),
  ],
  [
    "radio list with Other, its box typed in",
    {
      type: "radio",
      otherChoice: {},
      options: [{ value: "a", label: "A" }],
    },
    on =>
      type(
        windowOf().document.querySelector('input[name="answer:other"]')!,
        "Mine"
      ),
  ],
  ["lone checkbox", { type: "checkbox" }, on => on.control("answer").click()],
  [
    "consent",
    { type: "consent", agreementText: "I agree." },
    on => on.control("answer").click(),
  ],
  [
    "checkbox group",
    {
      type: "select",
      allowMultiple: true,
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
    },
    on => on.choice("answer", "b").click(),
  ],
  [
    "file, its upload listed",
    { type: "file" },
    async on => {
      // As the uploads' part leaves a picked file (`sync`): listed after
      // the input, its id posted under the field's name once uploaded, and
      // the input itself named nothing while any file is listed.
      const input = on.control("answer");
      input.insertAdjacentHTML(
        "afterend",
        '<ul class="nx-forms-files"><li>cv.pdf<input type="hidden" name="answer" value="file-1"></li></ul>'
      );
      input.removeAttribute("name");
      await settled();
    },
  ],
];

describe("every kind of conditional control", () => {
  it.each(KINDS)(
    "asks for a required %s only while it shows",
    async (_, field, answer) => {
      const on = await page(oneOf(field));
      expect(on.hidden()).toEqual(new Set(["answer"]));
      expect(on.form.checkValidity()).toBe(true);
      on.choice("method", "delivery").click();
      expect(on.hidden()).toEqual(new Set());
      expect(on.starred("answer")).toBe(true);
      expect(on.form.checkValidity()).toBe(false);
      await answer(on);
      expect(on.form.checkValidity()).toBe(true);
      on.choice("method", "pickup").click();
      expect(on.hidden()).toEqual(new Set(["answer"]));
      expect(on.starred("answer")).toBe(false);
      expect(on.form.checkValidity()).toBe(true);
    }
  );

  it.each(KINDS)(
    "is drawn as a %s with no requirement of the browser's own",
    async (_, field) => {
      const { fields } = await described(oneOf(field));
      const answer = fields.find(each => each.name === "answer")!;
      expect(answer).not.toHaveProperty("required");
      expect(answer.provider?.["forms-required"]).toBeDefined();
      const document = browser(drawForm(fields));
      // No script: nothing is hidden, and nothing holds the send.
      expect(document.querySelectorAll("[required]")).toHaveLength(0);
      expect(document.querySelector("form")!.checkValidity()).toBe(true);
    }
  );
});

describe("with no script on the page", () => {
  it("draws every field, none of them required in the browser, and the server judges which apply", async () => {
    const { fields, script } = await described(ORDER);
    // The form asks for the module that shows and hides them.
    expect(script).toBeTruthy();
    for (const name of SHIPPING) {
      const field = fields.find(each => each.name === name)!;
      expect(field, name).not.toHaveProperty("required");
    }
    const document = browser(drawForm(fields));
    const form = document.querySelector("form")!;
    // Every field is there to see, the drawn star only on the unconditional ones.
    expect(document.querySelectorAll("[data-forms-condition]")).toHaveLength(5);
    expect(adopted).toEqual([]);
    expect(document.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
    type(
      document.querySelector<HTMLInputElement>('input[name="name"]')!,
      "Ada"
    );
    expect(form.checkValidity()).toBe(true);

    // Pickup, the shipping fields left empty: the server takes it.
    expect((await serverJudges(ORDER, form)).refused).toEqual([]);
    // Delivery, the same fields empty: the server refuses each required one.
    document
      .querySelector<HTMLInputElement>('input[value="delivery"]')!
      .click();
    expect((await serverJudges(ORDER, form)).refused).toEqual([
      "city",
      "days",
      "postcode",
      "street",
    ]);
  });

  it("asks for the script on a form whose only need of it is a condition", async () => {
    const plain = formOf([
      { type: "text", name: "company", label: "Company" },
      {
        type: "text",
        name: "role",
        label: "Role",
        conditionalLogic: {
          enabled: true,
          action: "show",
          operator: "AND",
          conditions: [{ field: "company", comparison: "isNotEmpty" }],
        },
      },
    ]);
    expect((await described(plain)).script).toMatchObject({
      module: expect.stringContaining("/page-forms/bot-check.js"),
    });
    // The control: without the condition, no script.
    const none = formOf([{ type: "text", name: "company", label: "Company" }]);
    expect(await described(none)).not.toHaveProperty("script");
  });
});

/** A condition on `field`s answers, `action` taken when it is met. */
const when = (
  conditions: { field: string; comparison: string; value?: unknown }[],
  { action = "show", operator = "AND" } = {}
) => ({ enabled: true, action, operator, conditions });

/** Condition shapes, each with the answers a visitor gives in turn. */
const SHAPES: [string, object[], ((on: Page) => void | Promise<void>)[]][] = [
  [
    "AND, with a number",
    [
      {
        type: "radio",
        name: "method",
        label: "Method",
        options: [
          { value: "pickup", label: "P" },
          { value: "delivery", label: "D" },
        ],
      },
      { type: "number", name: "boxes", label: "Boxes" },
      {
        type: "text",
        name: "dock",
        label: "Loading dock",
        conditionalLogic: when([
          { field: "method", comparison: "equals", value: "delivery" },
          { field: "boxes", comparison: "greaterThan", value: 9 },
        ]),
      },
    ],
    [
      on => on.choice("method", "delivery").click(),
      on => type(on.control("boxes"), "12"),
      on => type(on.control("boxes"), "9"),
      on => type(on.control("boxes"), "10.5"),
      on => on.choice("method", "pickup").click(),
    ],
  ],
  [
    "OR, a lone checkbox and a choice",
    [
      { type: "checkbox", name: "gift", label: "A gift" },
      {
        type: "radio",
        name: "method",
        label: "Method",
        options: [
          { value: "pickup", label: "P" },
          { value: "delivery", label: "D" },
        ],
      },
      {
        type: "textarea",
        name: "note",
        label: "Note",
        conditionalLogic: when(
          [
            { field: "gift", comparison: "equals", value: true },
            { field: "method", comparison: "equals", value: "pickup" },
          ],
          { operator: "OR" }
        ),
      },
    ],
    [
      on => on.control("gift").click(),
      on => on.choice("method", "delivery").click(),
      on => on.control("gift").click(),
      on => on.choice("method", "pickup").click(),
    ],
  ],
  [
    "hide, on typed text and an empty check",
    [
      { type: "text", name: "country", label: "Country" },
      { type: "email", name: "email", label: "Email" },
      {
        type: "text",
        name: "region",
        label: "Region",
        conditionalLogic: when(
          [
            { field: "country", comparison: "contains", value: "land" },
            { field: "email", comparison: "isEmpty" },
          ],
          { action: "hide" }
        ),
      },
    ],
    [
      on => type(on.control("country"), "  Ireland  "),
      on => type(on.control("email"), "a@b.co"),
      on => type(on.control("email"), "   "),
      on => type(on.control("country"), "Spain"),
    ],
  ],
  [
    "a chain, a hidden field's answer deciding nothing",
    [
      {
        type: "radio",
        name: "member",
        label: "Member",
        options: [
          { value: "yes", label: "Y" },
          { value: "no", label: "N" },
        ],
      },
      {
        type: "text",
        name: "number",
        label: "Member number",
        conditionalLogic: when([
          { field: "member", comparison: "equals", value: "yes" },
        ]),
      },
      {
        type: "select",
        name: "tier",
        label: "Tier",
        options: [{ value: "gold", label: "Gold" }],
        conditionalLogic: when([{ field: "number", comparison: "isNotEmpty" }]),
      },
      {
        type: "consent",
        name: "terms",
        label: "Terms",
        agreementText: "I agree.",
        conditionalLogic: when([
          { field: "tier", comparison: "equals", value: "gold" },
        ]),
      },
    ],
    [
      on => on.choice("member", "yes").click(),
      on => type(on.control("number"), "42"),
      on => choose(on.control("tier") as unknown as HTMLSelectElement, "gold"),
      on => on.choice("member", "no").click(),
      on => on.choice("member", "yes").click(),
    ],
  ],
  [
    "checkbox groups and Other, read by contains and equals",
    [
      {
        type: "select",
        name: "extras",
        label: "Extras",
        allowMultiple: true,
        otherChoice: {},
        options: [
          { value: "wrap", label: "Wrap" },
          { value: "card", label: "Card" },
        ],
      },
      {
        type: "text",
        name: "message",
        label: "Card message",
        conditionalLogic: when([
          { field: "extras", comparison: "equals", value: "card" },
        ]),
      },
      {
        type: "text",
        name: "detail",
        label: "Tell us more",
        conditionalLogic: when([
          { field: "extras", comparison: "contains", value: "ribbon" },
        ]),
      },
    ],
    [
      on => on.choice("extras", "card").click(),
      on => on.choice("extras", "__other").click(),
      on =>
        type(
          windowOf().document.querySelector('input[name="extras:other"]')!,
          " Red ribbon "
        ),
      on => on.choice("extras", "card").click(),
    ],
  ],
  [
    "a path into an answer, a consent's agreed",
    [
      {
        type: "consent",
        name: "privacy",
        label: "Privacy",
        agreementText: "I agree to the privacy notice.",
      },
      {
        type: "email",
        name: "newsletter",
        label: "Newsletter address",
        conditionalLogic: when([
          { field: "privacy.agreed", comparison: "equals", value: true },
        ]),
      },
    ],
    [on => on.control("privacy").click(), on => on.control("privacy").click()],
  ],
  [
    "text kept as the server keeps it: no markup, spaces collapsed",
    [
      { type: "text", name: "city", label: "City" },
      {
        type: "text",
        name: "borough",
        label: "Borough",
        conditionalLogic: when([
          { field: "city", comparison: "equals", value: "New York" },
        ]),
      },
    ],
    [
      on => type(on.control("city"), "New  York"),
      on => type(on.control("city"), "Boston"),
      on => type(on.control("city"), " <b>New</b>\tYork "),
      on => type(on.control("city"), "New York <"),
    ],
  ],
  [
    "a loop, two fields reading each other",
    [
      {
        type: "text",
        name: "a",
        label: "A",
        conditionalLogic: when([{ field: "b", comparison: "isNotEmpty" }], {
          action: "hide",
        }),
      },
      {
        type: "text",
        name: "b",
        label: "B",
        conditionalLogic: when([{ field: "a", comparison: "isNotEmpty" }], {
          action: "hide",
        }),
      },
    ],
    [on => type(on.control("a"), "x"), on => type(on.control("a"), "")],
  ],
];

describe("a condition the page can't judge alone", () => {
  it("is left to the server where it reads a filled hidden field with a stored fallback", async () => {
    // With nothing to fill it from (no ?ref= here), the server sends the
    // stored "direct", which the page must not be given.
    const row = formOf([
      {
        type: "hidden",
        name: "source",
        label: "Source",
        defaultValue: "direct",
        prefill: { source: "query", param: "ref" },
      },
      {
        type: "text",
        name: "code",
        label: "Code",
        required: true,
        conditionalLogic: when([
          { field: "source", comparison: "equals", value: "direct" },
        ]),
      },
    ]);
    const on = await page(row);
    const server = await serverJudges(row, on.form);
    // Must-be-found: the server shows the field, and asks for it.
    expect(server.hidden).toEqual(new Set());
    expect(server.refused).toEqual(["code"]);
    // The page shows it too, as with no script, and leaves the asking to
    // the server, never holding the send for a field it may have wrong.
    expect(on.hidden()).toEqual(new Set());
    expect(on.form.checkValidity()).toBe(true);
    // The stored value is not put on the page for the script.
    const code = on.fields.find(field => field.name === "code");
    expect(code?.provider?.["forms-answer-types"]).not.toContain("direct");
    expect(
      windowOf().document.querySelector<HTMLInputElement>(
        'input[name="source"]'
      )?.value
    ).toBe("");
  });
});

describe("a condition reading a field the page leaves to the server", () => {
  it("is left to the server too, so the page never hides a field the server asks for", async () => {
    // `source` is the stored form's, which the page never has, so
    // `address` is the server's to judge. `reason` reads `address`:
    // judged on the page, it would read the default the page shows.
    const row = formOf([
      {
        type: "hidden",
        name: "source",
        label: "Source",
        defaultValue: "pickup",
      },
      {
        type: "text",
        name: "address",
        label: "Address",
        defaultValue: "yes",
        conditionalLogic: when([
          { field: "source", comparison: "equals", value: "delivery" },
        ]),
      },
      {
        type: "text",
        name: "reason",
        label: "Why no address?",
        required: true,
        conditionalLogic: when([{ field: "address", comparison: "isEmpty" }]),
      },
    ]);
    const on = await page(row);
    const server = await serverJudges(row, on.form);
    // Must-be-found: the server hides the address and asks for a reason.
    expect(server.hidden).toEqual(new Set(["address"]));
    expect(server.refused).toEqual(["reason"]);
    // The page shows both, as with no script, and holds the send for
    // neither: the server says what it needs.
    expect(on.hidden()).toEqual(new Set());
    expect(on.starred("reason")).toBe(false);
    expect(on.form.checkValidity()).toBe(true);
  });
});

describe("a text set aside while its field was hidden", () => {
  const row = formOf([
    {
      type: "radio",
      name: "method",
      label: "How you get it",
      defaultValue: "pickup",
      options: [
        { value: "pickup", label: "Pick up" },
        { value: "delivery", label: "Delivery" },
      ],
    },
    {
      type: "email",
      name: "email",
      label: "Email for the driver",
      conditionalLogic: forDelivery,
    },
    {
      type: "text",
      name: "confirm",
      label: "Confirm by text too?",
      conditionalLogic: when([{ field: "email", comparison: "isNotEmpty" }]),
    },
  ]);

  it("counts for the fields reading it once it is put back", async () => {
    const on = await page(row);
    on.choice("method", "delivery").click();
    // Not an address the browser takes, so it is set aside when hidden.
    type(on.control("email"), "nope");
    expect(on.hidden()).toEqual(new Set());
    on.choice("method", "pickup").click();
    expect(on.hidden()).toEqual(new Set(["email", "confirm"]));
    // One judging only: a change with no input event before it.
    const delivery = on.choice("method", "delivery");
    delivery.checked = true;
    delivery.dispatchEvent(new (windowOf().Event)("change", { bubbles: true }));
    expect(on.control("email").value).toBe("nope");
    expect(on.hidden()).toEqual((await serverJudges(row, on.form)).hidden);
    expect(on.hidden()).toEqual(new Set());
  });

  it("is let go when the form is reset", async () => {
    const on = await page(row);
    on.choice("method", "delivery").click();
    type(on.control("email"), "nope");
    on.choice("method", "pickup").click();
    on.form.reset();
    await settled();
    on.choice("method", "delivery").click();
    // The reset's empty answer, not the one it cleared.
    expect(on.control("email").value).toBe("");
    expect(on.hidden()).toEqual(new Set(["confirm"]));
  });
});

describe("a condition reading a hidden field filled from the page", () => {
  it("is judged on what the field is filled with now, as a send would post it", async () => {
    const row = formOf([
      {
        type: "hidden",
        name: "source",
        label: "Source",
        prefill: { source: "title" },
      },
      {
        type: "text",
        name: "code",
        label: "Delivery code",
        required: true,
        conditionalLogic: when([
          { field: "source", comparison: "equals", value: "Delivery" },
        ]),
      },
    ]);
    const { fields } = await described(row);
    const document = browser(drawForm(fields));
    document.title = "Pickup";
    await runModule();
    const form = document.querySelector("form")!;
    const hidden = () =>
      adopted.includes(':has(> [id="f-1-error"]){display:none!important}');
    expect(hidden()).toBe(true);
    // The page's title changes while the form stays on it.
    document.title = "Delivery";
    await settled();
    expect(hidden()).toBe(false);
    expect(form.checkValidity()).toBe(false);
    expect((await serverJudges(row, form)).hidden).toEqual(new Set());
  });
});

describe("a hidden field's answer", () => {
  it("is left out of the send, a consent and an upload too, and sent again once it shows", async () => {
    const row = formOf([
      {
        type: "radio",
        name: "method",
        label: "How you get it",
        defaultValue: "pickup",
        options: [
          { value: "pickup", label: "Pick up" },
          { value: "delivery", label: "Delivery" },
        ],
      },
      {
        type: "text",
        name: "street",
        label: "Street",
        conditionalLogic: forDelivery,
      },
      {
        type: "consent",
        name: "door",
        label: "Leave it at the door",
        agreementText: "Leave it at the door.",
        conditionalLogic: forDelivery,
      },
      {
        type: "file",
        name: "plan",
        label: "Floor plan",
        conditionalLogic: forDelivery,
      },
    ]);
    const on = await page(row);
    on.choice("method", "delivery").click();
    type(on.control("street"), "1 Long Road");
    on.control("door").click();
    pickFile(on.control("plan"), "plan.pdf");
    uploads[0]?.done("file-1");
    await settled();
    const sent = () => [...postOf(on.form).answers.keys()].sort();
    // Must-be-found: shown, every answer is sent.
    expect(sent()).toEqual(["door", "method", "plan", "street"]);
    on.choice("method", "pickup").click();
    // Hidden, the visitor can't take them back, so none is sent, or kept.
    expect(sent()).toEqual(["method"]);
    const { data } = await serverData(row, on.form);
    expect(Object.keys(data).sort()).toEqual(["method"]);
    // Nothing on the page was cleared: shown again, they are sent again.
    on.choice("method", "delivery").click();
    expect(sent()).toEqual(["door", "method", "plan", "street"]);
  });
});

describe("a page drawn before the page judged conditions", () => {
  it("judges none: every field shows and asks for nothing, as with no script", async () => {
    // Drawn from an older description, cached: its fields carry their
    // conditions but not the kinds of answer the script reads them by.
    const { fields } = await described(ORDER);
    const older = fields.map(field => {
      const {
        "forms-answer-types": _types,
        "forms-name": _name,
        ...rest
      } = field.provider ?? {};
      return { ...field, provider: rest };
    });
    const document = browser(drawForm(older));
    await runModule();
    const form = document.querySelector("form")!;
    expect(document.querySelectorAll("[data-forms-condition]")).toHaveLength(5);
    expect(adopted).toEqual([]);
    document
      .querySelector<HTMLInputElement>('input[value="delivery"]')!
      .click();
    type(
      document.querySelector<HTMLInputElement>('input[name="name"]')!,
      "Ada"
    );
    // Shown and empty, the shipping fields are the server's to ask for.
    expect(form.checkValidity()).toBe(true);
    expect(adopted).toEqual([]);
  });
});

describe("a page that can't adopt the script's styles", () => {
  it("judges no condition: every field shows and asks for nothing, as with no script", async () => {
    const order = await page(ORDER, { styles: false });
    type(order.control("name"), "Ada");
    order.choice("method", "delivery").click();
    // Shown and empty, but the server alone asks for the shipping fields.
    expect(order.control("street").validity.valid).toBe(true);
    expect(order.form.checkValidity()).toBe(true);
    type(order.control("postcode"), "12345 nope");
    order.choice("method", "pickup").click();
    // Still in sight, so nothing the visitor typed is set aside.
    expect(order.control("postcode").value).toBe("12345 nope");
    expect(order.drawn).toBe(windowOf().document.body.innerHTML);
  });
});

/** A file picked in `input`, as a visitor picks one. */
function pickFile(input: HTMLInputElement, name: string): void {
  const win = windowOf();
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [new win.File(["x"], name, { type: "application/pdf" })],
  });
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
}

/** Asks the form to send, as its button does; whether a send went. */
function sendCounter(form: HTMLFormElement) {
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

describe("a send held while a file uploads", () => {
  it("is let go when the field is hidden and sent, never made again once the upload ends", async () => {
    const row = formOf([
      {
        type: "radio",
        name: "method",
        label: "How you get it",
        defaultValue: "pickup",
        options: [
          { value: "pickup", label: "Pick up" },
          { value: "delivery", label: "Delivery" },
        ],
      },
      {
        type: "file",
        name: "plan",
        label: "Floor plan",
        conditionalLogic: forDelivery,
      },
    ]);
    const on = await page(row);
    const counter = sendCounter(on.form);
    on.choice("method", "delivery").click();
    pickFile(on.control("plan"), "plan.pdf");
    // Must-be-found: the upload holds the send.
    counter.send();
    expect(counter.sent()).toBe(0);
    on.choice("method", "pickup").click();
    counter.send();
    expect(counter.sent()).toBe(1);
    uploads[0]?.done("file-1");
    // The visitor's one send went; the upload's end makes no other.
    expect(counter.sent()).toBe(1);
  });

  it("is made once the hidden field's upload fails, which no longer holds it", async () => {
    const row = formOf([
      {
        type: "radio",
        name: "method",
        label: "How you get it",
        defaultValue: "pickup",
        options: [
          { value: "pickup", label: "Pick up" },
          { value: "delivery", label: "Delivery" },
        ],
      },
      {
        type: "file",
        name: "plan",
        label: "Floor plan",
        conditionalLogic: forDelivery,
      },
    ]);
    const on = await page(row);
    const counter = sendCounter(on.form);
    on.choice("method", "delivery").click();
    pickFile(on.control("plan"), "plan.pdf");
    counter.send();
    expect(counter.sent()).toBe(0);
    // Hidden while its upload runs, and the upload then fails.
    on.choice("method", "pickup").click();
    uploads[0]?.failed();
    // The send the visitor asked for goes, once.
    expect(counter.sent()).toBe(1);
  });

  it("judges the fields reading the upload before the send is made again", async () => {
    const row = formOf([
      { type: "file", name: "plan", label: "Floor plan" },
      {
        type: "text",
        name: "notes",
        label: "Notes on the plan",
        required: true,
        conditionalLogic: when([{ field: "plan", comparison: "isNotEmpty" }]),
      },
    ]);
    const on = await page(row);
    const counter = sendCounter(on.form);
    pickFile(on.control("plan"), "plan.pdf");
    counter.send();
    expect(counter.sent()).toBe(0);
    uploads[0]?.done("file-1");
    // Uploaded, the plan shows the notes, which are asked for first.
    expect(on.hidden()).toEqual(new Set());
    expect(counter.sent()).toBe(0);
    expect(on.control("notes").validity.valid).toBe(false);
  });
});

describe("a file field whose upload failed", () => {
  it("holds no send while its field is hidden, and holds it again once it shows", async () => {
    const row = formOf([
      {
        type: "radio",
        name: "method",
        label: "How you get it",
        defaultValue: "pickup",
        options: [
          { value: "pickup", label: "Pick up" },
          { value: "delivery", label: "Delivery" },
        ],
      },
      {
        type: "file",
        name: "plan",
        label: "Floor plan",
        // Smaller than the file picked, so it is refused before it is sent.
        maxFileSize: 1,
        conditionalLogic: forDelivery,
      },
    ]);
    const on = await page(row);
    const win = windowOf();
    const input = on.control("plan");
    // Must-be-found: the uploads' part readies the field.
    expect(input.dataset.formsUpload).toBeDefined();
    on.choice("method", "delivery").click();
    Object.defineProperty(input, "files", {
      configurable: true,
      value: [
        new win.File(["too big"], "plan.pdf", { type: "application/pdf" }),
      ],
    });
    input.dispatchEvent(new win.Event("change", { bubbles: true }));
    /** Whether a send now is held. */
    const held = () => {
      const send = new win.Event("submit", { bubbles: true, cancelable: true });
      on.form.dispatchEvent(send);
      return send.defaultPrevented;
    };
    // Shown, the failed file holds the send, as it always has.
    expect(held()).toBe(true);
    on.choice("method", "pickup").click();
    const before = win.document.activeElement;
    expect(held()).toBe(false);
    // Nothing out of sight is focused.
    expect(win.document.activeElement).toBe(before);
    on.choice("method", "delivery").click();
    expect(held()).toBe(true);
  });
});

describe("the page and the server", () => {
  it.each(SHAPES)("hide the same fields: %s", async (_, fields, answers) => {
    const row = formOf(fields);
    const on = await page(row);
    // Must-be-found: some answer in the run changes what is hidden.
    const seen = new Set<string>();
    for (const answer of [() => undefined, ...answers]) {
      await answer(on);
      const hidden = on.hidden();
      seen.add([...hidden].sort().join());
      expect(hidden).toEqual((await serverJudges(row, on.form)).hidden);
    }
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe("a text answer on the page", () => {
  it("is kept as the server keeps it, case by case", () => {
    const cases = [
      "New  York",
      "  padded\tand\nbroken  ",
      "Hello <b>world</b>",
      "<script>alert(1)</script>",
      "hello <script",
      "hello <br/> world",
      "price < 100",
      "2 < 3 and 5 > 4",
      "<<b>img src=x onerror=alert(1)>",
      "&lt;script&gt;",
      "<!-- a comment --> after",
      "<?xml?>x",
      "a <",
      "",
    ];
    for (const text of cases) {
      expect(conditionText(text), JSON.stringify(text)).toBe(
        stripHtmlTags(text)
      );
    }
  });
});

describe("the rules the page carries", () => {
  it("are the server's own functions, each under its own name, so they call one another there", async () => {
    const served = await servedModule();
    // Must-be-found: the function the page asks, among the rest.
    expect(CONDITION_RULES).toContain(fieldsHiddenByCondition);
    for (const rule of CONDITION_RULES) {
      expect(rule.name, String(rule)).toMatch(/^[A-Za-z_$][\w$]*$/);
      expect(served).toContain(`const ${rule.name} = ${String(rule)};`);
    }
  });
});
