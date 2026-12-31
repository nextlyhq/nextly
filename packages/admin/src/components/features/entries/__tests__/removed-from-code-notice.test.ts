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
      "To retire it, run npx nextly migrate:create retire_pages, then npx nextly migrate."
    );
    expect(said).not.toContain("nextly prune");
  });

  it("names nextly migrate and the file while a written drop is pending", () => {
    const said = text(pages, {
      state: "drop-pending",
      migration: "20261027_drop_pages.sql",
    });
    expect(said).toContain(
      "Run npx nextly migrate to apply 20261027_drop_pages.sql."
    );
    expect(said).not.toContain("migrate:create");
    expect(said).not.toContain("nextly prune");
  });

  it("says a half-retired one was left part-retired and names prune", () => {
    const said = text(banner, { state: "half-retired" });
    expect(said).toContain("An earlier release left it part-retired");
    expect(said).toContain("Run npx nextly prune, which lists what remains.");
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
      // Each way on with its own whole command, since the two record opposite things.
      expect(said).toContain(
        "Finish its remaining statements by hand, then run npx nextly migrate:resolve --applied 20261027_drop_pages.sql."
      );
      expect(said).toContain(
        "Or reverse the statements that ran, then run npx nextly migrate:resolve --failed-cleanup 20261027_drop_pages.sql and npx nextly migrate."
      );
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
    expect(said).toContain("Run npx nextly migrate to finish it.");
    expect(said).toContain("20261027_drop_banner.sql");
    expect(said).not.toContain("nextly prune");
    // Its table is gone, so it does not promise a read.
    expect(said).not.toContain("can be read");
  });

  it("says the table was lost outside a migration, and names migrate:status alone", () => {
    const said = text(pages, { state: "table-lost" });
    expect(said).toContain("lost outside a migration");
    expect(said).toContain("Run npx nextly migrate:status, which reports it.");
    expect(said).toContain(
      "If its content is still needed, restore the database from a backup. Otherwise it can stay: nothing is served from it."
    );
    expect(said).not.toContain("nextly prune");
    expect(said).not.toContain("migrate:create");
    expect(said).not.toMatch(/nextly migrate(?![:\w])/);
    expect(said).not.toContain("can be read");
  });

  it("writes every command whole, as a terminal in the project runs it", () => {
    // Each is offered to copy, so one that lacks what it needs is pasted and refused.
    const migration = "20261027_drop_pages.sql";
    const states: Parameters<typeof removedFromCodeNotice>[1][] = [
      { state: "not-dropped" },
      { state: "drop-pending", migration },
      { state: "attempt-stopped", migration, mainTablePresent: true },
      { state: "retirement-unfinished", migration },
      { state: "half-retired" },
      { state: "table-lost" },
      { state: "other" },
      undefined,
    ];
    const commands = states.flatMap(state => {
      const { step, ways = [] } = removedFromCodeNotice(
        { ...pages, slug: "site-pages" },
        state
      );
      return [step, ...ways]
        .flat()
        .flatMap(part =>
          typeof part !== "string" && "command" in part ? [part.command] : []
        );
    });
    expect([...new Set(commands)].sort()).toEqual([
      "npx nextly migrate",
      `npx nextly migrate:create retire_site_pages`,
      `npx nextly migrate:resolve --applied ${migration}`,
      `npx nextly migrate:resolve --failed-cleanup ${migration}`,
      "npx nextly migrate:status",
      "npx nextly prune",
    ]);
  });

  it.each([
    ["pages", "retire_pages"],
    ["site-pages", "retire_site_pages"],
    ["Site Pages", "retire_site_pages"],
    ["-pages-", "retire_pages"],
    ["pages'; rm -rf $HOME", "retire_pages_rm_rf_home"],
    ["\u30da\u30fc\u30b8", "retire"],
  ])(
    "names the migration retiring %j as migrate:create names a file",
    (slug, name) => {
      const { step } = removedFromCodeNotice(
        { ...pages, slug },
        { state: "not-dropped" }
      );
      expect(step).toContainEqual({
        command: `npx nextly migrate:create ${name}`,
      });
      expect(name).toMatch(/^[a-z0-9]+(_[a-z0-9]+)*$/);
    }
  );

  it("keeps a file's name one word of the command, whatever a person called it", () => {
    const { step, ways } = removedFromCodeNotice(pages, {
      state: "attempt-stopped",
      migration: "drop $pages now.sql",
      mainTablePresent: true,
    });
    expect(ways?.[0]).toContainEqual({
      command: 'npx nextly migrate:resolve --applied "drop \\$pages now.sql"',
    });
    // Named in the sentence as it is called.
    expect(step).toContainEqual({ code: "drop $pages now.sql" });
  });

  it("speaks to nobody as you, since whoever reads it may not be the one with a terminal", () => {
    const migration = "20261027_drop_pages.sql";
    for (const state of [
      { state: "not-dropped" },
      { state: "drop-pending", migration },
      { state: "attempt-stopped", migration, mainTablePresent: false },
      { state: "retirement-unfinished", migration },
      { state: "half-retired" },
      { state: "table-lost" },
      { state: "other" },
    ] as const) {
      expect(text(pages, state)).not.toMatch(/\byour?\b/i);
    }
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
