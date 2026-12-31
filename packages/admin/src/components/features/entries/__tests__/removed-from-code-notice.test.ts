/**
 * The words the admin uses for a collection or Single removed from code: the
 * entity named, the configuration it left, and the one next step its state
 * names — and only that step.
 */
import { describe, expect, it } from "vitest";

import {
  noticeAsText,
  removedEntityHasNoTable,
  removedFromCodeNotice,
  type RemovedEntity,
} from "../removed-from-code-notice";

const pages: RemovedEntity = {
  kind: "collection",
  label: "Pages",
  slug: "pages",
};
const banner: RemovedEntity = {
  kind: "single",
  label: "Banner",
  slug: "banner",
};

const text = (
  entity: RemovedEntity,
  state: Parameters<typeof removedFromCodeNotice>[1]
) => noticeAsText(removedFromCodeNotice(entity, state));

describe("removedFromCodeNotice", () => {
  it("names the entity and says it is no longer in the configuration", () => {
    expect(text(pages, { state: "not-dropped" })).toContain(
      "“Pages” is no longer in the configuration: nextly.config.ts does not declare the collection “pages”."
    );
    expect(text(banner, { state: "not-dropped" })).toContain(
      "does not declare the Single “banner”. It can be read, but not changed."
    );
  });

  /**
   * A departed plugin's entity is kept until someone chooses to drop it, so
   * the notice names the plugin and the way on, adding it back, and no step
   * that would retire its data.
   */
  it("names the plugin a departed plugin's entity came from, and adding it back", () => {
    const said = text(pages, { state: "plugin-removed", plugin: "@acme/shop" });
    expect(said).toContain(
      "“Pages” comes from the plugin “@acme/shop”, which is no longer in nextly.config.ts."
    );
    expect(said).toContain("Its entries can be read, but not changed.");
    expect(said).toContain(
      "To change them, add the plugin back to nextly.config.ts."
    );
    expect(said).not.toContain("migrate");
    expect(
      text(banner, { state: "plugin-removed", plugin: "@acme/shop" })
    ).toContain(
      "It can be read, but not changed. To change it, add the plugin back to nextly.config.ts."
    );
  });

  it("names migrate:create then migrate while its tables exist and nothing drops it", () => {
    const said = text(pages, { state: "not-dropped" });
    expect(said).toContain(
      "To retire it, run nextly migrate:create, then nextly migrate."
    );
    expect(said).not.toContain("nextly prune");
  });

  it("names nextly migrate and the file while a written drop is pending", () => {
    const said = text(pages, {
      state: "drop-pending",
      migration: "20261027_drop_pages.sql",
    });
    expect(said).toContain(
      "Run nextly migrate to apply 20261027_drop_pages.sql."
    );
    expect(said).not.toContain("migrate:create");
    expect(said).not.toContain("nextly prune");
  });

  it("says a half-retired one was left part-retired and names prune", () => {
    const said = text(banner, { state: "half-retired" });
    expect(said).toContain("An earlier release left it part-retired");
    expect(said).toContain("Run nextly prune, which lists what remains.");
    expect(said).not.toContain("migrate:create");
    // Its table is gone, so it does not promise a read.
    expect(said).not.toContain("can be read");
  });

  it("names migrate:resolve and the file while an attempt to apply the drop stopped", () => {
    for (const mainTablePresent of [true, false]) {
      const said = text(pages, {
        state: "attempt-stopped",
        migration: "20261027_drop_pages.sql",
        mainTablePresent,
      });
      expect(said).toContain("nextly migrate:resolve");
      expect(said).toContain("20261027_drop_pages.sql");
      // The ledger cannot tell a process that stopped from one still at work.
      expect(said).toContain("stopped, or is still running");
      expect(said).not.toContain("migrate:create");
      expect(said).not.toContain("nextly prune");
      // The attempt may have dropped a table the read needs.
      expect(said).not.toContain("can be read");
      expect(said.includes("Its entries cannot be changed.")).toBe(
        mainTablePresent
      );
    }
  });

  it("names nextly migrate while an applied drop's retirement is not finished", () => {
    const said = text(banner, {
      state: "retirement-unfinished",
      migration: "20261027_drop_banner.sql",
    });
    expect(said).toContain("Run nextly migrate");
    expect(said).toContain("20261027_drop_banner.sql");
    expect(said).not.toContain("nextly prune");
    // Its table is gone, so it does not promise a read.
    expect(said).not.toContain("can be read");
  });

  it("says the table was lost outside a migration, and names migrate:status alone", () => {
    const said = text(pages, { state: "table-lost" });
    expect(said).toContain("lost outside a migration");
    expect(said).toContain("nextly migrate:status");
    expect(said).not.toContain("nextly prune");
    expect(said).not.toContain("migrate:create");
    expect(said).not.toMatch(/nextly migrate(?![:\w])/);
    expect(said).not.toContain("can be read");
  });

  it("knows which states leave no main table to read", () => {
    const gone = (state: Parameters<typeof removedFromCodeNotice>[1]) =>
      removedEntityHasNoTable({
        removedFromCode: true,
        ...(state === undefined ? {} : { removedFromCodeState: state }),
      });
    const migration = "20261027_drop_pages.sql";
    expect(gone({ state: "half-retired" })).toBe(true);
    expect(gone({ state: "retirement-unfinished", migration })).toBe(true);
    expect(gone({ state: "table-lost" })).toBe(true);
    const stopped = { state: "attempt-stopped", migration } as const;
    expect(gone({ ...stopped, mainTablePresent: false })).toBe(true);
    expect(gone({ ...stopped, mainTablePresent: true })).toBe(false);
    expect(gone({ state: "not-dropped" })).toBe(false);
    expect(gone({ state: "drop-pending", migration })).toBe(false);
    expect(gone({ state: "other" })).toBe(false);
    expect(gone(undefined)).toBe(false);
  });

  it("names no retirement step it cannot vouch for in any other state", () => {
    const said = text(pages, { state: "other" });
    expect(said).toContain("nextly migrate:status");
    expect(said).not.toContain("migrate:create");
    expect(said).not.toContain("nextly prune");
  });
});
