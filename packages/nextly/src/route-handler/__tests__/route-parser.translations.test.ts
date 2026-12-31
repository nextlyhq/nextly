/**
 * The translation worklist and queue routes.
 *
 * The language is a QUERY parameter rather than a path segment, so the routes
 * are bare — the one sub-path is `fields`, the queue's own grain, named in the
 * path because it answers per field where the worklist answers per document.
 * That is the thing worth pinning: any other sub-path must not fall through to
 * either list, or `/api/translations/es` would quietly serve the whole
 * worklist while looking like it asked for one language — the same failure the
 * webhook reveal-secret route guards against.
 */
import { describe, it, expect } from "vitest";

import { parseRestRoute } from "../route-parser";

describe("translation worklist and queue routes", () => {
  it("parses the worklist read", () => {
    expect(parseRestRoute(["translations"], "GET")).toMatchObject({
      service: "translations",
      operation: "list",
      method: "getTranslationWorklist",
    });
  });

  it("parses the queue read at its own grain", () => {
    expect(parseRestRoute(["translations", "fields"], "GET")).toMatchObject({
      service: "translations",
      operation: "list",
      method: "getTranslationQueue",
    });
  });

  it("does not serve the worklist from a sub-path", () => {
    // `/api/translations/es` reads as "the Spanish worklist" and is not a route
    // this endpoint offers. Falling through would answer a question nobody
    // asked, for every language.
    expect(parseRestRoute(["translations", "es"], "GET")).not.toMatchObject({
      method: "getTranslationWorklist",
    });
    // And the queue serves from `fields` alone: any other word is no route.
    expect(parseRestRoute(["translations", "es"], "GET")).not.toMatchObject({
      method: "getTranslationQueue",
    });
  });

  it("does not serve the queue from a deeper path", () => {
    // Not a route at all: the parser answers its empty unknown, which the
    // route layer serves as not found.
    expect(parseRestRoute(["translations", "fields", "es"], "GET")).toEqual({});
  });

  it("is read-only", () => {
    // Nothing here writes. A POST that parsed would reach a handler with no
    // mutation behind it and answer 400 from the wrong layer.
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      expect(parseRestRoute(["translations"], method)).not.toMatchObject({
        method: "getTranslationWorklist",
      });
      expect(
        parseRestRoute(["translations", "fields"], method)
      ).not.toMatchObject({
        method: "getTranslationQueue",
      });
    }
  });
});
