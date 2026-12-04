// @vitest-environment jsdom
/**
 * A provider's radio and checkbox choices with the extras a form may give
 * them: a layout (columns, or side by side), a picture above each choice's
 * label (an image or an icon), and an "Other" choice with its own box.
 *
 * All of it is drawn on the server and works with no script: the layout and
 * the picture cards are CSS over plain inputs, and the Other box is always
 * shown beside its choice. A field with none of them is drawn exactly as
 * before.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type AnyBlockDefinition,
} from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  createStandaloneContext,
  type FormDrawing,
  type FormFieldDrawing,
  type PageContext,
  type PageForms,
} from "../context";
import { PageRenderer } from "../page-renderer";
import { createBlockResolver } from "../resolver";

import type { FormProps } from "./form";
import { FORM_CHOICE_CSS } from "./form-draw";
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

const PICKED: FormProps = { form: { provider: "acme-forms", ref: "survey" } };

/** A page holding one picked form whose fields are `fields`. */
async function drawn(
  fields: readonly FormFieldDrawing[],
  context: Partial<PageContext> = {}
): Promise<string> {
  const drawing: FormDrawing = {
    ref: "survey",
    title: "Survey",
    fields,
    submitText: "Send",
    afterSending: { kind: "message", message: "Thanks." },
    encoding: "urlencoded",
  };
  const forms: PageForms = {
    action: "/forms/send",
    document: "page:p1",
    returnTo: "/survey",
    describe: () => Promise.resolve(drawing),
  };
  return renderToHtml(
    <PageRenderer
      document={{
        formatVersion: DOCUMENT_FORMAT_VERSION,
        kind: "page",
        nodes: [
          {
            id: "form0",
            type: "core/form",
            version: 2,
            props: PICKED as Record<string, unknown>,
          },
        ],
      }}
      blocks={blocks}
      context={createStandaloneContext({ forms, ...context })}
    />
  );
}

const OPTIONS = [
  { value: "red", label: "Red" },
  { value: "blue", label: "Blue" },
];

/** The `<label>` holding the input of `name` sending `value`, whole. */
const choiceOf = (out: string, name: string, value: string): string =>
  new RegExp(
    `<label[^>]*>(?:(?!</label>).)*?<input[^>]*name="${name}"[^>]*value="${value}"[^>]*>.*?</label>`
  ).exec(out)?.[0] ?? "";

/** The element wrapping a field's choices, by its layout attribute. */
const choicesOf = (out: string): string | undefined =>
  /<div[^>]*data-nx-choices="([^"]+)"/.exec(out)?.[1];

describe("a choice field's layout", () => {
  it("draws its choices in the columns or the row the form chose", async () => {
    for (const layout of ["2-columns", "3-columns", "inline"] as const) {
      const out = await drawn([
        {
          name: "colour",
          label: "Colour",
          kind: "radio",
          options: OPTIONS,
          layout,
        },
      ]);
      expect(choicesOf(out), layout).toBe(layout);
      // Both choices are inside it, each still a label holding its control.
      const wrapper = /<div[^>]*data-nx-choices="[^"]+"[^>]*>.*?<\/div>/.exec(
        out
      )?.[0];
      expect(wrapper).toContain('value="red"');
      expect(wrapper).toContain('value="blue"');
      // The rules that lay it out are on the page, once.
      expect(out.split(FORM_CHOICE_CSS)).toHaveLength(2);
    }
  });

  it("lays columns out only on a form wide enough, and wraps a row", () => {
    // Columns from 640 px of form width, the width fields share rows at.
    expect(FORM_CHOICE_CSS).toMatch(
      /@container nx-form \(min-width:640px\)\{[^}]*\[data-nx-choices="2-columns"\]\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/
    );
    expect(FORM_CHOICE_CSS).toContain(
      '[data-nx-choices="3-columns"]{grid-template-columns:repeat(3,minmax(0,1fr))}'
    );
    // Side by side, wrapping onto the next line, each choice kept whole.
    expect(FORM_CHOICE_CSS).toContain(
      '[data-nx-choices="inline"]{display:flex;flex-wrap:wrap'
    );
  });

  it("draws a field with no extras exactly as before", async () => {
    const out = await drawn([
      { name: "colour", label: "Colour", kind: "radio", options: OPTIONS },
    ]);
    expect(choicesOf(out)).toBeUndefined();
    expect(out).not.toContain(FORM_CHOICE_CSS);
    expect(choiceOf(out, "colour", "red")).toBe(
      '<label class="nx-bp-core--form--choice"><input type="radio" class="nx-bp-core--form--tick" name="colour" value="red"/>Red</label>'
    );
  });
});

describe("a choice's picture", () => {
  const PICTURED = [
    { value: "red", label: "Red", image: "media-red" },
    { value: "blue", label: "Blue", image: "media-gone" },
  ];

  it("draws an image above the label, as decoration, beside a visible tick", async () => {
    const out = await drawn(
      [{ name: "colour", label: "Colour", kind: "radio", options: PICTURED }],
      {
        resolveMedia: id =>
          Promise.resolve(
            id === "media-red"
              ? { url: "/media/red.webp", width: 320, height: 240 }
              : null
          ),
      }
    );
    const red = choiceOf(out, "colour", "red");
    // The label names the choice, so the image says nothing more.
    expect(red).toMatch(
      /<img[^>]*src="\/media\/red.webp"[^>]*alt=""|<img[^>]*alt=""[^>]*src="\/media\/red.webp"/
    );
    expect(red).toContain('width="320"');
    expect(red).toContain('height="240"');
    // The native control stays, so a keyboard and a screen reader use it.
    expect(red).toMatch(/<input type="radio"[^>]*class="[^"]*--tick/);
    expect(red).toContain(">Red<");
    expect(red).toContain("data-nx-choice-card");
  });

  it("draws a choice whose image can't be read with its label alone", async () => {
    const out = await drawn(
      [{ name: "colour", label: "Colour", kind: "radio", options: PICTURED }],
      {
        resolveMedia: id =>
          id === "media-red"
            ? Promise.resolve({ url: "/media/red.webp" })
            : Promise.reject(new Error("unreadable")),
      }
    );
    const blue = choiceOf(out, "colour", "blue");
    expect(blue).not.toContain("<img");
    expect(blue).toContain(">Blue<");
    expect(blue).toMatch(/<input type="radio"[^>]*value="blue"/);
  });

  it("draws an icon above the label, hidden from screen readers", async () => {
    const out = await drawn(
      [
        {
          name: "extras",
          label: "Extras",
          kind: "checkbox",
          options: [
            { value: "milk", label: "Milk", icon: "lucide:milk" },
            { value: "sugar", label: "Sugar", icon: "lucide:missing" },
          ],
        },
      ],
      {
        resolveIcon: id =>
          Promise.resolve(
            id === "lucide:milk"
              ? {
                  id,
                  name: "milk",
                  body: '<path d="M0 0h1"/>',
                  viewBox: "0 0 24 24",
                  stroked: true,
                }
              : null
          ),
      }
    );
    const milk = choiceOf(out, "extras", "milk");
    expect(milk).toMatch(/<svg[^>]*aria-hidden="true"/);
    expect(milk).toContain('<path d="M0 0h1"/>');
    const sugar = choiceOf(out, "extras", "sugar");
    expect(sugar).not.toContain("<svg");
    expect(sugar).toContain(">Sugar<");
  });

  it("marks the chosen card and the focused one with rules that need no script", () => {
    expect(FORM_CHOICE_CSS).toContain("[data-nx-choice-card]:has(:checked)");
    expect(FORM_CHOICE_CSS).toContain(
      "[data-nx-choice-card]:has(:focus-visible)"
    );
  });
});

describe("an Other choice", () => {
  const OTHER = {
    label: "Something else",
    placeholder: "Please say",
    value: "__other",
    textName: "colour:other",
  };

  it("holds its box to the most a provider takes, so the browser stops a longer answer", async () => {
    const out = await drawn([
      {
        name: "colour",
        label: "Colour",
        kind: "radio",
        options: OPTIONS,
        other: { ...OTHER, maxLength: 200 },
      },
    ]);
    const box = /<input[^>]*name="colour:other"[^>]*>/.exec(out)?.[0] ?? "";
    // Must-be-found: the box is drawn.
    expect(box).toContain('type="text"');
    expect(box).toContain('maxLength="200"');
  });

  it("is the last choice, with its box beside it, always shown", async () => {
    const out = await drawn([
      {
        name: "colour",
        label: "Colour",
        kind: "radio",
        required: true,
        options: OPTIONS,
        other: OTHER,
      },
    ]);
    const tick = choiceOf(out, "colour", "__other");
    expect(tick).toContain("Something else");
    // Words typed in the box with nothing picked are an answer, which the
    // browser's own "pick one" would refuse before it is sent: a group
    // offering Other leaves "required" to the provider, and its label still
    // says it.
    expect(tick).not.toContain("required");
    expect(choiceOf(out, "colour", "red")).not.toContain("required");
    expect(out).toContain("(required)");
    // After the field's own choices.
    expect(out.indexOf('value="__other"')).toBeGreaterThan(
      out.indexOf('value="blue"')
    );
    const box = /<input[^>]*name="colour:other"[^>]*>/.exec(out)?.[0] ?? "";
    expect(box).toContain('type="text"');
    expect(box).toContain('placeholder="Please say"');
    expect(box).not.toContain("hidden");
    // Named by the Other choice's own words.
    const labelledBy = /aria-labelledby="([^"]+)"/.exec(box)?.[1];
    expect(labelledBy).toBeDefined();
    expect(out).toMatch(
      new RegExp(`id="${labelledBy ?? "-"}"[^>]*>Something else<`)
    );
  });

  it("is offered on a set of checkboxes too", async () => {
    const out = await drawn([
      {
        name: "colours",
        label: "Colours",
        kind: "checkbox",
        options: OPTIONS,
        other: { ...OTHER, textName: "colours:other" },
      },
    ]);
    expect(choiceOf(out, "colours", "__other")).toMatch(/type="checkbox"/);
    expect(out).toMatch(/<input[^>]*name="colours:other"/);
  });
});

describe("shuffled choices", () => {
  it("draws its choices in a wrapper the page's script orders, Other inside it last", async () => {
    const out = await drawn([
      {
        name: "colour",
        label: "Colour",
        kind: "radio",
        options: OPTIONS,
        shuffle: true,
        other: {
          label: "Something else",
          value: "__other",
          textName: "colour:other",
        },
      },
    ]);
    const wrapper =
      /<div data-nx-choices="list" data-nx-shuffle="">.*?<\/div><\/div>/.exec(
        out
      )?.[0] ?? "";
    // In the stored order as drawn: the script orders them, in its own shadow
    // tree, never moving these nodes.
    expect(wrapper.indexOf('value="red"')).toBeGreaterThan(-1);
    expect(wrapper.indexOf('value="blue"')).toBeGreaterThan(
      wrapper.indexOf('value="red"')
    );
    expect(wrapper.indexOf('value="__other"')).toBeGreaterThan(
      wrapper.indexOf('value="blue"')
    );
  });

  it("marks a choice kept in place for the script, inside a shuffled list only", async () => {
    const options = [
      { value: "red", label: "Red" },
      { value: "none", label: "None of these", keepInPlace: true },
    ];
    const shuffled = await drawn([
      {
        name: "colour",
        label: "Colour",
        kind: "radio",
        options,
        shuffle: true,
      },
    ]);
    expect(shuffled).toMatch(
      /<label class="[^"]*" data-nx-choice-kept=""><input type="radio" class="[^"]*" name="colour" value="none"/
    );
    expect(shuffled.match(/data-nx-choice-kept/g)).toHaveLength(1);
    // Not shuffled: drawn exactly as a list always was, the flag unread.
    const kept = await drawn([
      { name: "colour", label: "Colour", kind: "radio", options },
    ]);
    expect(kept).toContain('value="none"');
    expect(kept).not.toContain("data-nx-choice-kept");
  });

  it("draws a list that isn't shuffled as it always was", async () => {
    const out = await drawn([
      { name: "colour", label: "Colour", kind: "radio", options: OPTIONS },
    ]);
    // Must-be-found: the choices are drawn.
    expect(out).toContain('value="red"');
    expect(out).not.toContain("data-nx-shuffle");
    expect(out).not.toContain("data-nx-choices");
  });

  it("hides a shuffled list only while a script that runs is yet to order it, never in print", () => {
    // Hidden only where the page runs scripts, and only on a screen.
    expect(FORM_CHOICE_CSS).toContain(
      "@media screen and (scripting:enabled){[data-nx-shuffle]{opacity:0;animation:nx-choices-ordered 0s 1.5s forwards}}"
    );
    // Shown after a moment even if the script never orders it.
    expect(FORM_CHOICE_CSS).toContain(
      "@keyframes nx-choices-ordered{to{opacity:1}}"
    );
  });
});
