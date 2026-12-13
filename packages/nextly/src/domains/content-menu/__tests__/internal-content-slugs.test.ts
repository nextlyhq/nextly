/**
 * Which collections and Singles the loaded configuration declares internal:
 * the site's own and every plugin's, a plugin's through the host's rename, and
 * nothing that is not declared `internal: true` — `admin.hidden` alone included.
 */
import { describe, expect, it } from "vitest";

import { internalContentSlugs } from "../internal-content-slugs";

/** A configuration as boot loads it, from the blocks this reads. */
function loaded(config: {
  collections?: object[];
  singles?: object[];
  plugins?: object[];
}) {
  return internalContentSlugs(config as never);
}

describe("internalContentSlugs", () => {
  it("names the site's own internal collections and Singles, and keeps the rest out", () => {
    const answer = loaded({
      collections: [
        { slug: "posts" },
        { slug: "audit-trail", internal: true },
        // Hidden from the navigation, but not internal: still a content type.
        { slug: "drafts", admin: { hidden: true } },
        { slug: "notes", internal: false },
      ],
      singles: [{ slug: "homepage" }, { slug: "sync-state", internal: true }],
    });

    expect(answer).toEqual({
      collections: ["audit-trail"],
      singles: ["sync-state"],
    });
  });

  it("names a plugin's internal collections, both contributed and top-level", () => {
    // Plain config objects, as a plugin hands them over without
    // `defineCollection`: nothing has turned `internal` into `admin.hidden`.
    const answer = loaded({
      plugins: [
        {
          name: "@acme/forms",
          contributes: {
            collections: [
              { slug: "forms" },
              { slug: "form-sends", internal: true },
            ],
          },
          collections: [{ slug: "form-uploads", internal: true }],
        },
      ],
    });

    expect(answer.collections).toEqual(["form-sends", "form-uploads"]);
    expect(answer.singles).toEqual([]);
  });

  it("names a plugin's internal Singles", () => {
    const answer = loaded({
      plugins: [
        {
          name: "@acme/forms",
          contributes: {
            singles: [
              { slug: "form-settings" },
              { slug: "form-cursor", internal: true },
            ],
          },
        },
      ],
    });

    expect(answer.singles).toEqual(["form-cursor"]);
    expect(answer.collections).toEqual([]);
  });

  it("names a renamed plugin entity by the slug the host registered it under", () => {
    const answer = loaded({
      plugins: [
        {
          name: "@acme/forms",
          renameMap: { "form-sends": "site-sends", "form-cursor": "cursor" },
          contributes: {
            collections: [{ slug: "form-sends", internal: true }],
            singles: [{ slug: "form-cursor", internal: true }],
          },
        },
      ],
    });

    // The declared slug names nothing the registry holds, so it is not listed.
    expect(answer).toEqual({
      collections: ["site-sends"],
      singles: ["cursor"],
    });
  });

  it("keeps a slug once when the booted configuration already carries it", () => {
    // Boot folds a plugin's contributions into the site's list under the
    // renamed slug; the plugin scan finds the same entity again.
    const answer = loaded({
      collections: [{ slug: "site-sends", internal: true }],
      plugins: [
        {
          name: "@acme/forms",
          renameMap: { "form-sends": "site-sends" },
          contributes: {
            collections: [{ slug: "form-sends", internal: true }],
          },
        },
      ],
    });

    expect(answer.collections).toEqual(["site-sends"]);
  });

  it("answers empty lists for a configuration that declares nothing", () => {
    expect(loaded({})).toEqual({ collections: [], singles: [] });
  });
});
