import { describe, expect, it } from "vitest";

import type { ApiCollection } from "@admin/types/entities";

import {
  belongsInCollectionsSection,
  hasCollectionsSection,
} from "../lib/has-collections-section";

const collection = (
  name: string,
  admin?: ApiCollection["admin"]
): ApiCollection => ({ name, admin }) as ApiCollection;

const ordinary = collection("posts");
const hidden = collection("secrets", { hidden: true });
const pluginOwned = collection("forms", { isPlugin: true });

/** No plugin claims a placement, which is the common case. */
const noPlacement = () => undefined;

const SETTLED = {
  isPending: false,
  isError: false,
  placementOf: noPlacement,
};

describe("belongsInCollectionsSection", () => {
  it("counts an ordinary collection", () => {
    expect(belongsInCollectionsSection(ordinary, noPlacement)).toBe(true);
  });

  it("never counts a hidden collection", () => {
    expect(belongsInCollectionsSection(hidden, noPlacement)).toBe(false);
  });

  /**
   * A plugin collection is here only when its plugin puts it here: one that
   * names no place is in no panel, so it keeps no section alive.
   */
  it("does not count a plugin collection that claims no placement", () => {
    expect(belongsInCollectionsSection(pluginOwned, noPlacement)).toBe(false);
  });

  it.each(["none", "plugins", "standalone", "settings"])(
    "does not count a plugin collection placed %s",
    placement => {
      expect(belongsInCollectionsSection(pluginOwned, () => placement)).toBe(
        false
      );
    }
  );

  it("counts a plugin collection placed here explicitly", () => {
    expect(belongsInCollectionsSection(pluginOwned, () => "collections")).toBe(
      true
    );
  });

  it("ignores placement entirely for a hidden plugin collection", () => {
    const hiddenPlugin = collection("forms", { isPlugin: true, hidden: true });
    expect(belongsInCollectionsSection(hiddenPlugin, () => "collections")).toBe(
      false
    );
  });
});

describe("hasCollectionsSection", () => {
  it("hides the entry from a reader who may not view collections", () => {
    expect(
      hasCollectionsSection(
        { canViewCollections: false },
        { ...SETTLED, permittedCollections: [ordinary] }
      )
    ).toBe(false);
  });

  it("shows the entry once a visible collection has resolved", () => {
    expect(
      hasCollectionsSection(
        { canViewCollections: true },
        { ...SETTLED, permittedCollections: [ordinary] }
      )
    ).toBe(true);
  });

  it("hides it when every permitted collection is hidden or placed away", () => {
    expect(
      hasCollectionsSection(
        { canViewCollections: true },
        { ...SETTLED, permittedCollections: [hidden] }
      )
    ).toBe(false);
  });

  it("hides it when the only permitted collection is a plugin's placed nowhere", () => {
    expect(
      hasCollectionsSection(
        { canViewCollections: true },
        {
          ...SETTLED,
          placementOf: () => "none",
          permittedCollections: [pluginOwned],
        }
      )
    ).toBe(false);
  });

  it("shows it while the answer is still loading", () => {
    expect(
      hasCollectionsSection(
        { canViewCollections: true },
        { ...SETTLED, isPending: true, permittedCollections: [] }
      )
    ).toBe(true);
  });

  /**
   * The arm that differs from the plugins section beside it. A FAILED query
   * cannot tell the rail whether this reader has collections, and hiding the
   * section would remove their only route to content they may see. The plugins
   * panel has a second destination for a settings manager and can afford to
   * decide; this one cannot.
   */
  it("shows it when the collections query failed", () => {
    expect(
      hasCollectionsSection(
        { canViewCollections: true },
        { ...SETTLED, isError: true, permittedCollections: [] }
      )
    ).toBe(true);
  });
});
