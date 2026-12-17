/**
 * The limits the built-in blocks declare on their short texts, each on its
 * own prop, which the editor's field and a page's save both read: a button's
 * words 200 characters, a form field's label and each option 500, the
 * message after sending 1,000, an icon's screen-reader label 200. A button's
 * words are declared as an action's label, so the editor can advise a
 * shorter one.
 *
 * @module text-limits.test
 */
import type { PropSchema } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { button } from "./button";
import { form } from "./form";
import { icon } from "./icon";

/** A block's declared props; none where it declares none. */
function propsOf(block: {
  readonly props?: Readonly<Partial<Record<string, PropSchema>>> | undefined;
}): Readonly<Partial<Record<string, PropSchema>>> {
  return block.props ?? {};
}

/** A record's item schema, as a form's Fields declare it. */
function itemOf(schema: PropSchema | undefined): Record<string, PropSchema> {
  return (schema?.item ?? {}) as Record<string, PropSchema>;
}

describe("the short texts' declared limits", () => {
  it("holds a Form's Button text to 200, as an action's label", () => {
    expect(propsOf(form).submitText).toMatchObject({
      maxLength: 200,
      actionLabel: true,
    });
  });

  it("holds a form field's Label and each Option to 500", () => {
    const item = itemOf(propsOf(form).fields);
    expect(item.label?.maxLength).toBe(500);
    expect(item.options).toMatchObject({ type: "array", maxLength: 500 });
  });

  it("holds the After sending message to 1,000", () => {
    expect(propsOf(form).message?.maxLength).toBe(1000);
  });

  it("holds a Button block's Label to 200, as an action's label", () => {
    expect(propsOf(button).label).toMatchObject({
      maxLength: 200,
      actionLabel: true,
    });
  });

  it("holds an Icon's Screen reader label to 200", () => {
    expect(propsOf(icon).label?.maxLength).toBe(200);
  });

  it("limits no other text of these blocks", () => {
    // A heading, a link or a name sent with the form keeps the document's
    // own caps: only the texts above carry a limit of their own.
    const limited = [form, button, icon].flatMap(block =>
      Object.entries(propsOf(block)).flatMap(([name, schema]) => [
        ...(schema?.maxLength === undefined ? [] : [`${block.name}.${name}`]),
        ...Object.entries(itemOf(schema))
          .filter(([, each]) => each.maxLength !== undefined)
          .map(([each]) => `${block.name}.${name}.${each}`),
      ])
    );
    expect(limited.sort()).toEqual([
      "core/button.label",
      "core/form.fields.label",
      "core/form.fields.options",
      "core/form.message",
      "core/form.submitText",
      "core/icon.label",
    ]);
  });
});
