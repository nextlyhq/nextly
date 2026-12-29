/**
 * Settings validation, through the public entry point.
 *
 * The redirect rules are the reason this file exists: a form set to send
 * visitors somewhere, with nowhere recorded, saves cleanly and then fails at
 * submit time — where there is no author to tell. Validation is the only point
 * at which that is still a correctable mistake.
 */
import { describe, expect, it } from "vitest";

import { validateFormConfig } from "./validate-form";
import type { FormConfig } from "../types";

/** A form that is valid but for whatever `settings` the case supplies. */
function formWith(settings: Record<string, unknown>): FormConfig {
  return {
    name: "Contact",
    slug: "contact",
    fields: [{ type: "text", name: "message", label: "Message" }],
    settings,
  } as unknown as FormConfig;
}

const codes = (settings: Record<string, unknown>) =>
  validateFormConfig(formWith(settings)).errors.map(error => error.code);

describe("redirect settings", () => {
  it("accepts a form that shows a message", () => {
    expect(codes({ confirmationType: "message" })).toEqual([]);
  });

  it("requires a destination for a URL redirect", () => {
    expect(codes({ confirmationType: "redirect" })).toContain(
      "REDIRECT_URL_REQUIRED"
    );
    expect(
      codes({ confirmationType: "redirect", redirectUrl: "/thanks" })
    ).toEqual([]);
  });

  it("accepts a URL redirect that names a document instead", () => {
    expect(
      codes({
        confirmationType: "redirect",
        redirectRelation: { relationTo: "pages", value: "pg1" },
      })
    ).toEqual([]);
  });

  it("requires a page when the form redirects to one", () => {
    // The case that motivated the rule: this saved happily and then sent
    // nobody anywhere.
    expect(codes({ confirmationType: "relationship" })).toContain(
      "REDIRECT_PAGE_REQUIRED"
    );
  });

  it("accepts a page redirect that names its page", () => {
    expect(
      codes({
        confirmationType: "relationship",
        redirectPage: { relationTo: "pages", value: "pg1" },
      })
    ).toEqual([]);
  });

  it("does not ask a page redirect for a URL", () => {
    // The two options have separate requirements; reporting the URL rule here
    // would send an author to a field the option does not use.
    expect(codes({ confirmationType: "relationship" })).not.toContain(
      "REDIRECT_URL_REQUIRED"
    );
  });

  it("reports a valid form as valid", () => {
    const result = validateFormConfig(
      formWith({
        confirmationType: "relationship",
        redirectPage: { relationTo: "pages", value: "pg1" },
      })
    );
    expect(result.valid).toBe(true);
  });
});

describe("a choice field offering Other", () => {
  const fieldCodes = (field: Record<string, unknown>) =>
    validateFormConfig({
      name: "Survey",
      slug: "survey",
      fields: [field],
    } as unknown as FormConfig).errors.map(error => error.code);

  it("refuses a choice whose value is what the Other tick sends", () => {
    // The tick's value is folded into the typed answer, so a choice sending
    // it would be taken for Other.
    expect(
      fieldCodes({
        type: "radio",
        name: "colour",
        label: "Colour",
        otherChoice: {},
        options: [{ label: "Odd", value: "__other" }],
      })
    ).toContain("OTHER_VALUE_TAKEN");
    // The control: without Other, the value is an ordinary one.
    expect(
      fieldCodes({
        type: "radio",
        name: "colour",
        label: "Colour",
        options: [{ label: "Odd", value: "__other" }],
      })
    ).toEqual([]);
  });
});

describe("a choice kept in place", () => {
  const fieldCodes = (field: Record<string, unknown>) =>
    validateFormConfig({
      name: "Survey",
      slug: "survey",
      fields: [field],
    } as unknown as FormConfig).errors.map(error => error.code);
  const listCodes = (keepInPlace: unknown, shuffleChoices = true) =>
    fieldCodes({
      type: "radio",
      name: "answer",
      label: "Answer",
      shuffleChoices,
      options: [
        { label: "Yes", value: "yes" },
        { label: "None of the above", value: "none", keepInPlace },
      ],
    });

  it("takes a yes or a no", () => {
    expect(listCodes(true)).toEqual([]);
    expect(listCodes(false)).toEqual([]);
    expect(listCodes(undefined)).toEqual([]);
    // Kept, unread, while the list isn't shuffled.
    expect(listCodes(true, false)).toEqual([]);
  });

  it("refuses anything else, whether the list is shuffled or not", () => {
    for (const value of ["yes", 1, null, {}]) {
      expect(listCodes(value), JSON.stringify(value)).toEqual([
        "KEEP_IN_PLACE_INVALID",
      ]);
      expect(listCodes(value, false), JSON.stringify(value)).toEqual([
        "KEEP_IN_PLACE_INVALID",
      ]);
    }
  });
});

describe("a set of checkboxes asking for a number of picks", () => {
  const codes = (limits: unknown, more: Record<string, unknown> = {}) =>
    validateFormConfig({
      name: "Survey",
      slug: "survey",
      fields: [
        {
          type: "select",
          name: "days",
          label: "Days",
          allowMultiple: true,
          options: [
            { label: "Mon", value: "mon" },
            { label: "Tue", value: "tue" },
            { label: "Wed", value: "wed" },
          ],
          choiceLimits: limits,
          ...more,
        },
      ],
    } as unknown as FormConfig).errors.map(error => error.code);

  it("takes limits that can be met", () => {
    expect(codes({ min: 1, max: 3 })).toEqual([]);
    expect(codes({ min: 2 })).toEqual([]);
    expect(codes({ max: 2 })).toEqual([]);
    expect(codes({ min: 2, max: 2 })).toEqual([]);
    // Other counts as a choice too.
    expect(codes({ max: 4 }, { otherChoice: {} })).toEqual([]);
  });

  it("leaves the limits of a field taking one answer alone, which nothing reads", () => {
    // Kept from when it took several, and read again if it does once more.
    expect(codes({ min: 3, max: 2 }, { allowMultiple: false })).toEqual([]);
  });

  it("refuses limits that can't be met, or aren't whole numbers from one", () => {
    for (const limits of [
      { min: 3, max: 2 },
      { min: 0 },
      { max: 1.5 },
      { min: "2" },
      { max: 4 },
    ]) {
      expect(codes(limits), JSON.stringify(limits)).toEqual([
        "CHOICE_LIMITS_INVALID",
      ]);
    }
  });
});

describe("a hidden field filled from the page", () => {
  const codes = (prefill: unknown, type = "hidden") =>
    validateFormConfig({
      name: "Lead",
      slug: "lead",
      fields: [
        { type: "email", name: "email", label: "Email" },
        { type, name: "campaign", label: "Campaign", prefill },
      ],
    } as unknown as FormConfig).errors.map(error => error.code);

  it("takes every source the page can fill it from", () => {
    expect(codes({ source: "query", param: "utm_campaign" })).toEqual([]);
    expect(codes({ source: "query", param: "items[0].id" })).toEqual([]);
    for (const source of ["path", "title", "url", "referrer"]) {
      expect(codes({ source }), source).toEqual([]);
    }
  });

  it("refuses a source it doesn't know, or an address parameter without a usable name", () => {
    for (const prefill of [{ source: "cookie" }, "query", { param: "x" }]) {
      expect(codes(prefill), JSON.stringify(prefill)).toEqual([
        "PREFILL_SOURCE_INVALID",
      ]);
    }
    for (const param of [undefined, "", "a b", "x".repeat(101), 7]) {
      expect(codes({ source: "query", param }), String(param)).toEqual([
        "PREFILL_PARAM_INVALID",
      ]);
    }
  });

  it("leaves another type's kept setting alone, which nothing reads", () => {
    expect(codes({ source: "cookie" }, "text")).toEqual([]);
  });
});
