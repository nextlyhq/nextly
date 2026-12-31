// @vitest-environment jsdom
/**
 * The sidebar's menu stays kept on the device when the schema version moves
 * while the page is open. The move discards what was kept under the old
 * version, and a change to a field alone leaves the menu as drawn exactly as
 * it was, so nothing about the menu itself says to keep it again: the
 * relabelling has to.
 *
 * The twin case, a menu that is not drawn yet, keeps nothing either way, so
 * the menu seen after the move is the one written again, not one left over.
 */
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  confirmLabels,
  noteRememberedSchemaVersion,
  recallMenu,
  resetDeviceMemoryForTests,
} from "@admin/lib/device-memory/device-memory";
import type { ApiCollection } from "@admin/types/entities";

import { KeepSidebarMenu } from "../lib/remembered-menu";
import type { MainMenuItem } from "../sidebar-types";

const POSTS = { name: "posts", label: "Posts" } as ApiCollection;
const PRODUCTS = {
  name: "products",
  label: "Products",
  // Its group as the server answers it: the `sidebarGroup` slug, named.
  admin: { sidebarGroup: "shop", group: "Online shop" },
} as ApiCollection;

const lists = vi.hoisted(() => ({ collections: [] as unknown[] }));

vi.mock("@admin/hooks/useSidebarContentLists", () => ({
  useSidebarCollectionList: () => ({
    data: { items: lists.collections },
    items: lists.collections,
  }),
  useSidebarSingleList: () => ({ hasArrived: false, items: [] }),
}));
const RAIL: MainMenuItem[] = [
  { id: "dashboard", label: "Dashboard", icon: () => null, href: "/admin" },
];

function keep(settled: boolean) {
  return (
    <KeepSidebarMenu
      settled={settled}
      items={RAIL}
      hrefOf={item => item.href}
      standalonePlugins={[]}
      parts={{ collections: true, singles: false }}
    />
  );
}

beforeEach(() => {
  lists.collections = [POSTS];
  window.localStorage.clear();
  resetDeviceMemoryForTests();
  confirmLabels({ user: "u1", schemaVersion: "3", permissionVersion: "p" });
});

describe("the kept menu when the schema version moves", () => {
  it("is kept again under the new version", () => {
    render(keep(true));
    expect(recallMenu()?.collections).toEqual([
      { slug: "posts", label: "Posts" },
    ]);

    act(() => noteRememberedSchemaVersion("4"));

    expect(recallMenu()?.collections).toEqual([
      { slug: "posts", label: "Posts" },
    ]);
  });

  it("is not kept while the rail has not settled", () => {
    render(keep(false));
    act(() => noteRememberedSchemaVersion("4"));
    expect(recallMenu()).toBeUndefined();
  });
});

describe("the kept Content panel", () => {
  it("keeps the sub-heading each collection is listed under", () => {
    lists.collections = [POSTS, PRODUCTS];
    render(keep(true));

    // In the panel's order: the groups first, then the ungrouped.
    expect(recallMenu()?.collections).toEqual([
      {
        slug: "products",
        label: "Products",
        // Kept by the group's key, its name with case ignored, so the fold
        // remembered for it holds whichever spelling is shown.
        group: { slug: "online shop", label: "Online shop" },
      },
      { slug: "posts", label: "Posts" },
    ]);
  });
});

describe("the kept Content panel and removed collections", () => {
  it("leaves out a collection removed from code, as the live lists do", () => {
    // Drawn from what is kept while the live lists load, a removed collection
    // would stand among the everyday ones, then jump into the Removed fold.
    lists.collections = [
      POSTS,
      {
        id: "c-old",
        name: "journal",
        label: "Journal",
        removedFromCode: true,
        removedFromCodeState: { state: "not-dropped" },
      },
    ];
    render(keep(true));

    expect(recallMenu()?.collections).toEqual([
      { slug: "posts", label: "Posts" },
    ]);
  });
});
