/**
 * Each of the forms plugin's field types, as the page builder's Form block is
 * told to draw it.
 */
import { describe, expect, it } from "vitest";

import { storedHiddenValue } from "../config/hidden-prefill";
import { isSanitizedFieldType } from "../handlers/prepare-submission";
import { FILES_PER_FIELD } from "../handlers/visitor-upload";
import { BUILT_IN_FORM_FIELD_TYPES, type AnyFormField } from "../types";
import { BUILT_IN_VISITOR_WORDS } from "../utils/visitor-words";

import { answerTypesOf, describeField, FIELD_KINDS } from "./describe-fields";

const field = (type: string, extra: object = {}): AnyFormField =>
  ({ type, name: `${type}-answer`, label: `A ${type}`, ...extra }) as never;

describe("the plugin's field types, described", () => {
  it("maps every built-in type to a plain control", () => {
    // Must-be-found: the plugin's own list, so a type it gains is asked here.
    expect(BUILT_IN_FORM_FIELD_TYPES.length).toBeGreaterThanOrEqual(13);
    for (const type of BUILT_IN_FORM_FIELD_TYPES) {
      expect(FIELD_KINDS[type], type).toBeDefined();
      expect(describeField(field(type))?.kind, type).toBe(FIELD_KINDS[type]);
    }
    expect(FIELD_KINDS).toEqual({
      text: "text",
      email: "email",
      number: "number",
      phone: "tel",
      url: "url",
      textarea: "textarea",
      select: "select",
      checkbox: "checkbox",
      radio: "radio",
      file: "file",
      date: "date",
      time: "time",
      hidden: "hidden",
      consent: "checkbox",
    });
  });

  it("carries the label, help, placeholder, required, limits and options", () => {
    expect(
      describeField(
        field("number", {
          required: true,
          helpText: "In years.",
          placeholder: "30",
          validation: { min: 18, max: 120 },
        })
      )
    ).toEqual({
      name: "number-answer",
      label: "A number",
      kind: "number",
      required: true,
      help: "In years.",
      placeholder: "30",
      min: 18,
      max: 120,
    });
    expect(
      describeField(
        field("select", {
          options: [
            { value: "s", label: "Small" },
            { value: "", label: "Dropped" },
          ],
        })
      )?.options
    ).toEqual([{ value: "s", label: "Small" }]);
    expect(describeField(field("file", { accept: "image/*" }))?.accept).toBe(
      "image/*"
    );
    expect(
      describeField(field("text", { validation: { pattern: "[A-Z]+" } }))
        ?.pattern
    ).toBeDefined();
  });

  it("states a pattern the browser reads as the server does: matching part of the answer", () => {
    // The server tests `new RegExp(pattern)` against the answer, which passes
    // when any part of it matches. A browser's `pattern` must match the whole
    // value, compiled as `^(?:pattern)$` with the `v` flag, so the stated
    // pattern must accept the same answers.
    const browserAccepts = (pattern: string, answer: string): boolean => {
      const stated = describeField(
        field("text", { validation: { pattern } })
      )?.pattern;
      if (stated === undefined) return true;
      return new RegExp(`^(?:${stated})$`, "v").test(answer);
    };
    const serverAccepts = (pattern: string, answer: string): boolean =>
      new RegExp(pattern).test(answer);
    const cases: Array<[string, string]> = [
      ["@example\\.com$", "ada@example.com"],
      ["@example\\.com$", "ada@example.org"],
      ["[A-Z]+", "abcD"],
      ["[A-Z]+", "abcd"],
      ["^[0-9]{5}$", "12345"],
      ["^[0-9]{5}$", "123456"],
      ["^ab|cd$", "abzz"],
      ["^ab|cd$", "zzab"],
    ];
    for (const [pattern, answer] of cases) {
      expect([pattern, answer, browserAccepts(pattern, answer)]).toEqual([
        pattern,
        answer,
        serverAccepts(pattern, answer),
      ]);
    }
  });

  it("draws a Dropdown taking several answers as a group of checkboxes", () => {
    const described = describeField(
      field("select", {
        allowMultiple: true,
        options: [{ value: "a", label: "A" }],
      })
    );
    expect(described?.kind).toBe("checkbox");
    expect(described?.options).toEqual([{ value: "a", label: "A" }]);
  });

  it("labels a consent box with the words a visitor agrees to", () => {
    expect(
      describeField(
        field("consent", { agreementText: "I agree to the terms." })
      )?.label
    ).toBe("I agree to the terms.");
  });

  it("carries a condition as opaque data for the plugin's own script", () => {
    const conditionalLogic = {
      enabled: true,
      action: "show",
      operator: "AND",
      conditions: [{ field: "topic", comparison: "equals", value: "other" }],
    };
    expect(
      describeField(field("text", { conditionalLogic }))?.provider
    ).toEqual({ "forms-condition": JSON.stringify(conditionalLogic) });
    expect(
      describeField(
        field("text", {
          conditionalLogic: { ...conditionalLogic, enabled: false },
        })
      )
    ).not.toHaveProperty("provider");
  });

  it("carries each stored width, so the page draws the field at its share of a row", () => {
    for (const width of ["25%", "33%", "50%", "66%", "75%", "100%"]) {
      expect(describeField(field("text", { admin: { width } }))?.width).toBe(
        width
      );
    }
    // A choice field and a file are described at their width too.
    expect(
      describeField(field("select", { admin: { width: "50%" } }))?.width
    ).toBe("50%");
    expect(
      describeField(field("file", { admin: { width: "33%" } }))?.width
    ).toBe("33%");
  });

  it("carries no width where none is stored, or one that is not a share of a row", () => {
    expect(describeField(field("text"))).not.toHaveProperty("width");
    expect(describeField(field("text", { admin: {} }))).not.toHaveProperty(
      "width"
    );
    for (const width of ["40%", "half", "", 50]) {
      expect(
        describeField(field("text", { admin: { width } }))
      ).not.toHaveProperty("width");
    }
  });

  it("asks for a conditional field's requirement through the plugin's script and its server, never the browser's own check", () => {
    const described = describeField(
      field("text", {
        required: true,
        conditionalLogic: {
          enabled: true,
          action: "show",
          operator: "AND",
          conditions: [
            { field: "kind", comparison: "equals", value: "business" },
          ],
        },
      })
    );
    expect(described).not.toHaveProperty("required");
    // Asked for by the plugin's script while it shows, with the word a
    // screen reader hears after its label; the browser's own words refuse it.
    expect(described?.provider).toMatchObject({
      "forms-required": "Please check this answer.",
      "forms-required-said": "required",
    });
    // An unconditional required field is still required in the browser.
    expect(describeField(field("text", { required: true }))?.required).toBe(
      true
    );
  });

  it("asks for a required conditional set of checkboxes in the page's language, and nothing of an optional one", () => {
    const conditionalLogic = {
      enabled: true,
      action: "show",
      operator: "AND",
      conditions: [
        { field: "method", comparison: "equals", value: "delivery" },
      ],
    };
    const days = (extra: object) =>
      describeField(
        field("select", {
          allowMultiple: true,
          options: [{ value: "mon", label: "Monday" }],
          conditionalLogic,
          ...extra,
        }),
        undefined,
        BUILT_IN_VISITOR_WORDS.es
      );
    const required = days({ required: true });
    expect(required).not.toHaveProperty("required");
    expect(required?.provider).toMatchObject({
      "forms-required": BUILT_IN_VISITOR_WORDS.es?.atLeastOne,
      "forms-required-said": "obligatorio",
    });
    expect(days({})?.provider).not.toHaveProperty("forms-required");
  });

  it("tells the page which answers the server cleans of markup, by the server's own rule", () => {
    // Must-be-found: the server cleans some types and not others.
    expect(BUILT_IN_FORM_FIELD_TYPES.some(isSanitizedFieldType)).toBe(true);
    expect(BUILT_IN_FORM_FIELD_TYPES.every(isSanitizedFieldType)).toBe(false);
    const stored = BUILT_IN_FORM_FIELD_TYPES.map(type => field(type));
    const reader = field("text", {
      name: "reader",
      conditionalLogic: {
        enabled: true,
        action: "show",
        operator: "OR",
        conditions: stored.map(each => ({
          field: each.name,
          comparison: "isNotEmpty",
        })),
      },
    });
    const types = answerTypesOf(reader, stored, each => describeField(each));
    for (const each of stored) {
      expect(types?.[each.name]?.clean === true, each.type).toBe(
        isSanitizedFieldType(each.type)
      );
    }
  });

  it("leaves to the server a hidden field filled from the page wherever the server falls back to a stored value", () => {
    const reader = (name: string) =>
      field("text", {
        name: "reader",
        conditionalLogic: {
          enabled: true,
          action: "show",
          operator: "AND",
          conditions: [{ field: name, comparison: "isNotEmpty" }],
        },
      });
    for (const defaultValue of ["direct", "", "  ", 0, 7, undefined, null]) {
      const hidden = field("hidden", {
        name: "source",
        prefill: { source: "query", param: "ref" },
        defaultValue,
      });
      const types = answerTypesOf(reader("source"), [hidden], each =>
        describeField(each)
      );
      expect(types?.source?.stored === true, JSON.stringify(defaultValue)).toBe(
        storedHiddenValue(hidden) !== undefined
      );
    }
  });

  it("describes no type another plugin added, which no plain control draws", () => {
    expect(describeField(field("signature"))).toBeUndefined();
  });
});

describe("a file field's limits, described", () => {
  const UPLOADS = {
    maxFileSize: 10 * 1024 * 1024,
    allowedMimeTypes: ["application/pdf"],
  };

  it("states the largest file it takes: its own limit, never above the plugin's", () => {
    expect(
      describeField(field("file", { maxFileSize: 2048 }), UPLOADS)?.maxSize
    ).toBe(2048);
    expect(
      describeField(field("file", { maxFileSize: 50 * 1024 * 1024 }), UPLOADS)
        ?.maxSize
    ).toBe(UPLOADS.maxFileSize);
    expect(describeField(field("file"), UPLOADS)?.maxSize).toBe(
      UPLOADS.maxFileSize
    );
  });

  it("takes several files only where the field takes several", () => {
    expect(
      describeField(field("file", { multiple: true }), UPLOADS)?.maxFiles
    ).toBe(FILES_PER_FIELD);
    expect(describeField(field("file"), UPLOADS)).not.toHaveProperty(
      "maxFiles"
    );
  });

  it("states no file limits for any other field", () => {
    const text = describeField(field("text"), UPLOADS);
    expect(text).not.toHaveProperty("maxSize");
    expect(text).not.toHaveProperty("maxFiles");
  });
});

describe("a field's default, and a dropdown's empty choice, described", () => {
  const OPTIONS = [
    { value: "north", label: "North" },
    { value: "south", label: "South" },
  ];

  it("carries a choice field's default option as the author set it", () => {
    expect(
      describeField(
        field("select", { options: OPTIONS, defaultValue: "south" })
      )?.defaultValue
    ).toBe("south");
    expect(
      describeField(field("radio", { options: OPTIONS, defaultValue: "north" }))
        ?.defaultValue
    ).toBe("north");
    expect(
      describeField(
        field("select", {
          options: OPTIONS,
          allowMultiple: true,
          defaultValue: ["north", "south"],
        })
      )?.defaultValue
    ).toEqual(["north", "south"]);
  });

  it("carries every other field's default too, as the control takes it", () => {
    expect(
      describeField(field("text", { defaultValue: "Springfield" }))
        ?.defaultValue
    ).toBe("Springfield");
    expect(
      describeField(field("number", { defaultValue: 3 }))?.defaultValue
    ).toBe("3");
    expect(
      describeField(field("checkbox", { defaultValue: true }))?.defaultValue
    ).toBe(true);
  });

  it("carries no default for a consent box, a hidden field or a file", () => {
    // Consent is given by the visitor, never ticked for them; a hidden
    // field's value is read from the stored form when it is sent.
    for (const type of ["consent", "hidden", "file"]) {
      expect(
        describeField(field(type, { defaultValue: true })),
        type
      ).not.toHaveProperty("defaultValue");
    }
  });

  it("carries no default where none is set, or an empty one", () => {
    expect(
      describeField(field("select", { options: OPTIONS }))
    ).not.toHaveProperty("defaultValue");
    expect(
      describeField(field("text", { defaultValue: "" }))
    ).not.toHaveProperty("defaultValue");
  });

  it("carries a dropdown's placeholder, and says so only where it does not start empty", () => {
    const placed = describeField(
      field("select", { options: OPTIONS, placeholder: "Select a location" })
    );
    expect(placed?.placeholder).toBe("Select a location");
    expect(placed).not.toHaveProperty("startEmpty");
    expect(
      describeField(field("select", { options: OPTIONS, startEmpty: false }))
        ?.startEmpty
    ).toBe(false);
    // Only a single-choice dropdown has an empty first choice to leave out.
    expect(
      describeField(field("radio", { options: OPTIONS, startEmpty: false }))
    ).not.toHaveProperty("startEmpty");
  });
});

describe("a choice's description, described", () => {
  const PLANS = [
    {
      value: "hourly",
      label: "Pay by the hour",
      description: "Billed in 15-minute steps",
    },
    { value: "fixed", label: "Fixed price", description: "" },
  ];

  it("carries a radio list's and a several-choice dropdown's descriptions", () => {
    const expected = [
      {
        value: "hourly",
        label: "Pay by the hour",
        description: "Billed in 15-minute steps",
      },
      // An empty description is none.
      { value: "fixed", label: "Fixed price" },
    ];
    expect(describeField(field("radio", { options: PLANS }))?.options).toEqual(
      expected
    );
    expect(
      describeField(field("select", { options: PLANS, allowMultiple: true }))
        ?.options
    ).toEqual(expected);
  });

  it("carries none for a one-choice dropdown, whose options show one line", () => {
    expect(describeField(field("select", { options: PLANS }))?.options).toEqual(
      [
        { value: "hourly", label: "Pay by the hour" },
        { value: "fixed", label: "Fixed price" },
      ]
    );
  });
});

describe("a choice field's pictures, Other choice and layout, described", () => {
  const OPTIONS = [
    { label: "Red", value: "red", image: "media-red", icon: "lucide:heart" },
    { label: "Blue", value: "blue" },
  ];
  const radio = (extras: Record<string, unknown>) =>
    describeField({
      type: "radio",
      name: "colour",
      label: "Colour",
      options: OPTIONS,
      ...extras,
    } as AnyFormField);

  it("carries each choice's picture of the kind the field draws", () => {
    expect(radio({ choicePictures: "images" })?.options).toEqual([
      { value: "red", label: "Red", image: "media-red" },
      { value: "blue", label: "Blue" },
    ]);
    expect(radio({ choicePictures: "icons" })?.options).toEqual([
      { value: "red", label: "Red", icon: "lucide:heart" },
      { value: "blue", label: "Blue" },
    ]);
    // None asked for: words alone, whatever the choices keep.
    expect(radio({})?.options).toEqual([
      { value: "red", label: "Red" },
      { value: "blue", label: "Blue" },
    ]);
  });

  it("carries the layout, and nothing for a list", () => {
    expect(radio({ choiceLayout: "3-columns" })?.layout).toBe("3-columns");
    expect(radio({ choiceLayout: "list" })).not.toHaveProperty("layout");
    expect(radio({ choiceLayout: "diagonal" })).not.toHaveProperty("layout");
  });

  it("carries the Other choice, with what it sends and where its box posts", () => {
    expect(radio({ otherChoice: { label: "Something else" } })?.other).toEqual({
      label: "Something else",
      placeholder: "Please say",
      value: "__other",
      textName: "colour:other",
      // The most its answer may hold, which the box then holds the visitor to.
      maxLength: 200,
    });
    expect(radio({})).not.toHaveProperty("other");
  });

  it("gives a one-choice dropdown none of them", () => {
    const dropdown = describeField({
      type: "select",
      name: "colour",
      label: "Colour",
      options: OPTIONS,
      choicePictures: "images",
      choiceLayout: "inline",
      otherChoice: {},
    } as AnyFormField);
    expect(dropdown?.options).toEqual([
      { value: "red", label: "Red" },
      { value: "blue", label: "Blue" },
    ]);
    expect(dropdown).not.toHaveProperty("layout");
    expect(dropdown).not.toHaveProperty("other");
  });
});

describe("a choice field's shuffle and number of picks", () => {
  const days = (extras: Record<string, unknown>) =>
    describeField({
      type: "select",
      name: "days",
      label: "Days",
      helpText: "When you're free.",
      allowMultiple: true,
      options: [
        { label: "Mon", value: "mon" },
        { label: "Tue", value: "tue" },
        { label: "Wed", value: "wed" },
      ],
      ...extras,
    } as AnyFormField);

  it("says the rule under the label, and hands the script the numbers and its words", () => {
    const described = days({ choiceLimits: { min: 2, max: 3 } });
    expect(described?.help).toBe("When you're free. Choose 2 to 3.");
    expect(described?.provider).toEqual({
      "forms-picks-min": "2",
      "forms-picks-max": "3",
      "forms-picks-message": "Please choose 2 to 3.",
    });
    // Beside the field, when a send with no script is refused for it.
    expect(described?.refusal).toBe("Please choose 2 to 3.");
  });

  it("leaves a conditional field's count to the server, which knows if it shows", () => {
    const described = days({
      choiceLimits: { min: 2 },
      conditionalLogic: {
        enabled: true,
        action: "show",
        logic: "and",
        conditions: [{ field: "other", operator: "equals", value: "x" }],
      },
    });
    // The hint still says the rule; the browser is given no count to hold.
    expect(described?.help).toBe("When you're free. Choose at least 2.");
    expect(described?.provider).not.toHaveProperty("forms-picks-message");
  });

  it("gives an upper bound alone no reason of its own where none picked is refused too", () => {
    const described = days({ choiceLimits: { max: 2 }, required: true });
    expect(described?.help).toBe("When you're free. Choose up to 2.");
    expect(described).not.toHaveProperty("refusal");
  });

  it("orders a radio list's or a set of checkboxes' choices for each visitor where asked", () => {
    expect(days({ shuffleChoices: true })?.shuffle).toBe(true);
    expect(days({})).not.toHaveProperty("shuffle");
    // A one-choice dropdown's options are drawn by the browser, in order.
    expect(
      describeField({
        type: "select",
        name: "where",
        label: "Where",
        options: [{ label: "North", value: "north" }],
        shuffleChoices: true,
      } as AnyFormField)
    ).not.toHaveProperty("shuffle");
  });

  it("tells the block which choices keep their place, only while they are shuffled", () => {
    const kept = {
      options: [
        { label: "Mon", value: "mon" },
        { label: "Tue", value: "tue", keepInPlace: true },
        { label: "Wed", value: "wed", keepInPlace: false },
      ],
    };
    expect(days({ ...kept, shuffleChoices: true })?.options).toEqual([
      { label: "Mon", value: "mon" },
      { label: "Tue", value: "tue", keepInPlace: true },
      { label: "Wed", value: "wed" },
    ]);
    // Stored, unread, while the choices keep the stored order anyway.
    expect(days(kept)?.options).toEqual([
      { label: "Mon", value: "mon" },
      { label: "Tue", value: "tue" },
      { label: "Wed", value: "wed" },
    ]);
  });
});
