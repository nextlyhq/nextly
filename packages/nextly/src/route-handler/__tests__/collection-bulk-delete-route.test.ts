/**
 * The Schema Builder list's delete of several collections has a route of its own beside the
 * Builder's other calls, under the collections service, where every call that is about no entry
 * asks the schema-change grants a single delete asks.
 */
import { describe, expect, it } from "vitest";

import {
  isPublicEndpoint,
  parseRestRoute,
  requiresAuthOnly,
} from "../route-parser";

const route = (httpMethod: string, path: string) =>
  parseRestRoute(path.split("/").filter(Boolean), httpMethod);

describe("the collections' bulk delete route", () => {
  it("is the collections service's own delete, open to nobody without its grants", () => {
    const parsed = route("POST", "/collections/schema/bulk-delete");
    expect(parsed.service).toBe("collections");
    expect(parsed.method).toBe("bulkDeleteCollections");
    expect(parsed.operation).toBe("delete");
    expect(isPublicEndpoint("collections", "bulkDeleteCollections")).toBe(
      false
    );
    expect(requiresAuthOnly("collections", "bulkDeleteCollections")).toBe(
      false
    );
  });

  it("leaves a collection of that address, and an entries' bulk delete, as they were", () => {
    expect(route("GET", "/collections/schema/bulk-delete").method).toBe(
      "getCollection"
    );
    expect(route("POST", "/collections/schema/bulk-delete/apply").method).toBe(
      "applySchemaChanges"
    );
    expect(route("POST", "/collections/posts/entries/bulk-delete").method).toBe(
      "bulkDeleteEntries"
    );
  });
});
