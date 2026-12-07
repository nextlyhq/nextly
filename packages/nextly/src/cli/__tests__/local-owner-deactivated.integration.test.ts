/**
 * A chosen person who can no longer act stops the command line, on every configured dialect:
 * deactivated, then deleted, `nextly whoami` and a command needing a person both end with exit 2,
 * naming `nextly whoami --set <email>`, and neither falls back to the administrator who is still
 * there.
 *
 * The command is stopped by the gate every such command meets at its first connection
 * (`holdToLocalPerson`), run as the program runs it: the run begun for the command, in a project
 * folder given as `--cwd` (not the one the process started in), on a database the run reads as on
 * this machine. The same gate stops a person who lacks a permission the command needs, before
 * the command reads or writes anything.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { runWhoami } from "../commands/whoami";
import {
  databaseIn,
  ownerKey,
  writeOwnerChoice,
} from "../local-owner/choice-store";
import { beginLocalOwnerRun, runActingPerson } from "../local-owner/setup-only";
import { createProgram } from "../program";
import { createLogger } from "../utils/logger";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";

import { commandAt } from "./helpers/answer-only-invocations";
import {
  account,
  adapterOf,
  deactivate,
  deleteAccount,
  makeSuperAdmin,
  minute,
  newPlace,
} from "./helpers/local-people";

/** The run's database, as the run's line names it: on this machine. */
const DATABASE = {
  kind: "server",
  target: "localhost:5432/site",
  dialect: "PostgreSQL",
  place: "local",
} as const;

const record = vi.hoisted(() => ({ folder: "" }));

vi.mock("../environment", async importOriginal => ({
  ...(await importOriginal<typeof import("../environment")>()),
  runDatabaseTarget: () => DATABASE,
}));

vi.mock("../local-owner/choice-store", async importOriginal => ({
  ...(await importOriginal<typeof import("../local-owner/choice-store")>()),
  localOwnersFolder: () => record.folder,
}));

/** `process.exit`, stopped: the test's run ends where the command's would. */
class Exited extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

let t: TestNextly | undefined;
let folder = "";

beforeEach(() => {
  const place = newPlace();
  folder = place.projectFolder;
  record.folder = join(folder, "settings", "local-owners");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await t?.destroy();
  t = undefined;
  rmSync(folder, { recursive: true, force: true });
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  t = await createTestNextly({ dialect });
  return t;
}

/**
 * `workflow:stranded`'s gate at its first connection: the person it acts as, or the exit code
 * and what it printed.
 */
async function gate(n: TestNextly, words = ["workflow:stranded"]) {
  const { holdToLocalPerson } = await import("../local-owner/gate");
  beginLocalOwnerRun(commandAt(createProgram(), words), { cwd: folder });
  const printed: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    printed.push(args.map(String).join(" "));
  });
  vi.spyOn(process, "exit").mockImplementation(code => {
    throw new Exited(typeof code === "number" ? code : undefined);
  });
  // The gate lets go of a connection it refuses on; the harness keeps its own open.
  const adapter = new Proxy(adapterOf(n), {
    get(target, name) {
      if (name === "disconnect") return async () => {};
      const value: unknown = Reflect.get(target, name, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  try {
    await holdToLocalPerson(adapter);
    const person = runActingPerson();
    return {
      code: 0,
      person: person?.kind === "person" ? person.email : undefined,
      printed: printed.join("\n"),
    };
  } catch (error) {
    if (!(error instanceof Exited)) throw error;
    return { code: error.code, person: undefined, printed: printed.join("\n") };
  } finally {
    vi.restoreAllMocks();
  }
}

/** `nextly whoami`, as its exit code. */
function whoami(n: TestNextly): Promise<number> {
  return runWhoami(
    {},
    {
      // The database as found from the project, as the gate keys a choice, on this machine.
      database: { ...databaseIn(folder), place: "local" },
      projectFolder: folder,
      ownersFolder: record.folder,
      open: async () => ({ adapter: adapterOf(n), close: async () => {} }),
      write: () => {},
    },
    createLogger({ quiet: true })
  );
}

describe.each(getConfiguredTestDialects())(
  "a chosen person who can no longer act (%s)",
  dialect => {
    it("stops whoami and a command needing a person when deactivated, then when deleted, never falling back", async () => {
      const n = await boot(dialect);
      await account(n, "ada", "Ada", minute(1));
      await makeSuperAdmin(n, "ada");
      await account(n, "ed", "Ed", minute(2));
      await writeOwnerChoice(
        record.folder,
        // Keyed by the run's project folder, `--cwd`, not the folder the process started in.
        await ownerKey(folder, databaseIn(folder)),
        {
          userId: "ed",
          email: "ed@example.test",
        }
      );

      // While Ed is active, both act as Ed.
      expect(await whoami(n)).toBe(0);
      expect(await gate(n)).toMatchObject({
        code: 0,
        person: "ed@example.test",
      });

      await deactivate(n, "ed");
      expect(await whoami(n)).toBe(2);
      const deactivated = await gate(n);
      expect(deactivated.code).toBe(2);
      expect(deactivated.printed).toContain("LOCAL_OWNER_GONE");
      expect(deactivated.printed).toContain("ed@example.test is deactivated");
      expect(deactivated.printed).toContain("nextly whoami --set <email>");
      expect(runActingPerson()).toBeUndefined();

      await deleteAccount(n, "ed");
      expect(await whoami(n)).toBe(2);
      const deleted = await gate(n);
      expect(deleted.code).toBe(2);
      expect(deleted.printed).toContain(
        "ed@example.test no longer has an account on this database"
      );
      expect(deleted.printed).toContain("nextly whoami --set <email>");
    });

    it("stops a person without the permission a command needs, and lets one who holds it through", async () => {
      const n = await boot(dialect);
      await account(n, "ada", "Ada", minute(1));
      await makeSuperAdmin(n, "ada");
      await account(n, "ed", "Ed", minute(2));
      await giveRole(
        n,
        "ed",
        await role(n, "event-editor", [["read", "media"]])
      );

      // The administrator manages background work, as every permission.
      expect(await gate(n, ["events", "report"])).toMatchObject({
        code: 0,
        person: "ada@example.test",
      });

      await writeOwnerChoice(
        record.folder,
        await ownerKey(folder, databaseIn(folder)),
        {
          userId: "ed",
          email: "ed@example.test",
        }
      );
      const refused = await gate(n, ["events", "report"]);
      expect(refused.code).toBe(2);
      expect(refused.printed).toContain("ACTING_PERSON_NOT_PERMITTED");
      expect(refused.printed).toContain(
        "Ed may not run `nextly events report` here: it needs `manage-background-jobs`."
      );
      expect(runActingPerson()).toBeUndefined();

      await giveRole(
        n,
        "ed",
        await role(n, "job-runner", [["manage", "background-jobs"]])
      );
      expect(await gate(n, ["events", "report"])).toMatchObject({
        code: 0,
        person: "ed@example.test",
      });
    });
  }
);
