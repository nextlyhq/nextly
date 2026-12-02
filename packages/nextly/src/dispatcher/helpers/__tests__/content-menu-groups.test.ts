/**
 * The lists the admin reads answer each item's `admin.group` as its one
 * resolved Content menu group, naming a `sidebarGroup` slug through the
 * site's stored custom groups, and leave everything else as it was.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import { withContentMenuGroups } from "../content-menu-groups";

/** A settings service holding these custom groups, counting its reads. */
function registerCustomGroups(groups: { slug: string; name: string }[]) {
  const getSettings = vi.fn(async () => ({
    customSidebarGroups: JSON.stringify(groups),
  }));
  container.register("generalSettingsService", () => ({
    getSettings,
    getCustomSidebarGroups: (settings: { customSidebarGroups: string }) =>
      JSON.parse(settings.customSidebarGroups) as typeof groups,
  }));
  return getSettings;
}

afterEach(() => {
  container.clear();
});

describe("withContentMenuGroups", () => {
  it("answers admin.group as it is written", async () => {
    const [posts] = await withContentMenuGroups([
      { slug: "posts", admin: { group: "Blog", icon: "FileText" } },
    ]);
    expect(posts.admin).toEqual({ group: "Blog", icon: "FileText" });
  });

  it("answers a sidebarGroup alone as the name the site's custom groups give it", async () => {
    registerCustomGroups([{ slug: "blog", name: "Blog & News" }]);
    const [posts] = await withContentMenuGroups([
      { slug: "posts", admin: { sidebarGroup: "blog" } },
    ]);
    // The stored slug stays, for the readers that place an item by it.
    expect(posts.admin).toEqual({ sidebarGroup: "blog", group: "Blog & News" });
  });

  it("answers admin.group where both are set and differ", async () => {
    registerCustomGroups([{ slug: "blog", name: "Blog & News" }]);
    const [posts] = await withContentMenuGroups([
      { slug: "posts", admin: { group: "Marketing", sidebarGroup: "blog" } },
    ]);
    expect(posts.admin).toEqual({ group: "Marketing", sidebarGroup: "blog" });
  });

  it("shows an unnamed slug with a capital first letter when the settings cannot be read", async () => {
    const [posts] = await withContentMenuGroups([
      { slug: "posts", admin: { sidebarGroup: "shop" } },
    ]);
    expect(posts.admin).toEqual({ sidebarGroup: "shop", group: "Shop" });
  });

  it("lists a malformed stored custom group as if absent, rather than failing", async () => {
    container.register("generalSettingsService", () => ({
      getSettings: async () => ({}),
      getCustomSidebarGroups: () => [
        null,
        { slug: "blog", name: "Blog & News" },
      ],
    }));
    const [posts] = await withContentMenuGroups([
      { slug: "posts", admin: { sidebarGroup: "blog" } },
    ]);
    expect(posts.admin).toEqual({ sidebarGroup: "blog", group: "Blog & News" });
  });

  it("copies a row it changes and hands back the others untouched", async () => {
    const stored = { slug: "posts", admin: { sidebarGroup: "shop" } };
    const plain = { slug: "pages", admin: { icon: "File" } };
    const bare = { slug: "tags" };
    const [answered, pages, tags] = await withContentMenuGroups([
      stored,
      plain,
      bare,
    ]);
    expect(stored.admin).toEqual({ sidebarGroup: "shop" });
    expect(answered).not.toBe(stored);
    expect(pages).toBe(plain);
    expect(tags).toBe(bare);
  });

  it("reads the settings only when some row still sets sidebarGroup", async () => {
    const getSettings = registerCustomGroups([]);
    await withContentMenuGroups([{ slug: "posts", admin: { group: "Blog" } }]);
    expect(getSettings).not.toHaveBeenCalled();
    await withContentMenuGroups([
      { slug: "posts", admin: { sidebarGroup: "blog" } },
      { slug: "pages", admin: { sidebarGroup: "site" } },
    ]);
    expect(getSettings).toHaveBeenCalledTimes(1);
  });

  it("reads no settings when every sidebarGroup is outranked by group or names a built-in section", async () => {
    const getSettings = registerCustomGroups([]);
    const answered = await withContentMenuGroups([
      { slug: "posts", admin: { group: "Blog", sidebarGroup: "blog" } },
      { slug: "pages", admin: { sidebarGroup: "collections" } },
    ]);
    expect(getSettings).not.toHaveBeenCalled();
    expect(answered.map(row => row.admin)).toEqual([
      { group: "Blog", sidebarGroup: "blog" },
      { sidebarGroup: "collections" },
    ]);
  });
});
