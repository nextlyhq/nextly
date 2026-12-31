/**
 * The types the visitors' files collection takes. Nextly refuses to start a
 * site whose collection of files lists a pattern, a malformed type, or a type
 * a browser runs, so a site's `uploads.allowedMimeTypes` must never pass one
 * through, while an exact type it names is taken.
 */
import { describe, expect, it } from "vitest";

import { formBuilder } from "../plugin";

import { formFileTypes } from "./files";

/** Core's spelling of a type a collection of files takes. */
const EXACT = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

describe("the types visitors' files may be", () => {
  it("adds each exact type the site allows, and no pattern, extension or runnable type", () => {
    const types = formFileTypes([
      "image/*",
      ".pdf",
      "Application/X-Custom ",
      "image/svg+xml",
      "text/html",
      "application/xml",
      "not a type",
    ]);
    expect(types).toContain("application/x-custom");
    expect(types).toContain("application/pdf");
    for (const refused of [
      "image/*",
      ".pdf",
      "image/svg+xml",
      "text/html",
      "application/xml",
      "not a type",
    ]) {
      expect(types).not.toContain(refused);
    }
    for (const type of types) expect(type).toMatch(EXACT);
  });

  it("gives the collection those types and the plugin's size limit", () => {
    const fb = formBuilder({
      uploads: {
        maxFileSize: 1234,
        allowedMimeTypes: ["application/x-custom"],
      },
    });
    const files = fb.collections.find(
      collection => collection.slug === "form-files"
    )?.files;
    expect(files?.visibility).toBe("private");
    expect(files?.maxSize).toBe(1234);
    expect(files?.accept).toContain("application/x-custom");
  });
});
