/**
 * A migration run by the command line on a database on this machine records the person it acts
 * as: the deletion event of each document a removal in code ends names that person, with the
 * name kept beside it, not the system, on PostgreSQL, MySQL and SQLite. Where no person is acted as (before any administrator
 * exists, or on a database that is not on this machine), it names the system, as before.
 *
 * The person is the one the run's gate settled at its first connection (`settleRunPerson`), as
 * `nextly migrate` run through the program has it.
 */
import { afterEach, expect, it, vi } from "vitest";

import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { settleRunPerson } from "../../local-owner/setup-only";

import {
  deletionActors,
  migrate,
  removalWritten,
  useGeneratedMigrations,
} from "./helpers/generated-migrations";

/** The config the commands load, set by each step before it runs them. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));

vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

useGeneratedMigrations(loaded);

afterEach(() => {
  settleRunPerson(undefined);
});

describeEachDialect("a removal in code, run as a person", dialect => {
  it("names the person the command line acts as on each document's deletion event", async () => {
    const gone = await removalWritten(dialect);
    settleRunPerson({
      kind: "person",
      userId: "ada",
      email: "ada@example.test",
      name: "Ada",
      role: "Super Admin",
      chosen: false,
    });

    expect(await migrate(gone)).toBeUndefined();
    expect(await deletionActors()).toEqual([
      { actorKind: "person", actorId: "ada", actorName: "Ada" },
      { actorKind: "person", actorId: "ada", actorName: "Ada" },
    ]);
  });

  it("names the system where no person is acted as", async () => {
    const gone = await removalWritten(dialect);
    settleRunPerson(undefined);

    expect(await migrate(gone)).toBeUndefined();
    expect(await deletionActors()).toEqual([
      { actorKind: "system", actorId: null, actorName: null },
      { actorKind: "system", actorId: null, actorName: null },
    ]);
  });
});
