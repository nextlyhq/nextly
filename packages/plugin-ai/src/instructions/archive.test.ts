/**
 * What the package tells an archive about its data, read off the plugin's
 * own contributions: the instructions collection is content, which an
 * export or a copy to another site carries; the keys, the budgets, the
 * prices, the role mapping and the ledger are labelled `runtime`, which no
 * export carries (a backup of this site keeps some of them, never another
 * site). The export itself, run on a site holding all of them, is the
 * whole-site export's test.
 */
import type { PluginArchiveTable } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { BUDGETS_KEY } from "../budgets/store";
import { PRICES_KEY } from "../budgets/price-store";
import { ai } from "../index";
import { ROLE_SETTING_KEYS } from "../roles/store";

import { AI_INSTRUCTIONS_SLUG } from "./collection";

const archive = ai({
  providers: [
    { kind: "openai-compatible", id: "stub", baseURL: "http://localhost:9/v1" },
  ],
}).contributes?.archive;

/** A table the archive declares, or a failure naming it. */
function table(name: string): PluginArchiveTable {
  const declared = archive?.tables?.[name];
  if (declared === undefined) throw new Error(`no archive table ${name}`);
  return declared;
}

describe("what an archive is told of the AI package's data", () => {
  it("labels the instructions collection content, every field of it", () => {
    expect(archive?.collections?.[AI_INSTRUCTIONS_SLUG]).toEqual({
      label: "content",
    });
    // Nothing of it is derived (rebuilt rather than carried).
    expect(archive?.derived?.collections ?? []).not.toContain(
      AI_INSTRUCTIONS_SLUG
    );
  });

  it("labels every column of the keys and the ledger runtime, which no export carries", () => {
    for (const name of ["keys", "usage", "usage_monthly"]) {
      const labels = Object.values(table(name).labels);
      expect(labels.length, name).toBeGreaterThan(0);
      expect(new Set(labels), name).toEqual(new Set(["runtime"]));
    }
    // The keys never even reach a backup; the spend counters are rebuilt.
    expect(table("keys").keptInBackups).toBeUndefined();
    expect(archive?.derived?.tables).toContain("spend");
  });

  it("labels the budgets', the prices' and the role mapping's rows runtime, kept in this site's backups only", () => {
    const rows = table("settings").rows;
    for (const key of [BUDGETS_KEY, PRICES_KEY, ...ROLE_SETTING_KEYS]) {
      expect(rows?.labelFor(key), key).toEqual({
        label: "runtime",
        keptInBackups: true,
      });
    }
  });
});
