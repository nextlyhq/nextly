/**
 * Which provider forms a stored document places: each Form block naming a
 * provider's form, once, wherever it sits in the tree; nothing for the page
 * builder's own fields; and a document the walk could not read whole says
 * so, rather than passing for one that places nothing.
 */
import { DEFAULT_LIMITS } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { formRefOf, formUsageIndex, formUsageOf } from "./form-usage";

function form(provider: string, ref: string, id = `${provider}-${ref}`) {
  return {
    id,
    type: "core/form",
    version: 2,
    props: { form: { provider, ref } },
  };
}

function page(nodes: unknown[]) {
  return { formatVersion: 1, kind: "page", nodes };
}

describe("the provider forms a document places", () => {
  it("records each once, nested ones included, and no simple form", () => {
    const nested = {
      id: "section",
      type: "core/section",
      version: 1,
      props: {},
      slots: { children: [form("acme", "f2"), form("acme", "f1", "again")] },
    };
    const own = {
      id: "own",
      type: "core/form",
      version: 2,
      props: { form: { provider: "simple", ref: "" }, fields: [] },
    };
    const derived = formUsageOf(
      JSON.stringify(page([form("acme", "f1"), nested, own])),
      DEFAULT_LIMITS
    );
    expect(derived.complete).toBe(true);
    expect([...derived.ids].sort()).toEqual(
      [formRefOf("acme", "f1"), formRefOf("acme", "f2")].sort()
    );
  });

  it("says a document past the walk's bounds was not read whole", () => {
    const derived = formUsageOf(
      page([form("acme", "f1"), form("acme", "f2")]),
      { ...DEFAULT_LIMITS, maxNodes: 1 }
    );
    expect(derived.complete).toBe(false);
  });

  it("places nothing for a value that is not a document", () => {
    expect(formUsageOf("not json", DEFAULT_LIMITS)).toEqual({
      ids: [],
      complete: true,
    });
  });

  it("leaves out a reference longer than any form a provider hands out", () => {
    const derived = formUsageOf(
      page([form("acme", "x".repeat(600))]),
      DEFAULT_LIMITS
    );
    expect(derived.ids).toEqual([]);
  });

  it("asks for references by kind, so a marker is never counted as a form", () => {
    expect(formUsageIndex.whereReferencing(formRefOf("acme", "f1"))).toEqual({
      kind: { equals: "reference" },
      formRef: { equals: "acme:f1" },
    });
    const subject = {
      scope: "collection" as const,
      entity: "pages",
      entityKey: "p1",
      field: "content",
      locale: "",
      variant: "published" as const,
    };
    expect(formUsageIndex.isMarker(formUsageIndex.markerFor(subject))).toBe(
      true
    );
  });
});
