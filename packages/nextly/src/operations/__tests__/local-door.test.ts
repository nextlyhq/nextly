/**
 * Who the local door acts as, read from the command line's gate rather than
 * guessed from a missing person. What separates it from a plausible broken
 * door: one that takes "no person known" as "no administrator yet" runs
 * schema upkeep trusted on a database the gate never held (one not on this
 * machine), or before the gate has run at all. Only the gate's own
 * no-administrator answer is no one; every other unknown is refused.
 *
 * And a permission not spelled `<action>-<slug>` is refused as it is, never
 * cut into a guessed action and resource.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CliError } from "../../cli/errors/cli-error";
import { holdToLocalPerson } from "../../cli/local-owner/gate";
import {
  beginLocalOwnerRun,
  runGateAnswer,
  settleRunPerson,
  type GateAnswer,
} from "../../cli/local-owner/setup-only";
import { assembleOperationList, type OperationList } from "../list";
import { LOCAL_AND_DEPLOY_APPROVALS } from "../run/approval";
import { localCaller } from "../run/local-door";
import type { OperationRunOutcome } from "../run/request";

import { writeOperation } from "./fixtures";
import {
  coreFixtures,
  newWorld,
  NO_ROWS,
  runFixtures,
  spiesOf,
} from "./run-fixtures";

const database = vi.hoisted(() => ({
  target: undefined as
    | {
        kind: "server";
        place: "local" | "remote";
        target: string;
        dialect: string;
      }
    | undefined,
}));

/** The needs the local door handed the command line's gate. */
const gate = vi.hoisted(() => ({ needs: [] as unknown[] }));

vi.mock("../../cli/local-owner/permitted", async importOriginal => ({
  ...(await importOriginal<typeof import("../../cli/local-owner/permitted")>()),
  unmetNeeds: (_adapter: unknown, _person: unknown, needs: unknown[]) => {
    gate.needs.push(...needs);
    return Promise.resolve(["unmet"]);
  },
}));

vi.mock("../../cli/environment", async importOriginal => ({
  ...(await importOriginal<typeof import("../../cli/environment")>()),
  runDatabaseTarget: () => database.target,
}));

/** An adapter the door must never reach for these answers. */
const UNREACHED = new Proxy({} as DrizzleAdapter, {
  get() {
    throw new Error("the adapter was reached");
  },
});

const ADA = {
  kind: "person",
  userId: "ada",
  email: "ada@example.test",
  name: "Ada",
  role: "Super Admin",
  chosen: false,
} as const;

let list: OperationList;
let fixtures: ReturnType<typeof runFixtures>;

beforeEach(async () => {
  fixtures = runFixtures(newWorld());
  list = await assembleOperationList({ core: coreFixtures(fixtures) });
});

afterEach(() => {
  gate.needs.length = 0;
  database.target = undefined;
  vi.unstubAllEnvs();
});

/** A run of schema upkeep through the local door, as the gate answered `gate`. */
function migrateAs(gate: GateAnswer): Promise<OperationRunOutcome> {
  return list.run(
    {
      operation: "migrate",
      input: {},
      door: "local",
      caller: localCaller(UNREACHED, gate, {}),
    },
    { activity: NO_ROWS, approval: LOCAL_AND_DEPLOY_APPROVALS }
  );
}

function codeOf(outcome: OperationRunOutcome): string | undefined {
  return outcome.error instanceof CliError ? outcome.error.code : undefined;
}

/** A run of `migrate` begun as the program begins one. */
function beginMigrate(): void {
  const program = new Command("nextly");
  const migrate = program.command("migrate");
  beginLocalOwnerRun(migrate, {});
}

describe("who the local door acts as", () => {
  it("runs schema upkeep as no one only on the gate's own no-administrator answer", async () => {
    const outcome = await migrateAs({ kind: "no-administrator" });
    expect(outcome).toMatchObject({ status: "done", exitCode: 0 });
    expect(spiesOf(fixtures.migrate).run.mock.calls[0][0].access).toMatchObject(
      {
        kind: "maintenance",
        by: null,
      }
    );
  });

  it.each([
    ["a database the gate does not hold", { kind: "not-held" }],
    ["a run the gate has not yet passed", { kind: "not-yet" }],
  ] as const)(
    "refuses %s, with exit 2 and nothing run",
    async (_case, gate) => {
      const outcome = await migrateAs(gate);
      expect(outcome).toMatchObject({ status: "refused", exitCode: 2 });
      expect(codeOf(outcome)).toBe("OPERATION_NEEDS_PERSON");
      expect(spiesOf(fixtures.migrate).run).not.toHaveBeenCalled();
    }
  );

  it("acts as the person the gate settled", () => {
    expect(
      localCaller(UNREACHED, { kind: "person", person: ADA }, {})
    ).toMatchObject({ kind: "person", person: { id: "ada", name: "Ada" } });
  });
});

describe("the gate's answer, as the program leaves it", () => {
  it("is not yet before the gate runs", () => {
    beginMigrate();
    expect(runGateAnswer()).toEqual({ kind: "not-yet" });
  });

  it("is not held for a database that is not on this machine, which the gate passes by", async () => {
    beginMigrate();
    database.target = {
      kind: "server",
      place: "remote",
      target: "db.example.com:5432/shop",
      dialect: "postgresql",
    };
    vi.stubEnv("DATABASE_URL", "postgres://u:p@db.example.com:5432/shop");
    await holdToLocalPerson(UNREACHED);
    expect(runGateAnswer()).toEqual({ kind: "not-held" });
  });

  it("is no administrator where the gate settled no one, and the person where it settled one", () => {
    beginMigrate();
    settleRunPerson(undefined);
    expect(runGateAnswer()).toEqual({ kind: "no-administrator" });
    beginMigrate();
    settleRunPerson(ADA);
    expect(runGateAnswer()).toEqual({ kind: "person", person: ADA });
  });
});

describe("a permission not spelled as stored", () => {
  it.each(["publish", "-posts", "read-", ""])(
    "is refused as %j, never cut into a guessed action",
    async permission => {
      const caller = localCaller(
        UNREACHED,
        { kind: "person", person: ADA },
        {}
      );
      if (caller.kind !== "person") throw new Error("no person");
      await expect(caller.holds(permission)).resolves.toBe(false);
      // Refused before the gate: a guessed need never reaches it. The next
      // test is the control, where the recorder does see one.
      expect(gate.needs).toEqual([]);
    }
  );
});

describe("a permission spelled as stored", () => {
  it("is read by one rule: what the list accepts at start-up, the door asks the gate about", async () => {
    const permission = "update-blog_posts";
    // The list's start-up check accepts it.
    const accepted = await assembleOperationList({
      core: [
        writeOperation({
          permission: { kind: "permission", name: permission },
        }),
      ],
    });
    expect(accepted.byId("posts.publish")?.permission).toEqual({
      kind: "permission",
      name: permission,
    });
    // And the door takes it to the gate, which here is the adapter it must
    // not reach: reaching it is the proof the spelling was accepted.
    const caller = localCaller(UNREACHED, { kind: "person", person: ADA }, {});
    if (caller.kind !== "person") throw new Error("no person");
    await expect(caller.holds(permission)).resolves.toBe(false);
    // What reached the gate: the action and resource as stored, the
    // underscore kept, read by the list's own rule.
    expect(gate.needs).toEqual([
      { kind: "system", anyOf: [{ action: "update", resource: "blog_posts" }] },
    ]);
  });
});
