/**
 * Who the command line acts as on a database on this machine, on every configured dialect: the
 * earliest-created active administrator by default, the person `nextly whoami --set` chose for
 * this project and database once chosen, and what `nextly whoami` prints for each.
 *
 * "Administrator" is the set the last-super-admin guard keeps: an active account holding the
 * super-admin role with no expiry. An earlier account whose role lapses on a date, or that is
 * deactivated, is passed over; two made at the same moment are ordered by id.
 *
 * The person acted as is the caller a server call is made as: built by `buildUserContext` from
 * their roles, and handed on with `overrideAccess: false`.
 *
 * Driven through the functions `nextly whoami` and the gate run (`runWhoami`,
 * `resolveActingPerson`), over the harness's own connection.
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { buildUserContext } from "../../auth/user-context";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../plugins/test-nextly";
import { runWhoami } from "../commands/whoami";
import { resolveActingPerson } from "../local-owner/acting-person";
import { callOptions, type ActingPerson } from "../local-owner/person";
import { createLogger } from "../utils/logger";

import {
  account,
  adapterOf,
  deactivate,
  makeSuperAdmin,
  minute,
  newPlace,
} from "./helpers/local-people";

let t: TestNextly | undefined;
const folders: string[] = [];

afterEach(async () => {
  await t?.destroy();
  t = undefined;
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  t = await createTestNextly({ dialect });
  return t;
}

/** A new place, removed after the test. */
function place(command = "workflow:stranded") {
  const made = newPlace(command);
  folders.push(made.projectFolder);
  return made;
}

/** The email of the person acted as, or the refusal's code. */
function who(person: ActingPerson): string {
  return person.kind === "person" ? person.email : person.error.code;
}

/** `nextly whoami`, its option given, as its lines and exit code. */
async function whoami(
  n: TestNextly,
  where: ReturnType<typeof place>,
  set?: string
) {
  const lines: string[] = [];
  const code = await runWhoami(
    set === undefined ? {} : { set },
    {
      database: { ...where.database, place: "local" },
      projectFolder: where.projectFolder,
      ownersFolder: where.ownersFolder,
      open: async () => ({ adapter: adapterOf(n), close: async () => {} }),
      write: line => lines.push(line),
    },
    createLogger({ quiet: true })
  );
  return { code, lines };
}

describe.each(getConfiguredTestDialects())(
  "the person the command line acts as (%s)",
  dialect => {
    it("is the earliest active administrator, passing over one who lapses or is deactivated", async () => {
      const n = await boot(dialect);
      // Made first, but holding the role only until a date: not one the guard keeps.
      await account(n, "lapsing", "Lapsing", minute(1));
      await makeSuperAdmin(n, "lapsing", new Date(Date.now() + 86_400_000));
      // Made next, then deactivated.
      await account(n, "gone", "Gone", minute(2));
      await makeSuperAdmin(n, "gone");
      await deactivate(n, "gone");
      // Two made at the same moment: the earlier id comes first.
      await account(n, "bea", "Bea", minute(3));
      await makeSuperAdmin(n, "bea");
      await account(n, "ada", "Ada", minute(3));
      await makeSuperAdmin(n, "ada");
      // An earlier account that is no administrator at all.
      await account(n, "early-editor", "Early", minute(0));

      const person = await resolveActingPerson(adapterOf(n), place());
      expect(who(person)).toBe("ada@example.test");
      expect(person).toMatchObject({ chosen: false, name: "Ada" });
    });

    it("is the person chosen with whoami --set for this project and database, and the default again elsewhere", async () => {
      const n = await boot(dialect);
      await account(n, "ada", "Ada", minute(1));
      await makeSuperAdmin(n, "ada");
      await account(n, "bea", "Bea", minute(2));
      await makeSuperAdmin(n, "bea");
      const here = place();

      const before = await whoami(n, here);
      expect(before.code).toBe(0);
      expect(before.lines).toEqual([
        expect.stringMatching(
          /^local · localhost:5432\/site · PostgreSQL · as Ada \(.+\)$/
        ),
      ]);

      const set = await whoami(n, here, "BEA@example.test");
      expect(set.code).toBe(0);
      expect(set.lines).toEqual([
        expect.stringMatching(
          /^local · localhost:5432\/site · PostgreSQL · as Bea \(.+\)$/
        ),
      ]);
      // The choice is kept by id, with the email the account has.
      const kept = readdirSync(here.ownersFolder).map(
        name =>
          JSON.parse(
            readFileSync(join(here.ownersFolder, name), "utf8")
          ) as Record<string, unknown>
      );
      expect(kept).toEqual([
        expect.objectContaining({
          version: 1,
          userId: "bea",
          email: "bea@example.test",
        }),
      ]);

      // A command needing a person acts as the chosen one now.
      expect(who(await resolveActingPerson(adapterOf(n), here))).toBe(
        "bea@example.test"
      );
      // Another project folder on the same database, with the same record, has made no choice.
      const elsewhere = { ...place(), ownersFolder: here.ownersFolder };
      expect(who(await resolveActingPerson(adapterOf(n), elsewhere))).toBe(
        "ada@example.test"
      );
      // And the same folder on another database neither.
      const otherDatabase = {
        ...here,
        database: { target: "localhost:5432/other", dialect: "PostgreSQL" },
      };
      expect(who(await resolveActingPerson(adapterOf(n), otherDatabase))).toBe(
        "ada@example.test"
      );
    });

    it("refuses whoami --set for an email no active person has, changing nothing", async () => {
      const n = await boot(dialect);
      await account(n, "ada", "Ada", minute(1));
      await makeSuperAdmin(n, "ada");
      await account(n, "gone", "Gone", minute(2));
      await deactivate(n, "gone");
      const here = place();

      expect((await whoami(n, here, "nobody@example.test")).code).toBe(2);
      expect((await whoami(n, here, "gone@example.test")).code).toBe(2);
      expect(who(await resolveActingPerson(adapterOf(n), here))).toBe(
        "ada@example.test"
      );
    });

    it("acts as no one before an administrator exists", async () => {
      const n = await boot(dialect);
      await account(n, "ed", "Ed", minute(1));
      const here = place();

      expect(who(await resolveActingPerson(adapterOf(n), here))).toBe(
        "FIRST_ADMIN_MISSING"
      );
      const refused = await whoami(n, here);
      expect(refused).toEqual({ code: 2, lines: [] });
      // Nor can anyone be chosen until then.
      expect((await whoami(n, here, "ed@example.test")).code).toBe(2);
    });

    it("hands server calls the person, built as every door builds a caller, never trusted", async () => {
      const n = await boot(dialect);
      await account(n, "ada", "Ada", minute(1));
      await makeSuperAdmin(n, "ada");

      const person = await resolveActingPerson(adapterOf(n), place());
      if (person.kind !== "person") throw new Error(who(person));
      expect(callOptions(person)).toEqual({
        user: buildUserContext({
          id: "ada",
          name: "Ada",
          email: "ada@example.test",
          roles: ["super-admin"],
        }),
        overrideAccess: false,
      });
    });

    it("refuses whoami --set with exit 2 where the record kept for this place cannot be read", async () => {
      const n = await boot(dialect);
      await account(n, "ada", "Ada", minute(1));
      await makeSuperAdmin(n, "ada");
      const here = place();
      expect((await whoami(n, here, "ada@example.test")).code).toBe(0);
      const [name] = readdirSync(here.ownersFolder);
      writeFileSync(join(here.ownersFolder, name ?? ""), "{ not json");

      // A refusal of the record, as the plain command and every gated one end with it.
      expect(await whoami(n, here, "ada@example.test")).toEqual({
        code: 2,
        lines: [],
      });
      expect((await whoami(n, here)).code).toBe(2);
    });
  }
);
