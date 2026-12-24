/**
 * The approval rules shipped for the `local` and `deploy` doors. They answer
 * only what is already settled: on the person's own machine the approval
 * policy runs every run, as the command line there; in a deploy the
 * deployment runs its short list; through a site's
 * command door or a chat app every run, a read included, is refused, naming
 * that its approvals are not available yet, since what runs there depends on
 * the site's AI access setting.
 *
 * What separates them from a plausible broken set: a rule that lets
 * everything through (the "no invented auto-approve" case) passes every
 * local row and fails the site and chat rows; one that refuses everything
 * fails the local rows. So each door is asked at every level, with the
 * answer for each written out.
 */
import { describe, expect, it } from "vitest";

import { CliError } from "../../cli/errors/cli-error";
import { RISK_LEVELS, type Door, type RiskLevel } from "../definition";
import {
  LOCAL_AND_DEPLOY_APPROVALS,
  localAndDeployApprovals,
  type ApprovalQuestion,
} from "../run/approval";
import { DEPLOY_DOOR_OPERATIONS } from "../start-up-checks";

function question(
  door: Door,
  level: RiskLevel,
  overrides: Partial<ApprovalQuestion> = {}
): ApprovalQuestion {
  return {
    operation: {
      id: "posts.publish",
      command: ["posts", "publish"],
      personOnly: false,
      pageOnly: false,
      handsOver: false,
    },
    door,
    caller: "person",
    level,
    effects: {
      destroys: false,
      idempotent: true,
      outside: false,
      spendsAi: false,
    },
    triggers: [],
    planId: "0193b1f4-0000-7000-8000-000000000000",
    plan: { items: 1 },
    heldPlan: null,
    dryRun: false,
    ...overrides,
  };
}

/** What each door answers at each level: `run`, or the refusal's code. */
const EXPECTED: Readonly<Record<Door, Readonly<Record<RiskLevel, string>>>> = {
  local: { read: "run", draft: "run", change: "run", critical: "run" },
  site: {
    read: "APPROVALS_NOT_AVAILABLE",
    draft: "APPROVALS_NOT_AVAILABLE",
    change: "APPROVALS_NOT_AVAILABLE",
    critical: "APPROVALS_NOT_AVAILABLE",
  },
  chat: {
    read: "APPROVALS_NOT_AVAILABLE",
    draft: "APPROVALS_NOT_AVAILABLE",
    change: "APPROVALS_NOT_AVAILABLE",
    critical: "APPROVALS_NOT_AVAILABLE",
  },
  // An operation that is not on the deployment's list, asked for by the
  // deployment itself, which a deploy refuses at every level.
  deploy: {
    read: "APPROVALS_NOT_AVAILABLE",
    draft: "APPROVALS_NOT_AVAILABLE",
    change: "APPROVALS_NOT_AVAILABLE",
    critical: "APPROVALS_NOT_AVAILABLE",
  },
};

async function answerOf(q: ApprovalQuestion): Promise<string> {
  const answer = await LOCAL_AND_DEPLOY_APPROVALS.decide(q);
  if (answer.kind === "run") return "run";
  if (answer.kind === "refuse") return answer.error.code;
  return "hold";
}

describe("the approval rules for this machine and a deploy", () => {
  it.each(Object.keys(EXPECTED) as Door[])(
    "answer each level on the %s door as settled",
    async door => {
      const answers = Object.fromEntries(
        await Promise.all(
          RISK_LEVELS.map(async level => [
            level,
            await answerOf(
              question(door, level, {
                caller: door === "deploy" ? "deployment" : "person",
              })
            ),
          ])
        )
      );
      expect(answers).toEqual(EXPECTED[door]);
    }
  );

  it("let the deployment run each operation on its list, at every level, and nothing else", async () => {
    expect(DEPLOY_DOOR_OPERATIONS.length).toBeGreaterThan(0);
    for (const id of DEPLOY_DOOR_OPERATIONS) {
      for (const level of RISK_LEVELS) {
        expect(
          await answerOf(
            question("deploy", level, {
              operation: {
                id,
                command: id.split("."),
                personOnly: false,
                pageOnly: false,
                handsOver: false,
              },
              caller: "deployment",
            })
          ),
          `${id} at ${level}`
        ).toBe("run");
      }
    }
    // The same operation asked for by anyone other than the deployment.
    for (const caller of ["person", "none"] as const) {
      expect(
        await answerOf(
          question("deploy", "change", {
            operation: {
              id: "migrate",
              command: ["migrate"],
              personOnly: false,
              pageOnly: false,
              handsOver: false,
            },
            caller,
          })
        ),
        caller
      ).toBe("APPROVALS_NOT_AVAILABLE");
    }
  });

  it("never decide for a run on this machine by its effects or whether it reaches outside", async () => {
    const answer = await answerOf(
      question("local", "critical", {
        effects: {
          destroys: true,
          idempotent: false,
          outside: true,
          spendsAi: true,
        },
        triggers: [{ kind: "email", count: 400 }],
        caller: "none",
      })
    );
    expect(answer).toBe("run");
  });

  it("run a bulk change, or one that removes data for good, on this machine with no safety copy asked", async () => {
    // Off this machine each of these needs a safety copy first; here the
    // approval policy answers as for the command line on its own database.
    const destroys = {
      destroys: true,
      idempotent: false,
      outside: false,
      spendsAi: false,
    };
    for (const plan of [
      { items: 1000 },
      { items: 1, removesForGood: true },
      { items: null },
      null,
    ]) {
      expect(
        await answerOf(
          question("local", "change", { effects: destroys, plan })
        ),
        JSON.stringify(plan)
      ).toBe("run");
    }
  });

  it("name the command, the level and the door when they refuse, with exit 2's kind of fix", async () => {
    const answer = await LOCAL_AND_DEPLOY_APPROVALS.decide(
      question("site", "change")
    );
    expect(answer.kind).toBe("refuse");
    const error = answer.kind === "refuse" ? answer.error : undefined;
    expect(error).toBeInstanceOf(CliError);
    expect(error?.what).toContain("`nextly posts publish`");
    expect(error?.what).toContain("change run");
    expect(error?.what).toContain("saved site");
    expect(error?.what).toContain("Nothing was changed.");
  });
});

describe("the approval rules for this machine, on a database with a stamp", () => {
  const destroys = {
    destroys: true,
    idempotent: false,
    outside: false,
    spendsAi: false,
  };
  const codeFor = async (
    stamp: "local" | "production" | "unreadable" | null,
    q: ApprovalQuestion,
    productionDatabase = false
  ) => {
    const answer = await localAndDeployApprovals({
      stamp,
      productionDatabase,
    }).decide(q);
    if (answer.kind === "run") return "run";
    if (answer.kind === "refuse") return answer.error.code;
    return "hold";
  };

  it("refuse a critical run and a data-losing one on a production stamp, naming it", async () => {
    expect(await codeFor("production", question("local", "critical"))).toBe(
      "PRODUCTION_DATABASE_REFUSED"
    );
    expect(
      await codeFor(
        "production",
        question("local", "change", { effects: destroys, plan: { items: 1 } })
      )
    ).toBe("PRODUCTION_DATABASE_REFUSED");
    const answer = await localAndDeployApprovals({
      stamp: "production",
      productionDatabase: false,
    }).decide(question("local", "critical"));
    expect(answer.kind === "refuse" ? answer.error.what : "").toContain(
      "--production-database"
    );
  });

  it("run reads and ordinary writes on a production stamp, and everything with the run's leave", async () => {
    for (const level of ["read", "draft", "change"] as const) {
      expect(await codeFor("production", question("local", level)), level).toBe(
        "run"
      );
    }
    expect(
      await codeFor("production", question("local", "critical"), true)
    ).toBe("run");
  });

  it("refuse a critical run on a stamp that couldn't be read, and run it with the leave", async () => {
    expect(await codeFor("unreadable", question("local", "critical"))).toBe(
      "PRODUCTION_DATABASE_REFUSED"
    );
    expect(await codeFor("unreadable", question("local", "change"))).toBe(
      "run"
    );
    expect(
      await codeFor("unreadable", question("local", "critical"), true)
    ).toBe("run");
  });

  it("run everything on a local stamp and on none, as before", async () => {
    for (const stamp of ["local", null] as const) {
      expect(await codeFor(stamp, question("local", "critical"))).toBe("run");
      expect(
        await codeFor(
          stamp,
          question("local", "change", { effects: destroys, plan: { items: 1 } })
        )
      ).toBe("run");
    }
  });
});
