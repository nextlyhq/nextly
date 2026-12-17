/**
 * Leaving a document view for the document's own edit address.
 *
 * The way back keeps the language and drops only the view's own keys. A way
 * back that kept `section` would carry a key the form never reads onto its
 * address, and the leave guard, which treats the key as the view's, would then
 * count the next move between the two as staying where it was asked to leave.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clearDocumentViews,
  registerDocumentViews,
} from "@admin/lib/plugins/document-view-registry";

import { documentViewMount, withoutViewField } from "../document-view-mount";

beforeEach(() => {
  registerDocumentViews([
    { fieldType: "blocks", path: "builder", component: "@acme/pb#View" },
  ]);
});
afterEach(() => {
  clearDocumentViews();
});

describe("documentViewMount", () => {
  it("leaves for the edit address in the same language, without the view's own keys", () => {
    window.history.pushState(
      null,
      "",
      "/admin/collections/pages/1/builder?field=body&section=hero-1&locale=de"
    );
    const mount = documentViewMount(
      "collection",
      "pages",
      "builder",
      "/admin/collections/pages/1"
    );
    if (mount === undefined) throw new Error("the builder view is registered");

    mount.onExit();

    expect(`${window.location.pathname}${window.location.search}`).toBe(
      "/admin/collections/pages/1?locale=de"
    );
  });
});

describe("the fields a view's copy of the form body draws", () => {
  const fields = [
    { name: "title", type: "text" },
    { name: "layout", type: "blocks" },
    { type: "row", fields: [] },
  ];

  it("leaves out the view's own field, by its top-level name", () => {
    expect(withoutViewField(fields, "layout")).toEqual([
      { name: "title", type: "text" },
      { type: "row", fields: [] },
    ]);
  });

  it("keeps every field where the view's field is not a top-level one", () => {
    expect(withoutViewField(fields, undefined)).toEqual(fields);
  });

  it("leaves out the view's field from a past version's fields too, and has none where none is shown", () => {
    expect(withoutViewField(fields, "layout")).toHaveLength(2);
    expect(withoutViewField(null, "layout")).toBeNull();
  });
});
