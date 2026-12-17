/**
 * A plugin's permission on a collection's resource, naming the presets it is
 * for, reaches only the presets the collection is also opened to: the site's
 * closing of a collection, by its own `grants.presets` or the app's
 * `presetGrants`, narrows the plugin's naming too.
 *
 * Read through the seeder's own path (`presetDeclarationsOf` →
 * `presetReachOf` → `resolvePreset`), so a reach that skipped the collection's
 * opening shows here. Each case has its control: the collection's own `read`
 * permission, which the same opening decides.
 */
import { describe, expect, it } from "vitest";

import {
  presetDeclarationsOf,
  presetReachOf,
  type PresetDeclarationSource,
} from "../preset-reach";
import {
  ROLE_PRESETS,
  resolvePreset,
  type PresetPermission,
} from "../role-presets";

const summarizePosts: PresetPermission = {
  action: "summarize",
  resource: "posts",
  owner: "@acme/ai-writer",
};
const readPosts: PresetPermission = {
  action: "read",
  resource: "posts",
  owner: null,
};

/** The preset roles holding `permission` under `config`. */
function holders(
  config: PresetDeclarationSource,
  permission: PresetPermission
): string[] {
  const reach = presetReachOf({
    collectionSlugs: ["posts"],
    declarations: presetDeclarationsOf(config),
    grandfathered: new Map(),
  });
  return ROLE_PRESETS.filter(
    preset => resolvePreset(preset, [permission], reach).length === 1
  ).map(preset => preset.slug);
}

const pluginNamingAuthor = {
  contributes: {
    permissions: [
      { action: "summarize", resource: "posts", presets: ["author" as const] },
    ],
  },
};

describe("a plugin's permission on a collection, named for Author", () => {
  it("is not Author's while the collection is opened to Editor only", () => {
    const config: PresetDeclarationSource = {
      collections: [{ slug: "posts", grants: { presets: ["editor"] } }],
      plugins: [pluginNamingAuthor],
    };
    expect(holders(config, readPosts)).not.toContain("author");
    expect(holders(config, summarizePosts)).not.toContain("author");
  });

  it("is no preset's once the app closes the collection with presetGrants", () => {
    const config: PresetDeclarationSource = {
      collections: [{ slug: "posts", grants: { presets: ["author"] } }],
      plugins: [pluginNamingAuthor],
      presetGrants: { posts: [] },
    };
    expect(holders(config, readPosts)).toEqual([]);
    expect(holders(config, summarizePosts)).toEqual([]);
  });

  it("is Author's when the collection is opened to Author", () => {
    const config: PresetDeclarationSource = {
      collections: [{ slug: "posts", grants: { presets: ["author"] } }],
      plugins: [pluginNamingAuthor],
    };
    expect(holders(config, summarizePosts)).toEqual(["author"]);
  });

  it("follows the collection's opening whatever the case its resource is written in", () => {
    const config: PresetDeclarationSource = {
      collections: [{ slug: "posts", grants: { presets: ["editor"] } }],
      plugins: [
        {
          contributes: {
            permissions: [
              {
                action: "summarize",
                resource: "Posts",
                presets: ["author" as const],
              },
            ],
          },
        },
      ],
    };
    expect(
      holders(config, { ...summarizePosts, resource: "Posts" })
    ).not.toContain("author");
  });
});

describe("a permission the app's own config declares on a collection", () => {
  it("keeps the presets it names, whatever the collection is opened to", () => {
    // The collection's opening narrows only a plugin's naming: the app's own
    // declaration is the app's word, and reaches the presets it names as before.
    const config: PresetDeclarationSource = {
      collections: [{ slug: "posts", grants: { presets: ["editor"] } }],
      permissions: [
        { action: "export", resource: "posts", presets: ["admin"] },
      ],
    };
    expect(
      holders(config, { action: "export", resource: "posts", owner: "app" })
    ).toEqual(["admin"]);
  });
});
