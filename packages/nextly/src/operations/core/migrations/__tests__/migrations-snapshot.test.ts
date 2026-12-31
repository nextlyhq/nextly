/**
 * `nextly migrations snapshot`'s declaration: the question its plan makes (`localQuestion`), in
 * both of its forms and not at all with nothing to record; what a no says to do, as the run path
 * answers it; and no `migrate:snapshot` alias anywhere in core's list.
 */
import { describe, expect, it } from "vitest";

import { ACCOUNTING_DECLINED } from "../../../../domains/schema/migrate/accounting-snapshot";
import type { OperationPlan } from "../../../definition";
import { askBeforeLocalRun } from "../../../run/cli-local-question";
import { CORE_OPERATIONS } from "../../index";
import { MIGRATIONS_OPERATIONS } from "../index";

const [SNAPSHOT] = MIGRATIONS_OPERATIONS;

/** A plan carrying `target`, as the operation's own plan does. */
const planOf = (target: OperationPlan["target"]): OperationPlan => ({
  id: "0190a000-0000-7000-8000-000000000000",
  fingerprint: "sha256:0",
  level: "change",
  effects: {
    destroys: false,
    idempotent: true,
    outside: false,
    spendsAi: false,
  },
  steps: ["Write a migration that changes nothing"],
  triggers: [],
  target,
});

describe("nextly migrations snapshot's question", () => {
  it("is the declared operation, project work with a dry run", () => {
    expect(SNAPSHOT?.id).toBe("migrations.snapshot");
    expect(SNAPSHOT?.command).toEqual(["migrations", "snapshot"]);
    expect(SNAPSHOT?.permission.kind).toBe("project");
    expect(SNAPSHOT?.dryRun).toBe(true);
  });

  it("asks whether the migrations named make exactly the differences listed", () => {
    expect(
      SNAPSHOT?.localQuestion?.(
        planOf({
          migrations: ["20260101_000000_000_add_summary.sql"],
          differences: ["Add column summary to dc_posts"],
        })
      )?.question
    ).toBe(
      "Do 20260101_000000_000_add_summary.sql make exactly these changes?"
    );
  });

  it("with no difference listed, asks whether their effects are already recorded", () => {
    expect(
      SNAPSHOT?.localQuestion?.(
        planOf({
          migrations: ["20260101_000000_000_add_summary.sql"],
          differences: [],
        })
      )?.question
    ).toBe(
      "Are their effects already in the newest snapshot and the configuration?"
    );
  });

  it("asks nothing where nothing is to be recorded", () => {
    expect(SNAPSHOT?.localQuestion?.(planOf({}))).toBeUndefined();
  });

  it("declining writes nothing and says what to do", async () => {
    const ended = await askBeforeLocalRun(
      SNAPSHOT!,
      planOf({
        migrations: ["20260101_000000_000_add_summary.sql"],
        differences: [],
      }),
      false,
      {
        facts: { canPrompt: true, localAgent: null, json: false },
        answer: () => Promise.resolve("n"),
        write: () => undefined,
      }
    );
    expect(ended).toMatchObject({ go: false, exitCode: 2 });
    expect(ended.go === false && ended.error?.code).toBe("RUN_DECLINED");
    expect(ended.go === false && ended.error?.next).toBe(ACCOUNTING_DECLINED);
  });

  it("has no migrate:snapshot alias, nor does any of core's operations", () => {
    const words = CORE_OPERATIONS.flatMap(operation => [
      operation.command.join(" "),
      ...operation.aliases.map(alias => JSON.stringify(alias)),
    ]);
    expect(words.filter(word => word.includes("migrate:snapshot"))).toEqual([]);
    expect(SNAPSHOT?.aliases).toEqual([]);
  });
});
