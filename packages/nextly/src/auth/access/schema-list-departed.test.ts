/**
 * The schema list judges each collection it lists for a departed plugin from
 * the registry row the list already read, so a long list of Schema Builder
 * collections costs no registry read per collection.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { publishDeclaredEntities } from "../../domains/dynamic-collections/services/removed-from-code-writes";

import { schemaListed } from "./route-gate-adapters";

/** The registry rows the service would read, one at a time, counted. */
const registry = vi.hoisted(() => ({
  rows: {
    orders: "plugin:@acme/shop",
    drafts: "builder",
  } as Record<string, string>,
  read: vi.fn(),
}));

vi.mock("../../di/service-access", async importOriginal => ({
  ...(await importOriginal<object>()),
  getService: () => ({
    getCollectionBySlugForRead: registry.read,
    getCollectionBySlug: registry.read,
    getSingleBySlug: () => Promise.resolve(null),
  }),
}));

afterEach(() => {
  publishDeclaredEntities(undefined);
  registry.read.mockReset();
});

describe("the schema list's departure check", () => {
  it("answers from the rows the list read, reading the registry for none of them", async () => {
    publishDeclaredEntities({ collections: [], singles: [] });
    registry.read.mockImplementation((slug: string) =>
      Promise.resolve(
        slug in registry.rows ? { slug, source: registry.rows[slug] } : null
      )
    );
    const grants = ["orders", "drafts"].map(slug => ({
      slug: `read-${slug}`,
      action: "read",
      resource: slug,
    }));
    const listed = await schemaListed(
      {
        userId: "owner-1",
        permissions: grants.map(each => each.slug),
        grants,
        roles: [],
        authMethod: "api-key",
      },
      Object.entries(registry.rows).map(([slug, source]) => ({ slug, source })),
      { getRegisteredTarget: () => undefined }
    );
    // The departed plugin's collection is left out, the Schema Builder one
    // listed, and neither row is read a second time.
    expect(listed.map(each => each.slug)).toEqual(["drafts"]);
    expect(registry.read).not.toHaveBeenCalled();
  });
});
