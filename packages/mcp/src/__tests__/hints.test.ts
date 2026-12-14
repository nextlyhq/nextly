/**
 * Every served tool's four hints, compared with what its operation's risk
 * level and effects say, from an expected table written out by hand rather
 * than computed by the code under test.
 */
import { describe, expect, it } from "vitest";

import { highestLevel, hintsFor } from "../hints";

import { fixtureToolSet } from "./fixtures";

/** The hints each fixture tool must carry: [readOnly, destructive, idempotent, openWorld]. */
const EXPECTED: Readonly<
  Record<string, readonly [boolean, boolean, boolean, boolean]>
> = {
  // read: changes nothing, so read-only and idempotent.
  find_entries: [true, false, true, false],
  get_entry: [true, false, true, false],
  list_tags: [true, false, true, false],
  get_thing: [true, false, true, false],
  get_renamed: [true, false, true, false],
  // read, but a raise rule can make a run a draft write: never read-only.
  get_raised: [false, false, true, false],
  // read, but each call spends AI budget: neither read-only nor idempotent.
  get_summary: [false, false, false, false],
  // draft: writes, so never read-only; idempotent only when it says so.
  create_draft: [false, false, false, false],
  update_draft: [false, false, true, false],
  // change: an update that can be undone, and a delete that destroys.
  update_thing: [false, false, true, false],
  delete_thing: [false, true, true, false],
  // change, raised to critical for some runs: hints follow the operation's
  // effects, whatever level a run reaches.
  update_published: [false, false, true, false],
  // critical: reaching outside the site is open-world.
  run_webhook: [false, false, false, true],
  purge_things: [false, true, false, true],
};

/** The tools that can reach critical, which the AI-app door never serves. */
const CRITICAL = ["purge_things", "run_webhook", "update_published"];

describe("hints from the risk level", () => {
  // Judged on the site's command door, which serves every level; the AI-app
  // door serves the same tools less the critical ones.
  it("covers every served tool, so no tool goes unchecked", () => {
    const names = (door: "site" | "chat"): string[] =>
      fixtureToolSet({}, door)
        .tools.map(tool => tool.name)
        .sort();
    expect(names("site")).toEqual(Object.keys(EXPECTED).sort());
    expect(names("chat")).toEqual(
      Object.keys(EXPECTED)
        .filter(name => !CRITICAL.includes(name))
        .sort()
    );
  });

  it("sets all four hints on every tool, each as the table says", () => {
    for (const tool of fixtureToolSet({}, "site").tools) {
      const [readOnlyHint, destructiveHint, idempotentHint, openWorldHint] =
        EXPECTED[tool.name] ?? [];
      // Exactly the four keys, each a boolean: none left to the protocol's defaults.
      expect(
        Object.keys(tool.definition.annotations ?? {}).sort(),
        tool.name
      ).toEqual([
        "destructiveHint",
        "idempotentHint",
        "openWorldHint",
        "readOnlyHint",
      ]);
      expect(tool.definition.annotations, tool.name).toEqual({
        readOnlyHint,
        destructiveHint,
        idempotentHint,
        openWorldHint,
      });
    }
  });

  it("never marks a read that destroys data as read-only", () => {
    expect(
      hintsFor({
        level: "read",
        effects: {
          destroys: true,
          idempotent: true,
          outside: false,
          spendsAi: false,
        },
      })
    ).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    });
  });

  it("follows the highest level any raise rule can reach", () => {
    expect(highestLevel({ level: "read" })).toBe("read");
    expect(
      highestLevel({
        level: "read",
        raise: [{ level: "draft" }, { level: "change" }],
      })
    ).toBe("change");
    expect(
      highestLevel({ level: "change", raise: [{ level: "critical" }] })
    ).toBe("critical");
    // A rule naming a lower level never lowers it.
    expect(highestLevel({ level: "change", raise: [{ level: "read" }] })).toBe(
      "change"
    );
  });

  it("marks a read idempotent even when the operation doesn't say so", () => {
    expect(
      hintsFor({
        level: "read",
        effects: {
          destroys: false,
          idempotent: false,
          outside: false,
          spendsAi: false,
        },
      })
    ).toEqual({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
  });
});
