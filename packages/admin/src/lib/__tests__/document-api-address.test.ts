/**
 * A document's API address is under `/admin/api`, where the site mounts
 * Nextly's handlers; a Single is addressed by its slug alone.
 */
import { describe, expect, it } from "vitest";

import { documentApiAddress } from "../document-api-address";

describe("a document's API address", () => {
  it("names an entry by its collection and id", () => {
    expect(
      documentApiAddress({ collectionSlug: "posts", entryId: "abc123" })
    ).toBe("/admin/api/collections/posts/entries/abc123");
  });

  it("names a Single by its slug", () => {
    expect(
      documentApiAddress({ scope: "single", collectionSlug: "home" })
    ).toBe("/admin/api/singles/home");
  });
});
