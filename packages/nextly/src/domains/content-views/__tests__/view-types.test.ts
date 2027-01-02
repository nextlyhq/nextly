/**
 * The types every View reads are the ones the reader's Content menu draws:
 * the menu's own arrangement, which leaves out a hidden type and a plugin's
 * collections placed outside Content, even though the registry rows the menu
 * was arranged from still hold them. The rows only say which of the drawn
 * types keep drafts. The menu read is stood in; `viewTypes` is the real one.
 */
import { describe, expect, it, vi } from "vitest";

import type { ContentMenu } from "../../content-menu/content-menu";
import { viewTypes } from "../view-rows";

const menu = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("../../content-menu/content-menu", () => ({
  readContentMenu: () => Promise.resolve(menu.current),
}));
vi.mock("../../../auth/entity-read-access", () => ({
  readAccessCaller: (caller: unknown) => caller,
}));

describe("viewTypes", () => {
  it("reads only the types the arranged menu draws, and of those the ones that keep drafts", async () => {
    menu.current = {
      collections: [
        { slug: "posts", status: true },
        { slug: "pages" },
        // A plugin's collection placed in its own rail item: in the rows,
        // left out of the menu's arrangement.
        { slug: "forms", status: true, admin: { isPlugin: true } },
      ],
      singles: [
        { slug: "homepage", status: true },
        { slug: "plugin-settings", status: true },
      ],
      groups: [
        {
          kind: "collections",
          items: [
            { kind: "collection", slug: "posts" },
            { kind: "collection", slug: "pages" },
          ],
        },
        { kind: "singles", items: [{ kind: "single", slug: "homepage" }] },
      ],
    } satisfies ContentMenu;

    const types = await viewTypes({ user: { id: "u1" } } as never);

    // 🔴 Never "forms" or "plugin-settings", which the panel does not draw.
    expect(types).toEqual({
      collections: ["pages", "posts"],
      singles: ["homepage"],
      draftCollections: ["posts"],
      draftSingles: ["homepage"],
    });
  });
});
