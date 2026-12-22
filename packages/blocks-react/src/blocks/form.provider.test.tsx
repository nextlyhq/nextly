// @vitest-environment jsdom
/**
 * A form picked from a provider, drawn on the published path: the page
 * renderer with a route's `ctx.forms`, and no script but the provider's.
 *
 * The provider here is a fake that answers as the contract says a provider
 * answers; the block knows only the description it gives.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type AnyBlockDefinition,
} from "@nextlyhq/blocks-engine";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  createStandaloneContext,
  type FormDrawing,
  type FormReference,
  type FormUnavailableDrawing,
  type PageForms,
} from "../context";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import { FORM_REFUSALS, FORM_SENT_MESSAGE, type FormProps } from "./form";
import { FORM_ROW_CSS } from "./form-draw";
import { coreBlocks } from "./index";

async function renderToHtml(element: ReactElement): Promise<string> {
  const stream = await renderToReadableStream(element, {
    onError(error) {
      throw error;
    },
  });
  await stream.allReady;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

const blocks = createBlockResolver(coreBlocks as AnyBlockDefinition[]);

/** A provider's contact form, as the contract describes one. */
const CONTACT: FormDrawing = {
  ref: "contact",
  title: "Contact",
  fields: [
    {
      name: "email",
      label: "Email",
      kind: "email",
      required: true,
      help: "We reply within a day.",
      placeholder: "you@example.com",
    },
    {
      name: "service",
      label: "Service",
      kind: "select",
      options: [
        { value: "design", label: "Design" },
        { value: "build", label: "Build" },
      ],
    },
    {
      name: "when",
      label: "When",
      kind: "time",
      // The provider's own script reads these; the block never does.
      provider: { "shown-if": "service=build", "nx-owned": "refused" },
    },
    { name: "brief", label: "Brief", kind: "file", accept: ".pdf" },
  ],
  submitText: "Request a quote",
  afterSending: { kind: "message", message: "Thanks, we'll be in touch." },
  encoding: "multipart",
};

/** A route's forms, with a fake provider answering `answer` for every form. */
function formsAnswering(
  answer: (form: FormReference) => Promise<FormDrawing | FormUnavailableDrawing>
): PageForms & { asked: FormReference[] } {
  const asked: FormReference[] = [];
  return {
    asked,
    action: "/admin/api/plugins/@nextlyhq/plugin-page-builder/forms/send",
    document: "page:p1",
    returnTo: "/quote",
    describe: form => {
      asked.push(form);
      return answer(form);
    },
  };
}

/** A published page holding forms with these props, drawn with `forms`. */
async function page(
  forms: PageForms | undefined,
  ...props: FormProps[]
): Promise<string> {
  return drawn({ forms }, ...props);
}

/** The same page, drawn where an author is looking. */
async function canvas(
  forms: PageForms,
  ...props: FormProps[]
): Promise<string> {
  return drawn({ forms, diagnostics: true }, ...props);
}

async function drawn(
  {
    forms,
    diagnostics,
  }: { forms: PageForms | undefined; diagnostics?: boolean },
  ...props: FormProps[]
): Promise<string> {
  return renderToHtml(
    <PageRenderer
      document={{
        formatVersion: DOCUMENT_FORMAT_VERSION,
        kind: "page",
        nodes: props.map((each, index) => ({
          id: `form${index}`,
          type: "core/form",
          version: 2,
          props: each as Record<string, unknown>,
        })),
      }}
      blocks={blocks}
      context={createStandaloneContext({
        ...(forms === undefined ? {} : { forms }),
        ...(diagnostics === undefined ? {} : { diagnostics }),
      })}
    />
  );
}

const PICKED: FormProps = { form: { provider: "acme-forms", ref: "contact" } };

/**
 * A radio choice with no description, exactly as the block drew one before
 * choices could carry one.
 */
const FIXED_PRICE_CHOICE =
  '<label class="nx-bp-core--form--choice"><input type="radio" class="nx-bp-core--form--tick" name="plan" value="fixed"/>Fixed price</label>';

describe("a provider's form on a published page", () => {
  it("is drawn on the server from the provider's description", async () => {
    const forms = formsAnswering(() => Promise.resolve(CONTACT));
    const out = await page(forms, PICKED);

    expect(forms.asked).toEqual([{ provider: "acme-forms", ref: "contact" }]);
    expect(out).toMatch(/<input[^>]*type="email"[^>]*>/);
    expect(out).toContain('placeholder="you@example.com"');
    expect(out).toContain('<option value="build">Build</option>');
    expect(out).toMatch(/<input[^>]*type="time"/);
    expect(out).toMatch(/<input[^>]*type="file"[^>]*accept=".pdf"/);
    expect(out).toContain(">Request a quote</button>");
    // A file travels only in a multipart post.
    // Attribute names are read without case; React writes this one `encType`.
    expect(out).toMatch(/enctype="multipart\/form-data"/i);
  });

  it("is drawn with the same parts as the simple form, so Style reaches both", async () => {
    const forms = formsAnswering(() => Promise.resolve(CONTACT));
    const provided = await page(forms, PICKED);
    const simple = await page(forms, {
      fields: [{ label: "Email", type: "email", required: true }],
    });
    const partsOf = (out: string): Set<string> =>
      new Set(out.match(/nx-bp-core--form--[a-z]+/g) ?? []);
    // Must-be-found: the simple form draws parts at all.
    expect(partsOf(simple).size).toBeGreaterThan(3);
    for (const part of partsOf(simple)) {
      expect(partsOf(provided), part).toContain(part);
    }
  });

  it("names each field's help and error slot from its control", async () => {
    const out = await page(
      formsAnswering(() => Promise.resolve(CONTACT)),
      PICKED
    );
    const email = out.match(/<input[^>]*name="email"[^>]*>/)?.[0] ?? "";
    const ids = /aria-describedby="([^"]+)"/.exec(email)?.[1]?.split(" ") ?? [];
    expect(ids).toHaveLength(2);
    const [help, error] = ids;
    expect(out).toMatch(
      new RegExp(`<p id="${help}"[^>]*>We reply within a day.</p>`)
    );
    // The slot a provider's own script writes the reason into: empty and
    // hidden until it does.
    expect(out).toMatch(
      new RegExp(
        `<p id="${error}"[^>]*data-nx-form-error=""[^>]*hidden=""></p>`
      )
    );
  });

  it("carries a hidden field's opaque values too", async () => {
    const out = await page(
      formsAnswering(() =>
        Promise.resolve({
          ...CONTACT,
          fields: [
            {
              name: "token",
              label: "Token",
              kind: "hidden",
              provider: { challenge: "token" },
            },
          ],
        })
      ),
      PICKED
    );
    const hidden =
      out.match(/<input[^>]*type="hidden"[^>]*name="token"[^>]*>/)?.[0] ?? "";
    expect(hidden).toContain('data-challenge="token"');
  });

  it("carries the provider's opaque values for its own script, never the page builder's names", async () => {
    const out = await page(
      formsAnswering(() => Promise.resolve(CONTACT)),
      PICKED
    );
    const when = out.match(/<input[^>]*name="when"[^>]*>/)?.[0] ?? "";
    expect(when).toContain('data-shown-if="service=build"');
    expect(when).not.toContain("data-nx-owned");
  });

  it("draws a file field a plain post sends, with no word of a script", async () => {
    const out = await page(
      formsAnswering(() =>
        Promise.resolve({
          ...CONTACT,
          fields: [
            ...CONTACT.fields,
            { name: "photos", label: "Photos", kind: "file", maxFiles: 3 },
          ],
        })
      ),
      PICKED
    );
    const brief = out.match(/<input[^>]*name="brief"[^>]*>/)?.[0] ?? "";
    const photos = out.match(/<input[^>]*name="photos"[^>]*>/)?.[0] ?? "";
    // Must-be-found: both controls are drawn at all.
    expect(brief).toContain('type="file"');
    expect(photos).toContain('type="file"');
    expect(out).not.toMatch(/JavaScript/);
    // Its error slot alone describes it: no note beside it.
    const ids = /aria-describedby="([^"]+)"/.exec(brief)?.[1]?.split(" ") ?? [];
    expect(ids).toHaveLength(1);
    // One file, or several where the field takes several.
    expect(brief).not.toMatch(/\smultiple/);
    expect(photos).toMatch(/\smultiple=""/);
  });

  it("names itself in the address it posts to when it carries a file", async () => {
    const forms = formsAnswering(() => Promise.resolve(CONTACT));
    const out = await page(forms, PICKED);
    const action = /<form[^>]*action="([^"]+)"/.exec(out)?.[1] ?? "";
    // So the receiver knows the form, and the most it may send, before it
    // reads a byte of the post.
    const url = new URL(
      action.replaceAll("&amp;", "&"),
      "https://site.example"
    );
    expect(url.pathname).toBe(
      "/admin/api/plugins/@nextlyhq/plugin-page-builder/forms/send"
    );
    expect(url.searchParams.get("_form")).toBe("page:p1");
    expect(url.searchParams.get("_node")).toBe("form0");
    expect(url.searchParams.get("_return")).toBe("/quote");
    // A form with no file posts to the bare address, as before.
    const plain = await page(
      formsAnswering(() =>
        Promise.resolve({
          ...CONTACT,
          fields: CONTACT.fields.filter(field => field.kind !== "file"),
          encoding: "urlencoded",
        })
      ),
      PICKED
    );
    expect(/<form[^>]*action="([^"]+)"/.exec(plain)?.[1]).toBe(
      "/admin/api/plugins/@nextlyhq/plugin-page-builder/forms/send"
    );
  });

  it("posts to the receiver as the simple form does", async () => {
    const out = await page(
      formsAnswering(() => Promise.resolve(CONTACT)),
      PICKED
    );
    expect(out).toContain(
      '<input type="hidden" name="_form" value="page:p1"/>'
    );
    expect(out).toContain('<input type="hidden" name="_node" value="form0"/>');
    expect(out).toContain('name="_hp"');
  });

  it("is sent with the form's own message, or the block's where it chose one", async () => {
    const forms = formsAnswering(() => Promise.resolve(CONTACT));
    const own = await page(forms, PICKED);
    expect(own).toMatch(
      /id="form-form0-sent"[^>]*>Thanks, we&#x27;ll be in touch\.</
    );
    const chosen = await page(forms, {
      ...PICKED,
      afterSending: "message",
      message: "Got it.",
    });
    expect(chosen).toMatch(/id="form-form0-sent"[^>]*>Got it\.</);
    // A form whose own setting is a page: the receiver sends the visitor
    // there, and the message is what shows if it cannot.
    const elsewhere = await page(
      formsAnswering(() =>
        Promise.resolve({
          ...CONTACT,
          afterSending: { kind: "page", href: "/thanks" },
        })
      ),
      PICKED
    );
    expect(elsewhere).toMatch(
      new RegExp(`id="form-form0-sent"[^>]*>${FORM_SENT_MESSAGE}<`)
    );
  });

  it("shows a closed form's own message, and nothing for a form that is gone", async () => {
    const closed = await page(
      formsAnswering(() =>
        Promise.resolve({
          unavailable: "closed",
          message: "Entries closed on Friday.",
        })
      ),
      PICKED
    );
    expect(closed).toContain("Entries closed on Friday.");
    expect(closed).not.toContain("<form");

    const closedSilently = await page(
      formsAnswering(() => Promise.resolve({ unavailable: "closed" })),
      PICKED
    );
    expect(closedSilently).toContain(
      FORM_REFUSALS.closed.replaceAll("'", "&#x27;")
    );

    const gone = await page(
      formsAnswering(() => Promise.resolve({ unavailable: "missing" })),
      PICKED
    );
    expect(gone).not.toContain("<form");
    expect(gone).not.toMatch(/error|placeholder/i);
  });

  it("draws an empty box for a form that is gone only where an author is looking", async () => {
    const gone = () =>
      formsAnswering(() => Promise.resolve({ unavailable: "missing" }));
    // The box the editor says "This form was deleted." over, in the block's
    // own classes so it takes the block's place.
    const shown = await canvas(gone(), PICKED);
    expect(shown).toMatch(
      /<div class="[^"]*nx-bt-core--form[^"]*" data-nx-form-unavailable="missing"><\/div>/
    );
    expect(shown).not.toContain("<form");
    // A visitor still gets nothing at all.
    expect(await page(gone(), PICKED)).not.toContain(
      "data-nx-form-unavailable"
    );
  });

  it("draws nothing, and no error, where the provider fails", async () => {
    const out = await page(
      formsAnswering(() => Promise.reject(new Error("down"))),
      PICKED
    );
    expect(out).not.toContain("<form");
    expect(out).not.toContain("down");
  });

  it("draws nothing where a field would be sent under a name the receiver keeps", async () => {
    const withField = (name: string) =>
      formsAnswering(() =>
        Promise.resolve({
          ...CONTACT,
          fields: [...CONTACT.fields, { name, label: "Extra", kind: "text" }],
        })
      );
    // Must-be-found: the same field under a name of its own is drawn.
    expect(await page(withField("form"), PICKED)).toContain('name="form"');
    for (const name of ["_form", "_hp", "_later"]) {
      // Drawn, its answer would be read as the receiver's own (the document
      // it was sent from, or the spam trap) and every send refused or lost.
      expect(await page(withField(name), PICKED), name).not.toContain("<form");
    }
  });

  it("draws nothing where the page has no receiver to describe it", async () => {
    expect(await page(undefined, PICKED)).not.toContain("<form");
  });
});

describe("a provider's own script", () => {
  const WITH_CHECK: FormDrawing = {
    ...CONTACT,
    script: { module: "/forms/bot-check.js", reason: "bot check" },
  };

  it("is added to a page that draws its form, once however many it draws", async () => {
    const out = await page(
      formsAnswering(() => Promise.resolve(WITH_CHECK)),
      PICKED,
      PICKED
    );
    const scripts = out.match(/<script[^>]*src="\/forms\/bot-check.js"[^>]*>/g);
    expect(scripts).toHaveLength(1);
    expect(scripts?.[0]).toContain('type="module"');
  });

  it("is added to no page that draws no such form", async () => {
    const withoutScript = await page(
      formsAnswering(() => Promise.resolve(CONTACT)),
      PICKED
    );
    const simple = await page(
      formsAnswering(() => Promise.resolve(WITH_CHECK)),
      { fields: [{ label: "Name" }] }
    );
    expect(withoutScript).not.toContain("<script");
    expect(simple).not.toContain("<script");
  });

  it("is never one that runs from its address", async () => {
    const out = await page(
      formsAnswering(() =>
        Promise.resolve({
          ...CONTACT,
          script: { module: "javascript:alert(1)", reason: "x" },
        })
      ),
      PICKED
    );
    expect(out).not.toContain("<script");
  });
});

describe("a provider's defaults and a dropdown's empty choice", () => {
  /** The page drawing CONTACT with `fields` in place of its own. */
  async function drawnWith(fields: FormDrawing["fields"]): Promise<string> {
    return page(
      formsAnswering(() =>
        Promise.resolve({ ...CONTACT, fields, encoding: "urlencoded" })
      ),
      PICKED
    );
  }
  const OPTIONS = [
    { value: "north", label: "North" },
    { value: "south", label: "South" },
  ];
  /** The `<select>` named `name`, whole. */
  const selectOf = (out: string, name: string): string =>
    new RegExp(`<select[^>]*name="${name}"[^>]*>.*?</select>`).exec(out)?.[0] ??
    "";

  it("draws a dropdown with neither as it always has: an empty Choose… first", async () => {
    const out = await drawnWith([
      { name: "where", label: "Where", kind: "select", options: OPTIONS },
    ]);
    // The markup a form saved before either setting is drawn with, exactly.
    expect(
      selectOf(out, "where").replace(
        / id="[^"]*"| aria-describedby="[^"]*"| class="[^"]*"/g,
        ""
      )
    ).toBe(
      '<select name="where"><option value="" selected="">Choose…</option><option value="north">North</option><option value="south">South</option></select>'
    );
  });

  it("draws the stored placeholder as the empty first choice", async () => {
    const out = await drawnWith([
      {
        name: "where",
        label: "Where",
        kind: "select",
        placeholder: "Select a location",
        options: OPTIONS,
      },
    ]);
    const select = selectOf(out, "where");
    expect(select).toContain(
      '<option value="" selected="">Select a location</option>'
    );
    expect(select).not.toContain("Choose…");
  });

  it("draws no empty choice where the dropdown does not start empty", async () => {
    const out = await drawnWith([
      {
        name: "where",
        label: "Where",
        kind: "select",
        placeholder: "Select a location",
        startEmpty: false,
        options: OPTIONS,
      },
    ]);
    const select = selectOf(out, "where");
    // Must-be-found: the dropdown is drawn with its options.
    expect(select).toContain('<option value="north"');
    expect(select).not.toContain('<option value=""');
    expect(select).not.toContain("Select a location");
  });

  it("preselects a dropdown's default option, its empty choice kept", async () => {
    const out = await drawnWith([
      {
        name: "where",
        label: "Where",
        kind: "select",
        defaultValue: "south",
        options: OPTIONS,
      },
    ]);
    const select = selectOf(out, "where");
    expect(select).toContain(
      '<option value="south" selected="">South</option>'
    );
    expect(select).toContain('<option value="">Choose…</option>');
  });

  it("ticks a Choice's, a group's and a lone checkbox's defaults, and fills a text field's", async () => {
    const out = await drawnWith([
      {
        name: "size",
        label: "Size",
        kind: "radio",
        defaultValue: "south",
        options: OPTIONS,
      },
      {
        name: "areas",
        label: "Areas",
        kind: "checkbox",
        defaultValue: ["north", "south"],
        options: OPTIONS,
      },
      {
        name: "news",
        label: "Send me news",
        kind: "checkbox",
        defaultValue: true,
      },
      {
        name: "city",
        label: "City",
        kind: "text",
        defaultValue: "Springfield",
      },
    ]);
    const input = (name: string, value?: string): string =>
      new RegExp(
        `<input[^>]*name="${name}"${value === undefined ? "" : `[^>]*value="${value}"`}[^>]*>`
      ).exec(out)?.[0] ?? "";
    // Must-be-found: each control is drawn.
    for (const found of [
      input("size", "north"),
      input("size", "south"),
      input("areas", "north"),
      input("news"),
      input("city"),
    ]) {
      expect(found).not.toBe("");
    }
    expect(input("size", "north")).not.toMatch(/\schecked/);
    expect(input("size", "south")).toMatch(/\schecked=""/);
    expect(input("areas", "north")).toMatch(/\schecked=""/);
    expect(input("areas", "south")).toMatch(/\schecked=""/);
    expect(input("news")).toMatch(/\schecked=""/);
    expect(input("city")).toContain('value="Springfield"');
  });

  it("ticks and fills nothing where no default is set", async () => {
    const out = await drawnWith([
      { name: "size", label: "Size", kind: "radio", options: OPTIONS },
      { name: "news", label: "Send me news", kind: "checkbox" },
      { name: "city", label: "City", kind: "text" },
    ]);
    expect(out).toMatch(/<input[^>]*name="size"/);
    expect(out).not.toMatch(/\schecked/);
    expect(/<input[^>]*name="city"[^>]*>/.exec(out)?.[0]).not.toContain(
      "value="
    );
  });
});

describe("a choice's description", () => {
  const PLANS = [
    {
      value: "hourly",
      label: "Pay by the hour",
      description: "Billed in 15-minute steps",
    },
    { value: "fixed", label: "Fixed price" },
  ];
  async function drawnWith(fields: FormDrawing["fields"]): Promise<string> {
    return page(
      formsAnswering(() =>
        Promise.resolve({ ...CONTACT, fields, encoding: "urlencoded" })
      ),
      PICKED
    );
  }
  /** The `<label>` holding the input of `name` sending `value`, whole. */
  const choiceOf = (out: string, name: string, value: string): string =>
    new RegExp(
      `<label[^>]*>(?:(?!</label>).)*?<input[^>]*name="${name}"[^>]*value="${value}"[^>]*>.*?</label>`
    ).exec(out)?.[0] ?? "";

  it("draws it under the choice's label, read with its control", async () => {
    const out = await drawnWith([
      { name: "plan", label: "Plan", kind: "radio", options: PLANS },
    ]);
    const hourly = choiceOf(out, "plan", "hourly");
    const id = /<span id="([^"]+)"[^>]*>Billed in 15-minute steps<\/span>/.exec(
      hourly
    )?.[1];
    // Must-be-found: the description is drawn, inside the choice.
    expect(id).toBeDefined();
    expect(hourly).toMatch(
      new RegExp(
        `<span class="[^"]*nx-bp-core--form--choice-label[^"]*">Pay by the hour<span id="${id}" class="[^"]*nx-bp-core--form--choice-description[^"]*" aria-hidden="true">`
      )
    );
    // The control is described by it; hidden from the label's words, so a
    // screen reader says it once, as the description, not in the name too.
    const described = /<input[^>]*aria-describedby="([^"]+)"/.exec(hourly)?.[1];
    expect(described?.split(" ")[0]).toBe(id);
  });

  it("draws a checkbox group's descriptions the same way", async () => {
    const out = await drawnWith([
      { name: "plans", label: "Plans", kind: "checkbox", options: PLANS },
    ]);
    expect(choiceOf(out, "plans", "hourly")).toContain(
      ">Billed in 15-minute steps</span>"
    );
  });

  it("keeps a choice with no description exactly as it was drawn", async () => {
    const out = await drawnWith([
      { name: "plan", label: "Plan", kind: "radio", options: PLANS },
    ]);
    expect(choiceOf(out, "plan", "fixed")).toBe(FIXED_PRICE_CHOICE);
    expect(choiceOf(out, "plan", "fixed")).not.toContain("<span");
  });

  it("gives each copy's descriptions ids of their own", async () => {
    const forms = formsAnswering(() =>
      Promise.resolve({
        ...CONTACT,
        fields: [
          { name: "plan", label: "Plan", kind: "radio", options: PLANS },
        ],
        encoding: "urlencoded",
      })
    );
    const out = await page(forms, PICKED, PICKED);
    const ids = [...out.matchAll(/<span id="([^"]+)"[^>]*>Billed in/g)].map(
      match => match[1]
    );
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });
});

/** The width below which every surface stacks a form's fields, shared. */
const { stackBelowPx } = JSON.parse(
  // Resolved as a path: a jsdom file's global URL is jsdom's, which Node's
  // file reading refuses.
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../../admin/src/lib/forms/field-width-cases.json"
    ),
    "utf8"
  )
) as { stackBelowPx: number };

describe("a provider's fields at their widths", () => {
  /** Full name and Email at half width, Message across the form. */
  const WIDTHS: FormDrawing = {
    ...CONTACT,
    encoding: "urlencoded",
    fields: [
      { name: "full-name", label: "Full name", kind: "text", width: "50%" },
      { name: "email", label: "Email", kind: "email", width: "50%" },
      { name: "message", label: "Message", kind: "textarea" },
    ],
  };
  const parse = (out: string) =>
    new DOMParser().parseFromString(out, "text/html");
  /** The row element a field's control is drawn in, or null. */
  const rowOf = (doc: Document, name: string) =>
    doc.querySelector(`[name="${name}"]`)?.closest("[data-nx-form-row]") ??
    null;

  it("draws two 50% fields in one row and a full-width field after it", async () => {
    const doc = parse(
      await page(
        formsAnswering(() => Promise.resolve(WIDTHS)),
        PICKED
      )
    );
    const row = rowOf(doc, "full-name") as HTMLElement | null;
    expect(row).not.toBeNull();
    expect(rowOf(doc, "email")).toBe(row);
    expect(rowOf(doc, "message")).toBeNull();
    expect(row?.style.getPropertyValue("--nx-form-row")).toBe("50fr 50fr");
    // The row sits among the form's own parts, in its body, so a sent form
    // hides it with the rest of its fields.
    expect(row?.parentElement?.hasAttribute("data-nx-form-body")).toBe(true);
    expect(doc.querySelector("form")?.hasAttribute("data-nx-form-widths")).toBe(
      true
    );
    // In field order: the row, then Message.
    const order = [...doc.querySelectorAll("input, textarea")]
      .map(each => each.getAttribute("name"))
      .filter(name => ["full-name", "email", "message"].includes(name ?? ""));
    expect(order).toEqual(["full-name", "email", "message"]);
  });

  it("carries the row rules: side by side from the shared width of form, stacked below it", async () => {
    const out = await page(
      formsAnswering(() => Promise.resolve(WIDTHS)),
      PICKED
    );
    // Hoisted by React once per page, named in `data-href`; React draws
    // styles of one precedence as one element, naming each key it holds.
    expect(out).toMatch(/<style[^>]*data-href="[^"]*\bnx-form-rows\b[^"]*"/);
    expect(FORM_ROW_CSS).toContain(
      `@container nx-form (min-width:${stackBelowPx}px){[data-nx-form-row]{grid-template-columns:var(--nx-form-row)}}`
    );
    // The form is the width its rows read; below it, a row is one column.
    // A form sized by its content keeps a floor, rather than collapsing to
    // nothing as a container's content-free width would.
    expect(FORM_ROW_CSS).toContain(
      "form[data-nx-form-widths]{container:nx-form/inline-size;min-inline-size:min(100%,20rem)}"
    );
    expect(FORM_ROW_CSS).toContain(
      "[data-nx-form-row]{display:grid;gap:inherit;align-items:start}"
    );
  });

  it("draws a form with no widths as before: no row, no row rules", async () => {
    const out = await page(
      formsAnswering(() => Promise.resolve(CONTACT)),
      PICKED
    );
    expect(out).not.toContain("data-nx-form-row");
    expect(out).not.toContain("data-nx-form-widths");
    expect(out).not.toContain("nx-form-rows");
    // A field set to the full width stands alone too.
    const alone = await page(
      formsAnswering(() =>
        Promise.resolve({
          ...WIDTHS,
          fields: [
            { name: "a", label: "A", kind: "text", width: "100%" },
            { name: "c", label: "C", kind: "text" },
          ],
        })
      ),
      PICKED
    );
    expect(alone).not.toContain("data-nx-form-row");
  });

  it("draws a half-width field alone at half the width, as the preview and the admin do", async () => {
    const doc = parse(
      await page(
        formsAnswering(() =>
          Promise.resolve({
            ...WIDTHS,
            fields: [
              { name: "a", label: "A", kind: "text", width: "100%" },
              { name: "b", label: "B", kind: "text", width: "50%" },
              { name: "c", label: "C", kind: "text" },
            ],
          })
        ),
        PICKED
      )
    );
    const row = rowOf(doc, "b") as HTMLElement | null;
    expect(row).not.toBeNull();
    expect(row?.style.getPropertyValue("--nx-form-row")).toBe("50fr 50fr");
    expect(rowOf(doc, "a")).toBeNull();
    expect(rowOf(doc, "c")).toBeNull();
  });

  it("draws a hidden input after its row, never splitting it or taking a column", async () => {
    const doc = parse(
      await page(
        formsAnswering(() =>
          Promise.resolve({
            ...WIDTHS,
            fields: [
              { name: "first", label: "First", kind: "text", width: "50%" },
              { name: "source", label: "Source", kind: "hidden" },
              { name: "last", label: "Last", kind: "text", width: "50%" },
            ],
          })
        ),
        PICKED
      )
    );
    const row = rowOf(doc, "first") as HTMLElement | null;
    expect(row).not.toBeNull();
    expect(rowOf(doc, "last")).toBe(row);
    expect(row?.style.getPropertyValue("--nx-form-row")).toBe("50fr 50fr");
    // One of the form's own parts, in its body, just after the row it came in.
    const source = doc.querySelector('[name="source"]');
    expect(rowOf(doc, "source")).toBeNull();
    expect(source?.parentElement?.hasAttribute("data-nx-form-body")).toBe(true);
    expect(row?.nextElementSibling).toBe(source);
  });

  it("leaves what a script draws after a hidden input across the form, not in a row's column", async () => {
    // Shaped as a bot check comes: the provider's hidden input is last, after
    // a row the visible fields do not fill, and its script puts a widget
    // straight after that input.
    const doc = parse(
      await page(
        formsAnswering(() =>
          Promise.resolve({
            ...WIDTHS,
            fields: [
              { name: "name", label: "Name", kind: "text", width: "75%" },
              {
                name: "token",
                label: "Bot check",
                kind: "hidden",
                provider: { challenge: "token" },
              },
            ],
          })
        ),
        PICKED
      )
    );
    const row = rowOf(doc, "name") as HTMLElement | null;
    expect(row?.style.getPropertyValue("--nx-form-row")).toBe("75fr 25fr");
    const token = doc.querySelector('[name="token"]') as HTMLInputElement;
    const widget = doc.createElement("div");
    token.after(widget);
    expect(widget.closest("[data-nx-form-row]")).toBeNull();
    expect(widget.parentElement?.hasAttribute("data-nx-form-body")).toBe(true);
  });
});
