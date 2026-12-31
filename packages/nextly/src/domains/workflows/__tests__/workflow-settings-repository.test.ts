/**
 * Reading several workflows' settings at once: a large set of workflows is
 * asked for in statement-sized runs, since each slug binds one parameter and
 * SQLite refuses a statement past 999 of them, and the runs' rows are merged.
 */
import { describe, expect, it } from "vitest";

import type { ReviewStatesDb } from "../review-state-repository";
import { readWorkflowsSettings } from "../workflow-settings-repository";

/** A database holding one settings row per slug, recording each IN list it is asked. */
function recording(): { db: ReviewStatesDb; asked: number[] } {
  const asked: number[] = [];
  const db = {
    select: async <T>(_table: string, options?: { where?: unknown }) => {
      const where = options?.where as {
        and: Array<{ value: string[] }>;
      };
      const slugs = where.and[0]!.value;
      asked.push(slugs.length);
      return slugs.map(workflow => ({
        workflow,
        settings: JSON.stringify({ emails: { approved: false } }),
        revision: 1,
      })) as T[];
    },
  } as unknown as ReviewStatesDb;
  return { db, asked };
}

describe("reading several workflows' settings", () => {
  it("asks in runs of at most 500 slugs, and answers every workflow", async () => {
    const { db, asked } = recording();
    const slugs = Array.from({ length: 1001 }, (_, n) => `wf-${n}`);
    const found = await readWorkflowsSettings(db, slugs);
    expect(asked).toEqual([500, 500, 1]);
    // Every workflow asked for and no other, not merely as many.
    expect([...found.keys()].sort()).toEqual([...slugs].sort());
    expect(found.get("wf-1000")?.settings.emails?.approved).toBe(false);
  });

  it("asks nothing for no workflows", async () => {
    const { db, asked } = recording();
    expect((await readWorkflowsSettings(db, [])).size).toBe(0);
    expect(asked).toEqual([]);
  });
});
