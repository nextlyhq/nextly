/**
 * The Content menu group: `admin.group` as shown, `sidebarGroup` as its
 * deprecated alias named through the site's custom groups, `group` winning
 * where both are set, and the notes a development start gives.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  contentMenuGroupNotes,
  namedCustomGroups,
  resolveContentMenuGroup,
  warnAboutContentMenuGroups,
} from "../content-menu-group";

const customGroups = [{ slug: "blog", name: "Blog & News" }];

describe("resolveContentMenuGroup", () => {
  it("takes the group from admin.group, as it is written", () => {
    expect(resolveContentMenuGroup({ group: "my blog" }, customGroups)).toBe(
      "my blog"
    );
  });

  it("reads sidebarGroup alone by the name the site's custom groups give it", () => {
    expect(
      resolveContentMenuGroup({ sidebarGroup: "blog" }, customGroups)
    ).toBe("Blog & News");
  });

  it("shows an unnamed sidebarGroup slug with a capital first letter, as the panel did", () => {
    expect(
      resolveContentMenuGroup({ sidebarGroup: "shop" }, customGroups)
    ).toBe("Shop");
  });

  it("uses admin.group where both are set and differ", () => {
    expect(
      resolveContentMenuGroup(
        { group: "Marketing", sidebarGroup: "blog" },
        customGroups
      )
    ).toBe("Marketing");
  });

  it("places a sidebarGroup naming a built-in section under no group", () => {
    expect(
      resolveContentMenuGroup({ sidebarGroup: "collections" }, customGroups)
    ).toBeUndefined();
    expect(
      resolveContentMenuGroup({ sidebarGroup: "singles" }, customGroups)
    ).toBeUndefined();
  });

  it("answers a group without surrounding spaces, so two spellings are one group", () => {
    expect(resolveContentMenuGroup({ group: " Blog " }, customGroups)).toBe(
      "Blog"
    );
    expect(
      resolveContentMenuGroup(
        { group: "Blog & News ", sidebarGroup: "blog" },
        customGroups
      )
    ).toBe("Blog & News");
  });

  it("answers no group for nothing set, a blank group, or no admin options", () => {
    expect(resolveContentMenuGroup({}, customGroups)).toBeUndefined();
    expect(resolveContentMenuGroup(undefined, customGroups)).toBeUndefined();
    // A blank group says nothing, so the alias is still read.
    expect(
      resolveContentMenuGroup(
        { group: "  ", sidebarGroup: "blog" },
        customGroups
      )
    ).toBe("Blog & News");
  });
});

describe("contentMenuGroupNotes", () => {
  it("says nothing when every item uses group or no group", () => {
    expect(
      contentMenuGroupNotes(
        [
          { kind: "collection", slug: "posts", admin: { group: "Blog" } },
          { kind: "single", slug: "header" },
        ],
        customGroups
      )
    ).toEqual([]);
  });

  it("gives one deprecation note naming every item that still sets sidebarGroup", () => {
    const notes = contentMenuGroupNotes(
      [
        { kind: "collection", slug: "posts", admin: { sidebarGroup: "blog" } },
        { kind: "collection", slug: "pages", admin: { group: "Site" } },
        { kind: "single", slug: "footer", admin: { sidebarGroup: "site" } },
      ],
      customGroups
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain(
      "admin.sidebarGroup is deprecated in favor of admin.group"
    );
    expect(notes[0]).toContain('collection "posts", Single "footer"');
    expect(notes[0]).not.toContain('"pages"');
  });

  it("names an item whose two settings name different groups, and the group it is under", () => {
    const notes = contentMenuGroupNotes(
      [
        {
          kind: "collection",
          slug: "posts",
          admin: { group: "Marketing", sidebarGroup: "blog" },
        },
      ],
      customGroups
    );
    expect(notes).toHaveLength(2);
    expect(notes[1]).toBe(
      'The collection "posts" sets admin.group "Marketing" and admin.sidebarGroup "blog", ' +
        'which name different groups. It is listed under "Marketing"; remove sidebarGroup ' +
        "to silence this."
    );
  });

  it("does not call two settings naming the same group a conflict", () => {
    const notes = contentMenuGroupNotes(
      [
        {
          kind: "single",
          slug: "header",
          admin: { group: "Blog & News", sidebarGroup: "blog" },
        },
      ],
      customGroups
    );
    // Only the deprecation note: the slug's name is the group's name.
    expect(notes).toHaveLength(1);
  });
});

describe("contentMenuGroupNotes, when the two settings differ only in case", () => {
  it("calls them one group, as the Content menu lists them", () => {
    const notes = contentMenuGroupNotes(
      [
        {
          kind: "collection",
          slug: "posts",
          admin: { group: "blog & news", sidebarGroup: "blog" },
        },
      ],
      customGroups
    );
    // Only the deprecation note: "blog & news" and "Blog & News" are one group.
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("is deprecated in favor of admin.group");
  });
});

describe("warnAboutContentMenuGroups", () => {
  // Each test starts in a process that has said nothing yet.
  beforeEach(() => {
    delete (globalThis as unknown as Record<symbol, unknown>)[
      Symbol.for("nextly/deprecation-noticed")
    ];
  });

  const declared = {
    collections: [
      { slug: "posts", admin: { group: "Marketing", sidebarGroup: "blog" } },
    ],
    singles: [{ slug: "header", admin: { sidebarGroup: "blog" } }],
  };

  it("says each note once at a development start", async () => {
    const warn = vi.fn();
    await warnAboutContentMenuGroups(
      declared,
      async () => customGroups,
      warn,
      "development"
    );
    expect(warn.mock.calls.map(([message]) => message as string)).toEqual(
      contentMenuGroupNotes(
        [
          { kind: "collection", ...declared.collections[0] },
          { kind: "single", ...declared.singles[0] },
        ],
        customGroups
      ).map(note => `[nextly] ${note}`)
    );
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0][0]).toContain(
      'collection "posts", Single "header"'
    );
  });

  it("says a note once per process however often the start runs, and again once its words change", async () => {
    const warn = vi.fn();
    const readGroups = async () => customGroups;
    // `next dev` starts once per module graph, in one process.
    await warnAboutContentMenuGroups(declared, readGroups, warn, "development");
    await warnAboutContentMenuGroups(declared, readGroups, warn, "development");
    expect(warn).toHaveBeenCalledTimes(2);

    // A third item still setting sidebarGroup changes the deprecation note.
    await warnAboutContentMenuGroups(
      {
        ...declared,
        singles: [
          ...declared.singles,
          { slug: "footer", admin: { sidebarGroup: "blog" } },
        ],
      },
      readGroups,
      warn,
      "development"
    );
    expect(warn).toHaveBeenCalledTimes(3);
    expect(warn.mock.calls[2][0]).toContain(
      'collection "posts", Single "header", Single "footer"'
    );
  });

  it("says nothing at a production start or in a test run", async () => {
    const warn = vi.fn();
    const readCustomGroups = vi.fn(async () => customGroups);
    await warnAboutContentMenuGroups(
      declared,
      readCustomGroups,
      warn,
      "production"
    );
    await warnAboutContentMenuGroups(declared, readCustomGroups, warn, "test");
    expect(warn).not.toHaveBeenCalled();
    expect(readCustomGroups).not.toHaveBeenCalled();
  });

  it("reads no settings and says nothing when nothing sets sidebarGroup", async () => {
    const warn = vi.fn();
    const readCustomGroups = vi.fn(async () => customGroups);
    await warnAboutContentMenuGroups(
      { collections: [{ slug: "posts", admin: { group: "Blog" } }] },
      readCustomGroups,
      warn,
      "development"
    );
    expect(warn).not.toHaveBeenCalled();
    expect(readCustomGroups).not.toHaveBeenCalled();
  });
});

describe("namedCustomGroups", () => {
  it("keeps the well-formed custom groups a stored value holds, and skips the rest", () => {
    expect(
      namedCustomGroups([
        { slug: "blog", name: "Blog & News" },
        null,
        "shop",
        { slug: "shop" },
        { slug: 3, name: "Three" },
      ])
    ).toEqual([{ slug: "blog", name: "Blog & News" }]);
    expect(namedCustomGroups(null)).toEqual([]);
    expect(namedCustomGroups({ slug: "blog", name: "Blog" })).toEqual([]);
  });
});
