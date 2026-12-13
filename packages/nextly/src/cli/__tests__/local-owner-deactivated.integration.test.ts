/**
 * A chosen person who can no longer act stops the command line, on every configured dialect:
 * deactivated, then deleted, `nextly whoami` and a command needing a person both end with exit 2,
 * naming `nextly whoami --set <email>`, and neither falls back to the administrator who is still
 * there.
 *
 * The command is stopped by the gate every command meets at its first connection
 * (`holdToLocalPerson`), run as the program runs it: the run begun for the command, on a database
 * the run reads as on this machine. The choice is the one kept for the folder the connection was
 * made from, the same as the database it reached, whatever `--cwd` names: a run given another
 * `--cwd` that connects from the chosen project still acts as the chosen person.
 *
 * Once an administrator exists, every command meets the gate, setup work included: a chosen
 * person who can no longer act stops it, and a command that drops or rewrites data or accounts
 * runs only as a super-admin. Before one exists, setup work runs as no one. The same gate stops
 * a person who lacks a permission a data command needs, the admin's own grant for that work,
 * before the command reads or writes anything.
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
import {
  beginLocalOwnerRun,
  runActingPerson,
  runGateAnswer,
} from "../local-owner/setup-only";
import { localCaller } from "../../operations/run/local-door";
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

/** The folder the gate's connection is made from: the process's own, where it connects. */
const here = () => process.cwd();

/** Keeps `userId` as the choice for the folder the connection is made from. */
async function choose(userId: string): Promise<void> {
  await writeOwnerChoice(
    record.folder,
    await ownerKey(here(), databaseIn(here())),
    { userId, email: `${userId}@example.test` }
  );
}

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
/** Who the run path asks as, from the gate's answer, as a built command's run asks it. */
function caller(n: TestNextly) {
  const asked = localCaller(adapterOf(n), runGateAnswer(), {});
  if (asked.kind !== "person") {
    throw new Error(`the gate settled no person: ${asked.kind}`);
  }
  return asked;
}

async function gate(n: TestNextly, words = ["workflow:stranded"]) {
  const { holdToLocalPerson } = await import("../local-owner/gate");
  // The run reads no `--cwd`: the choice comes from where the connection is made.
  beginLocalOwnerRun(commandAt(createProgram(), words), {});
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
      database: { ...databaseIn(here()), place: "local" },
      projectFolder: here(),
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
      await choose("ed");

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

      // The administrator may delete media, as every permission.
      expect(await gate(n, ["media", "remove-sizes"])).toMatchObject({
        code: 0,
        person: "ada@example.test",
      });

      await choose("ed");
      const refused = await gate(n, ["media", "remove-sizes"]);
      expect(refused.code).toBe(2);
      expect(refused.printed).toContain("ACTING_PERSON_NOT_PERMITTED");
      expect(refused.printed).toContain(
        "Ed may not run `nextly media remove-sizes` here: it needs `delete-media`."
      );
      expect(runActingPerson()).toBeUndefined();

      await giveRole(
        n,
        "ed",
        await role(n, "media-remover", [["delete", "media"]])
      );
      expect(await gate(n, ["media", "remove-sizes"])).toMatchObject({
        code: 0,
        person: "ed@example.test",
      });
    });

    it("acts as the person chosen for the project it connects from, whatever --cwd names", async () => {
      const n = await boot(dialect);
      await account(n, "ada", "Ada", minute(1));
      await makeSuperAdmin(n, "ada");
      await account(n, "ed", "Ed", minute(2));
      await choose("ed");

      // Ed holds no role: the chosen project's database is never reached as the administrator.
      const refused = await gate(n, ["media", "remove-sizes"]);
      expect(refused.code).toBe(2);
      expect(refused.printed).toContain(
        "Ed may not run `nextly media remove-sizes`"
      );
    });

    it("lets setup work run as no one before an administrator exists", async () => {
      const n = await boot(dialect);
      await account(n, "ed", "Ed", minute(1));
      await choose("ed");
      expect(await gate(n, ["migrate"])).toEqual({
        code: 0,
        person: undefined,
        printed: "",
      });
      // A command needing a person is refused all the same.
      expect((await gate(n, ["events", "report"])).code).toBe(2);
    });

    it("holds setup work to the chosen person once an administrator exists, never falling back", async () => {
      const n = await boot(dialect);
      await account(n, "ada", "Ada", minute(1));
      await makeSuperAdmin(n, "ada");
      await account(n, "ed", "Ed", minute(2));
      await choose("ed");

      expect(await gate(n, ["migrate:status"])).toMatchObject({
        code: 0,
        person: "ed@example.test",
      });
      await deactivate(n, "ed");
      for (const words of [["migrate"], ["migrate:status"], ["build"]]) {
        const refused = await gate(n, words);
        expect(refused.code, words.join(" ")).toBe(2);
        expect(refused.printed).toContain("LOCAL_OWNER_GONE");
      }
    });

    it("runs a command that drops or rewrites data only as a super-admin", async () => {
      const n = await boot(dialect);
      await account(n, "ada", "Ada", minute(1));
      await makeSuperAdmin(n, "ada");
      await account(n, "ed", "Ed", minute(2));
      // Ed may do a great deal, but is no super-admin.
      await giveRole(
        n,
        "ed",
        await role(n, "almost-everything", [
          ["update", "settings"],
          ["delete", "settings"],
          ["manage", "background-jobs"],
        ])
      );
      for (const words of [
        ["migrate:fresh"],
        ["migrate:down"],
        ["prune"],
        ["users:clear-plaintext-passwords"],
        ["i18n:convert-zoned-dates"],
        ["permissions:cleanup"],
      ]) {
        // The administrator, acted as by default, may.
        expect(await gate(n, words), words.join(" ")).toMatchObject({
          code: 0,
          person: "ada@example.test",
        });
      }
      await choose("ed");
      const refused = await gate(n, ["migrate:fresh"]);
      expect(refused.code).toBe(2);
      expect(refused.printed).toContain("LOCAL_OWNER_NOT_SUPER_ADMIN");
      expect(refused.printed).toContain("super-admin role");
    });

    // A command built from the operation list is held to its operation's permission by the run
    // path, as the person the gate settled: asked of that person here as the run path asks it.
    it.each([
      [
        ["webhooks", "prune"],
        "update-webhooks",
        ["delete", "webhooks"],
        ["update", "webhooks"],
      ],
      [
        ["events", "list"],
        "manage-background-jobs",
        ["read", "media"],
        ["manage", "background-jobs"],
      ],
    ] as const)(
      "holds %j to the permission the admin asks for the same work: %s",
      async (words, permission, without, granted) => {
        const n = await boot(dialect);
        await account(n, "ada", "Ada", minute(1));
        await makeSuperAdmin(n, "ada");
        await account(n, "ed", "Ed", minute(2));
        await giveRole(n, "ed", await role(n, "short", [[...without]]));
        await choose("ed");

        // The gate lets Ed through: what the work needs is the operation's to ask.
        expect(await gate(n, [...words])).toMatchObject({
          code: 0,
          person: "ed@example.test",
        });
        expect(await caller(n).holds(permission)).toBe(false);

        await giveRole(n, "ed", await role(n, "granted", [[...granted]]));
        expect(await gate(n, [...words])).toMatchObject({ code: 0 });
        expect(await caller(n).holds(permission)).toBe(true);
      }
    );

    it("refuses media reindex-usage at its first connection, before it boots the services, without update-media", async () => {
      const n = await boot(dialect);
      await account(n, "ada", "Ada", minute(1));
      await makeSuperAdmin(n, "ada");
      await account(n, "ed", "Ed", minute(2));
      await giveRole(
        n,
        "ed",
        await role(n, "media-reader", [["read", "media"]])
      );
      await choose("ed");

      const refused = await gate(n, ["media", "reindex-usage"]);
      expect(refused.code).toBe(2);
      expect(refused.printed).toContain("it needs `update-media`");

      await giveRole(
        n,
        "ed",
        await role(n, "media-editor", [["update", "media"]])
      );
      expect(await gate(n, ["media", "reindex-usage"])).toMatchObject({
        code: 0,
        person: "ed@example.test",
      });
    });
  }
);
