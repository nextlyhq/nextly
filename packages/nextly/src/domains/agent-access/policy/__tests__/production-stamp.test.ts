/**
 * The command line on this machine and the stamp its database carries. A
 * database's address can look local and still be production's (an SSH tunnel,
 * a cloud SQL proxy, a forwarded port at 127.0.0.1), so the policy reads the
 * stamp the database itself carries: on a database stamped production, a
 * critical run, or one that removes data for good, is refused without this
 * run's leave. Reads and ordinary writes go ahead, and a database with no
 * stamp, or a local one, runs everything as before.
 *
 * What separates the rule from a plausible broken one: a check on critical
 * runs only (a delete for good goes through), a check that refuses every
 * write (an ordinary change is refused), an override that does nothing or
 * one that is always on, an unstamped database refused, and the stamp
 * asked on other doors too.
 */
import { describe, expect, it } from "vitest";

import type { SiteEnvironment } from "../../../environments/environments";
import type { PolicyDatabaseStamp } from "../policy";
import type {
  OperationEffects,
  RiskLevel,
} from "../../../../operations/definition";
import {
  decide,
  mayRefuseForProductionStamp,
  mayRefuseOnThisMachine,
  type PolicyInput,
  type PolicyPlan,
} from "../policy";

const PLAIN: OperationEffects = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};
const DESTROYS: OperationEffects = { ...PLAIN, destroys: true };

/** A run of the command line on this machine, on a database stamped `stamp`. */
function onThisMachine(
  stamp: PolicyDatabaseStamp | undefined,
  level: RiskLevel,
  effects: OperationEffects = PLAIN,
  extra: Partial<PolicyInput> & { plan?: PolicyPlan | null } = {}
): PolicyInput {
  return {
    operation: { id: "fixture.run", level, effects },
    plan: null,
    caller: "local-cli",
    door: "local",
    environment: "local",
    aiAccess: "off",
    locked: false,
    ...(stamp === undefined ? {} : { databaseStamp: stamp }),
    ...extra,
  };
}

const REFUSED = { kind: "refuse", code: "PRODUCTION_DATABASE_REFUSED" };
const RUN = { kind: "run" };

describe("a database stamped production, reached as if it were on this machine", () => {
  it("refuses a critical run, naming the stamp and the leave", () => {
    const answer = decide(onThisMachine("production", "critical"));
    expect(answer).toMatchObject(REFUSED);
    expect(answer.kind === "refuse" ? answer.reason : "").toBe(
      "This database is stamped production, though its address is on this machine, and this run is critical, so nothing was changed. If you mean to run it on production's database, run the same command again with --production-database."
    );
  });

  it("refuses a run that removes data, where its plan doesn't say it isn't for good", () => {
    for (const plan of [
      null,
      { items: 1 },
      { items: 1, removesForGood: true },
    ]) {
      expect(
        decide(onThisMachine("production", "change", DESTROYS, { plan })),
        JSON.stringify(plan)
      ).toMatchObject(REFUSED);
    }
    // A run whose plan says it removes data for good, whatever its effects.
    expect(
      decide(
        onThisMachine("production", "change", PLAIN, {
          plan: { items: 1, removesForGood: true },
        })
      )
    ).toMatchObject(REFUSED);
  });

  it("runs reads and ordinary writes, and a delete its plan says isn't for good", () => {
    for (const level of ["read", "draft", "change"] as const) {
      expect(decide(onThisMachine("production", level)), level).toEqual(RUN);
    }
    expect(
      decide(
        onThisMachine("production", "change", DESTROYS, {
          plan: { items: 1, removesForGood: false },
        })
      )
    ).toEqual(RUN);
    // A bulk change isn't data loss: it runs here, as before.
    expect(
      decide(
        onThisMachine("production", "change", PLAIN, { plan: { items: 500 } })
      )
    ).toEqual(RUN);
  });

  it("runs a critical run, and one that removes data for good, with this run's leave", () => {
    expect(
      decide(
        onThisMachine("production", "critical", PLAIN, {
          productionDatabase: true,
        })
      )
    ).toEqual(RUN);
    expect(
      decide(
        onThisMachine("production", "change", DESTROYS, {
          productionDatabase: true,
        })
      )
    ).toEqual(RUN);
  });
});

describe("a database whose stamp couldn't be read, on this machine", () => {
  it("refuses a critical run and one that removes data, naming that the stamp couldn't be read and the leave", () => {
    const critical = decide(onThisMachine("unreadable", "critical"));
    expect(critical).toMatchObject(REFUSED);
    expect(critical.kind === "refuse" ? critical.reason : "").toBe(
      "This database's environment stamp couldn't be read, so it may be production's though its address is on this machine, and this run is critical, so nothing was changed. If you mean to run it anyway, run the same command again with --production-database."
    );
    expect(
      decide(onThisMachine("unreadable", "change", DESTROYS))
    ).toMatchObject(REFUSED);
  });

  it("runs reads and ordinary writes, and the critical run with this run's leave", () => {
    for (const level of ["read", "draft", "change"] as const) {
      expect(decide(onThisMachine("unreadable", level)), level).toEqual(RUN);
    }
    expect(
      decide(
        onThisMachine("unreadable", "critical", PLAIN, {
          productionDatabase: true,
        })
      )
    ).toEqual(RUN);
  });
});

describe("a database not stamped production, on this machine", () => {
  it.each([
    ["no stamp given", undefined],
    ["no stamp", null],
    ["a local stamp", "local"],
    ["a staging stamp", "staging"],
  ] as const)("runs everything with %s", (_what, stamp) => {
    for (const level of ["read", "draft", "change", "critical"] as const) {
      for (const effects of [PLAIN, DESTROYS]) {
        expect(decide(onThisMachine(stamp, level, effects)), level).toEqual(
          RUN
        );
      }
    }
  });

  it("reads a stamp that names no environment as production, failing closed", () => {
    expect(
      decide(onThisMachine("preview" as unknown as SiteEnvironment, "critical"))
    ).toMatchObject(REFUSED);
  });
});

describe("the stamp on the site's doors", () => {
  it("is asked only on this machine's door: a site's own rules decide there", () => {
    expect(
      decide({
        operation: { id: "fixture.run", level: "critical", effects: DESTROYS },
        plan: { items: 1, removesForGood: false },
        caller: "agent-pass",
        door: "site",
        environment: "staging",
        aiAccess: "full",
        locked: false,
        databaseStamp: "production",
      })
    ).toEqual(RUN);
  });
});

describe("the answer from a declaration alone", () => {
  it("covers every run the stamp refuses: a superset of the run-time answer", () => {
    // Every declaration (level, a rule raising to critical, destroys) and every plan the run
    // path takes for it: `removesForGood: true` only where the operation destroys.
    for (const declared of ["read", "draft", "change", "critical"] as const) {
      for (const raises of [false, true]) {
        for (const destroys of [false, true]) {
          const effects = { ...PLAIN, destroys };
          const plans: (PolicyPlan | null)[] = [
            null,
            { items: 1 },
            { items: 1, removesForGood: false },
            ...(destroys ? [{ items: 1, removesForGood: true }] : []),
          ];
          const fromDeclaration = mayRefuseForProductionStamp({
            doors: ["local"],
            level: declared,
            raise: raises ? [{ level: "critical" }] : [],
            effects,
          });
          for (const level of raises
            ? [declared, "critical" as const]
            : [declared]) {
            for (const plan of plans) {
              for (const stamp of ["production", "unreadable"] as const) {
                const answer = decide(
                  onThisMachine(stamp, level, effects, { plan })
                );
                if (answer.kind === "refuse") {
                  expect(
                    fromDeclaration,
                    JSON.stringify({
                      declared,
                      raises,
                      destroys,
                      level,
                      plan,
                      stamp,
                    })
                  ).toBe(true);
                }
              }
            }
          }
        }
      }
    }
  });

  it("says yes only for this machine's door, and no for a plain command", () => {
    const critical = { level: "critical" as const, effects: PLAIN };
    expect(
      mayRefuseForProductionStamp({ doors: ["local", "site"], ...critical })
    ).toBe(true);
    expect(mayRefuseForProductionStamp({ doors: ["site"], ...critical })).toBe(
      false
    );
    expect(
      mayRefuseForProductionStamp({
        doors: ["local"],
        level: "change",
        effects: PLAIN,
      })
    ).toBe(false);
    expect(
      mayRefuseForProductionStamp({
        doors: ["local"],
        level: "change",
        effects: DESTROYS,
      })
    ).toBe(true);
  });
});

describe("the question asked before the site starts", () => {
  const critical = {
    doors: ["local"] as const,
    level: "critical" as const,
    effects: PLAIN,
  };

  it("says a run may be refused on a production stamp or one that couldn't be read, without leave", () => {
    for (const databaseStamp of ["production", "unreadable"] as const) {
      expect(
        mayRefuseOnThisMachine({ databaseStamp, operation: critical }),
        databaseStamp
      ).toBe(true);
      expect(
        mayRefuseOnThisMachine({
          databaseStamp,
          productionDatabase: true,
          operation: critical,
        }),
        `${databaseStamp} with leave`
      ).toBe(false);
    }
  });

  it("says no for a database that isn't stamped production, and for a plain command", () => {
    for (const databaseStamp of [
      undefined,
      null,
      "local",
      "staging",
    ] as const) {
      expect(
        mayRefuseOnThisMachine({ databaseStamp, operation: critical }),
        String(databaseStamp)
      ).toBe(false);
    }
    expect(
      mayRefuseOnThisMachine({
        databaseStamp: "production",
        operation: { doors: ["local"], level: "change", effects: PLAIN },
      })
    ).toBe(false);
  });

  it("covers every run the stamp refuses, before the run is planned", () => {
    for (const databaseStamp of [
      null,
      "local",
      "production",
      "unreadable",
    ] as const) {
      for (const productionDatabase of [false, true]) {
        for (const level of ["read", "change", "critical"] as const) {
          for (const effects of [PLAIN, DESTROYS]) {
            const answer = decide(
              onThisMachine(databaseStamp, level, effects, {
                productionDatabase,
              })
            );
            const before = mayRefuseOnThisMachine({
              databaseStamp,
              productionDatabase,
              operation: { doors: ["local"], level, effects },
            });
            if (answer.kind === "refuse") {
              expect(
                before,
                JSON.stringify({
                  databaseStamp,
                  productionDatabase,
                  level,
                  effects,
                })
              ).toBe(true);
            }
          }
        }
      }
    }
  });
});

describe("a clean-up on a database stamped production", () => {
  // A retention pass, as the run path asks about one: its access is `cleanup`.
  const CLEANUP = { cleanup: true } as const;

  it.each(["production", "unreadable"] as const)(
    "runs a clean-up that removes data for good on a database stamped %s, without the leave: its own consent guards it",
    stamp => {
      expect(
        decide(
          onThisMachine(stamp, "change", DESTROYS, {
            ...CLEANUP,
            plan: { items: 3, removesForGood: true },
          })
        )
      ).toEqual(RUN);
    }
  );

  it("still refuses the same run when it is not a clean-up (control)", () => {
    expect(
      decide(
        onThisMachine("production", "change", DESTROYS, {
          plan: { items: 3, removesForGood: true },
        })
      )
    ).toMatchObject(REFUSED);
    expect(
      decide(
        onThisMachine("production", "change", DESTROYS, {
          cleanup: false,
          plan: { items: 3, removesForGood: true },
        })
      )
    ).toMatchObject(REFUSED);
  });

  it("offers no leave to a clean-up's command, and keeps it on another destroying command (control)", () => {
    const destroying = {
      doors: ["local"] as const,
      level: "change" as const,
      effects: DESTROYS,
    };
    expect(
      mayRefuseForProductionStamp({
        ...destroying,
        permission: { kind: "cleanup" },
      })
    ).toBe(false);
    expect(
      mayRefuseForProductionStamp({
        ...destroying,
        permission: { kind: "permission" },
      })
    ).toBe(true);
  });

  it("asks nothing of a clean-up through any other door (the stamp is the local door's question)", () => {
    // Through the site's command door the stamp is never asked, clean-up or not.
    const input = onThisMachine("production", "change", DESTROYS, CLEANUP);
    expect(decide({ ...input, door: "site", caller: "cli-sign-in" })).toEqual(
      decide({
        ...input,
        door: "site",
        caller: "cli-sign-in",
        cleanup: false,
      })
    );
  });
});
