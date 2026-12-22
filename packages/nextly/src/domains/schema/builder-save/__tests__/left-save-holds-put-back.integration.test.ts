/**
 * An internal write that puts an entry back exactly as it was (`restoreEntry`) while a Builder save
 * the process left part-way stands unsettled (`helpers/left-save-fixture.ts`): it writes the whole
 * document, so it is refused as a write setting the held field is, naming the field, with nothing of
 * it written, and goes through once the save is settled.
 */
import { randomUUID } from "node:crypto";

import type { TestNextly } from "../../../../plugins/test-nextly";
import {
  prepareRestore,
  restoreEntry,
} from "../../../data/restore-write/restore-entry";
import type { RestoreWriteAnswer } from "../../../data/restore-write/types";
import { describe, expect, it, vi } from "vitest";

import {
  leftSaveHooks,
  leftSaveSuite,
  LEFT_SAVE_SUITES,
  killedAt,
} from "./helpers/left-save-fixture";

vi.mock("../../busy-table/run-unit", async original =>
  (await import("./helpers/stop-at-kill")).stoppingUnits(
    await original<typeof import("../../busy-table/run-unit")>()
  )
);
vi.mock("../../../i18n/migration/held-leaving-drops", async original =>
  (await import("./helpers/stop-at-kill")).stoppingCompanion(
    await original<
      typeof import("../../../i18n/migration/held-leaving-drops")
    >()
  )
);
vi.mock("../../services/drizzle-statement-executor", async original =>
  (await import("./helpers/stop-at-kill")).stoppingStatements(
    await original<typeof import("../../services/drizzle-statement-executor")>()
  )
);

leftSaveHooks();

describe.each(LEFT_SAVE_SUITES)(
  "an entry put back while a Builder save is left part-way ($dialect, $layout)",
  ({ dialect, perLanguage }) => {
    const {
      slug,
      boot,
      killRename,
      settle,
      rows,
      liveColumns,
      afterStatement,
      renames,
    } = leftSaveSuite({ dialect, perLanguage });

    /** An entry new to the collection under `name`, put back holding `values`, in its own transaction. */
    async function putBack(
      t: TestNextly,
      name: string,
      values: Record<string, unknown>
    ): Promise<RestoreWriteAnswer> {
      const when = new Date("2026-01-02T03:04:05.000Z");
      const entry = {
        kind: "collection" as const,
        slug,
        id: randomUUID(),
        createdAt: when,
        updatedAt: when,
        createdBy: null,
        firstPublishedAt: null,
        revision: 1,
        changedAt: null,
        changedBy: null,
        values: { title: name, slug: name, ...values },
        languages: {},
      };
      await prepareRestore([entry]);
      return t.adapter.transaction(tx =>
        restoreEntry(tx, entry, {
          runId: `run-${name}`,
          person: { id: "left-save-editor" },
        })
      );
    }

    it.runIf(dialect === "mysql")(
      "is refused naming the field a committed rename changed, whatever it holds, with nothing written; and goes through once settled",
      async () => {
        const t = await boot();
        // The control: the same write goes through where no save stands.
        expect(await putBack(t, "before", { heading: "h", note: "n" })).toEqual(
          { restored: true, id: expect.any(String) as string }
        );
        const standing = await rows(t);

        await killRename(t, afterStatement(renames("heading")));
        expect(await liveColumns(t), `killed at ${killedAt}`).toContain(
          "headline"
        );

        for (const values of [{ heading: "h", note: "n" }, { note: "n" }]) {
          await expect(putBack(t, "during", values)).rejects.toMatchObject({
            code: "BUILDER_SAVE_FIELD_UNSETTLED",
            publicMessage: expect.stringContaining('"heading"') as string,
          });
        }
        // The rename moved the value to its new column; no row came or changed beside it.
        expect(await rows(t)).toEqual(
          standing.map(row => row.replace('"heading":', '"headline":'))
        );

        await settle(t);
        expect(await putBack(t, "after", { headline: "h", note: "n" })).toEqual(
          { restored: true, id: expect.any(String) as string }
        );
      },
      600_000
    );
  }
);
