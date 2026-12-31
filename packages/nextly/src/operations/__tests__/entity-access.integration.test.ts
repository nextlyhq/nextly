/**
 * An operation judged on the collection or Single its input names (`entity`), on a site with a
 * database, as each door asks it:
 *
 * - the local door asks the entity's own gate, its code-defined rules included, for a collection
 *   and a Single alike, one made outside the configuration too, so a collection closed to
 *   super-admins refuses them wherever it was closed;
 * - a refusal reads nothing of the entries and is the same for a name the site has and one it
 *   doesn't; the site's door, reached over the network, also never looks the name up for it;
 * - a read rule that answers with a filter lets a read go ahead on both doors, and the run is
 *   given only the entries it matches; on a write it is a refusal, and so it is for an operation
 *   that needs one fixed permission on this machine;
 * - the site's door holds an API key to the key's own permissions, narrower than its owner's;
 * - a name the site doesn't have is refused to a super-admin, on both doors.
 *
 * What separates a correct path from a plausible broken one: a check of the stored permission
 * alone lets Ed read what the collection's code rule refuses, and a super-admin into a collection
 * closed to them; a lookup made before the permission is asked shows in what the site's database
 * is sent; a filter read as a plain yes for a write lets Ed past it; a total counted apart from
 * the handle tells Ed how many entries he may not read; and a key judged by its owner reads what
 * the key was never given.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { recordStatements } from "../../__tests__/helpers/record-statements";
import {
  personHolds,
  personMayPerform,
  siteActorFor,
} from "../../api/command-door/site-actor";
import { requireApiKeyAuth } from "../../auth/middleware";
import {
  account,
  adapterOf,
  makeSuperAdmin,
  minute,
} from "../../cli/__tests__/helpers/local-people";
import { CliError } from "../../cli/errors/cli-error";
import type { GateAnswer } from "../../cli/local-owner/setup-only";
import { defineCollection, defineSingle, text } from "../../config";
import { writeStoredClosedMark } from "../../domains/meta/closed-to-super-admin-marks";
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
import type { NextlyError } from "../../errors/nextly-error";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../plugins/test-nextly";
import type { OperationContext, OperationRunContext } from "../definition";
import { assembleOperationList, type OperationList } from "../list";
import type { ApprovalDecider } from "../run/approval";
import { localCaller } from "../run/local-door";
import { LOCAL_SITE } from "../run/local-site";
import type { OperationRunOutcome, RunCaller } from "../run/request";

import { readOperation, writeOperation } from "./fixtures";
import { NO_ROWS } from "./run-fixtures";

const POSTS = "ea-posts";
const SEALED = "ea-sealed";
const BUILT = "ea-built";
const SETTINGS = "ea-settings";
const FOOTER = "ea-footer";
/** Each person reads and updates their own entries alone, by its code rules. */
const OWN = "ea-own";
/** Closed to super-admins in the configuration, and in the admin. */
const CLOSED_IN_CODE = "ea-closed-code";
const CLOSED_IN_ADMIN = "ea-closed-admin";
const MISSING = "ea-nosuch";

const titled = (slug: string) => ({
  slug,
  dbName: slug.replaceAll("-", "_"),
  fields: [text({ name: "title" })],
});

type Asker = { user: { id: string } | null };
const theirOwn = ({ user }: Asker) => ({ author: { equals: user?.id ?? "" } });

const DECLARED = {
  collections: [
    defineCollection({
      ...titled(OWN),
      access: { read: theirOwn, update: theirOwn },
      fields: [text({ name: "title" }), text({ name: "author" })],
    }),
    defineCollection({ ...titled(CLOSED_IN_CODE), closedToSuperAdmin: true }),
    defineCollection(titled(POSTS)),
    // Its own code rule lets no one but a super-admin read it, whatever they hold.
    defineCollection({ ...titled(SEALED), access: { read: () => false } }),
  ],
  singles: [
    defineSingle({ slug: SETTINGS, fields: [text({ name: "title" })] }),
    defineSingle({
      slug: FOOTER,
      access: { update: () => false },
      fields: [text({ name: "title" })],
    }),
  ],
};
/** On the site, and in no configuration the local door is given, as those made in the admin are. */
const MADE_IN_ADMIN = [BUILT, CLOSED_IN_ADMIN].map(slug =>
  defineCollection(titled(slug))
);

/** A statement that looks up which collections or Singles the site has. */
const LOOKUP = /dynamic_(collections|singles)/;

const REASON = "Needs the permission on the collection or Single it names.";
const NAMES = z
  .object({ collection: z.string().optional(), single: z.string().optional() })
  .strict();

function nextlyOf(context: OperationContext) {
  if (context.site === null) throw new Error("the door gave no site data");
  return context.site.nextly;
}

const list = readOperation({
  id: "content.list",
  command: ["content", "list"],
  input: NAMES,
  output: z.object({ items: z.array(z.unknown()), total: z.number() }),
  examples: [{ summary: "The posts", input: { collection: POSTS } }],
  permission: { kind: "entity", action: "read", reason: REASON },
  plan: vi.fn(() => Promise.resolve({ steps: [], triggers: [], target: {} })),
  run: vi.fn(async (context: OperationRunContext, input: unknown) => {
    const { collection = "" } = input as z.output<typeof NAMES>;
    const found = await nextlyOf(context).find({ collection });
    return {
      items: (found.items as Record<string, unknown>[]).map(e => e.title),
      total: found.meta.total,
    };
  }),
});

const get = readOperation({
  id: "content.get",
  command: ["content", "get"],
  input: z.object({ collection: z.string(), id: z.string() }).strict(),
  output: z.object({ title: z.unknown() }),
  examples: [{ summary: "A post", input: { collection: POSTS, id: "1" } }],
  permission: { kind: "entity", action: "read", reason: REASON },
  plan: undefined,
  run: vi.fn(async (context: OperationRunContext, input: unknown) => {
    const { collection, id } = input as { collection: string; id: string };
    const entry = await nextlyOf(context).findByID({ collection, id });
    return { title: (entry as Record<string, unknown>).title };
  }),
});

/** Needs one fixed permission, on the collection whose read rule answers with a filter. */
const fixed = readOperation({
  id: "own.count",
  command: ["own", "count"],
  input: z.object({}),
  examples: [{ summary: "All", input: {} }],
  permission: { kind: "permission", name: `read-${OWN}` },
  plan: undefined,
  run: vi.fn(() => Promise.resolve({ items: [] })),
});

const update = writeOperation({
  id: "content.update",
  command: ["content", "update"],
  input: NAMES,
  output: z.object({ updated: z.unknown() }),
  examples: [{ summary: "The settings", input: { single: SETTINGS } }],
  permission: { kind: "entity", action: "update", reason: REASON },
  plan: vi.fn(() =>
    Promise.resolve({ steps: ["Update it"], triggers: [], target: {} })
  ),
  run: vi.fn((_context: OperationRunContext, input: unknown) =>
    Promise.resolve({ updated: input })
  ),
});

/** Approval rules that let every run go ahead, on either door: these tests are about access. */
const EVERY_RUN: ApprovalDecider = {
  decide: () => Promise.resolve({ kind: "run" }),
};

/** The refusal an outcome ended with: how it ended, and every part of what it says. */
function refusalOf(outcome: OperationRunOutcome) {
  const { error, status, exitCode } = outcome;
  if (!(error instanceof CliError)) throw new Error(`ended ${status}`);
  const { code, what, why, next, logContext } = error;
  return { status, exitCode, code, what, why, next, logContext };
}

describe.each(getConfiguredTestDialects())(
  "an operation judged on what its input names (%s)",
  dialect => {
    let t: TestNextly;
    let operations: OperationList;
    let local: (id: string, name: string) => RunCaller;
    /** The entry each person wrote in the collection of their own entries. */
    const ownIds = new Map<string, string>();

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        collections: [...DECLARED.collections, ...MADE_IN_ADMIN],
        singles: DECLARED.singles,
      });
      operations = await assembleOperationList({
        core: [list, get, update, fixed],
      });
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      await account(t, "ed", "Ed", minute(2));
      await giveRole(
        t,
        "ed",
        await role(t, "editor", [
          ["read", POSTS],
          ["read", SEALED],
          ["read", BUILT],
          ["read", OWN],
          ["update", OWN],
          ["update", SETTINGS],
          ["update", FOOTER],
        ])
      );
      await account(t, "vi", "Vi", minute(3));
      for (const collection of [
        POSTS,
        SEALED,
        BUILT,
        CLOSED_IN_CODE,
        CLOSED_IN_ADMIN,
      ]) {
        await t.nextly.create({ collection, data: { title: collection } });
      }
      for (const author of ["ed", "vi"]) {
        const made = await t.nextly.create({
          collection: OWN,
          data: { title: `${author}'s`, author },
        });
        ownIds.set(author, String((made.item as { id: unknown }).id));
      }
      await writeStoredClosedMark(
        t.getService("metaService"),
        undefined,
        CLOSED_IN_ADMIN,
        true
      );
      local = (id, name) =>
        gated({
          kind: "person",
          person: {
            kind: "person",
            userId: id,
            email: `${id}@example.test`,
            name,
            role: "",
            chosen: false,
          },
        });
    }, 120_000);

    afterAll(async () => {
      await t.destroy();
    });

    /** Who the local door acts as on the gate's `answer`. */
    const gated = (answer: GateAnswer) =>
      localCaller(adapterOf(t), answer, DECLARED);

    const run = (
      operation: string,
      input: unknown,
      caller: RunCaller,
      door: "local" | "site" = "local",
      site = LOCAL_SITE
    ) =>
      operations.run(
        { operation, input, door, caller },
        { activity: NO_ROWS, approval: EVERY_RUN, site }
      );

    /** Every statement the database was sent for `work`, beside what it answered. */
    async function recorded(work: () => Promise<OperationRunOutcome>) {
      const recorder = await recordStatements(adapterOf(t), dialect);
      try {
        const outcome = await work();
        return { outcome, sent: recorder.statements.join("\n") };
      } finally {
        recorder.uninstall();
      }
    }

    /**
     * That `ask` refuses each of `slugs` with one answer, byte for byte apart from the name, and
     * sends the database nothing that names the entries' tables. Answers what was sent for each.
     */
    async function oneRefusal(
      slugs: readonly string[],
      ask: (slug: string) => Promise<OperationRunOutcome>
    ): Promise<string[]> {
      const answers = new Set<string>();
      const sentFor: string[] = [];
      for (const slug of slugs) {
        const { outcome, sent } = await recorded(() => ask(slug));
        answers.add(
          JSON.stringify(refusalOf(outcome)).replaceAll(slug, "<slug>")
        );
        expect(sent).not.toContain(slug.replaceAll("-", "_"));
        sentFor.push(sent);
      }
      expect([...answers]).toEqual([expect.stringContaining("`read-<slug>`")]);
      return sentFor;
    }

    it("runs for a person who holds the permission, as that person", async () => {
      expect(
        await run(list.id, { collection: POSTS }, local("ed", "Ed"))
      ).toMatchObject({ status: "done", result: { items: [POSTS] } });
    });

    it("is refused where the collection's own code rule refuses, whatever is held", async () => {
      const outcome = await run(
        list.id,
        { collection: SEALED },
        local("ed", "Ed")
      );
      expect(refusalOf(outcome)).toMatchObject({
        status: "refused",
        exitCode: 2,
        code: "ACTING_PERSON_NOT_PERMITTED",
        what: `Ed may not run \`nextly content list\` here: it needs \`read-${SEALED}\`. Nothing was changed.`,
      });
    });

    it("judges a Single by its own permission and its own code rule", async () => {
      const ed = local("ed", "Ed");
      expect(await run(update.id, { single: SETTINGS }, ed)).toMatchObject({
        status: "done",
        result: { updated: { single: SETTINGS } },
      });
      expect(
        refusalOf(await run(update.id, { single: FOOTER }, ed)).what
      ).toContain(`\`update-${FOOTER}\``);
      expect(
        refusalOf(await run(update.id, { single: SETTINGS }, local("vi", "Vi")))
          .what
      ).toContain(`\`update-${SETTINGS}\``);
    });

    it("finds a collection the configuration doesn't declare in the database", async () => {
      for (const caller of [local("ed", "Ed"), local("ada", "Ada")]) {
        expect(await run(list.id, { collection: BUILT }, caller)).toMatchObject(
          { status: "done", result: { items: [BUILT] } }
        );
      }
    });

    it("is refused the same for a name the site has and one it doesn't, reading nothing of the entries", async () => {
      const vi = local("vi", "Vi");
      await oneRefusal([POSTS, BUILT, MISSING], slug =>
        run(list.id, { collection: slug }, vi)
      );
    });

    it("refuses a super-admin a collection closed to them, wherever it was closed", async () => {
      const ada = local("ada", "Ada");
      await oneRefusal([CLOSED_IN_CODE, CLOSED_IN_ADMIN], slug =>
        run(list.id, { collection: slug }, ada)
      );
    });

    describe("on a collection whose rules answer with a filter", () => {
      /** Ed as each door runs him. */
      const EDS = {
        "this machine": async () => ({
          caller: local("ed", "Ed"),
          door: "local" as const,
          site: LOCAL_SITE,
        }),
        "the site's door": async () => ({
          ...(await signedIn("ed")),
          door: "site" as const,
        }),
      };

      describe.each(Object.entries(EDS))("through %s", (_door, asEd) => {
        const ask = async (operation: string, input: unknown) => {
          const { caller, door, site } = await asEd();
          return run(operation, input, caller, door, site);
        };

        it("lists the entries it matches, and counts no other", async () => {
          expect(await ask(list.id, { collection: OWN })).toMatchObject({
            status: "done",
            result: { items: ["ed's"], total: 1 },
          });
        });

        it("answers another's entry as one that doesn't exist", async () => {
          const read = async (id: string) => {
            const { status, exitCode, result, error } = await ask(get.id, {
              collection: OWN,
              id,
            });
            const { code, publicMessage } = error as NextlyError;
            return JSON.stringify({
              status,
              exitCode,
              result,
              code,
              publicMessage,
            }).replaceAll(id, "<id>");
          };
          const theirs = await read(ownIds.get("vi") ?? "");
          expect(theirs).toBe(await read("no-such-entry"));
          expect(theirs).toContain("NOT_FOUND");
          // The control: his own entry is read through the same operation.
          expect(
            await ask(get.id, { collection: OWN, id: ownIds.get("ed") })
          ).toMatchObject({ status: "done", result: { title: "ed's" } });
        });

        it("refuses a write, which names no entry for the filter to hold it to", async () => {
          expect(
            refusalOf(await ask(update.id, { collection: OWN }))
          ).toMatchObject({
            exitCode: 2,
            code: "ACTING_PERSON_NOT_PERMITTED",
            what: `Ed holds \`update-${OWN}\` for some entries alone, such as their own, and \`nextly content update\` can't be held to those. Nothing was changed.`,
          });
        });
      });

      it("refuses an operation that needs one fixed permission, on this machine", async () => {
        expect(
          refusalOf(await run(fixed.id, {}, local("ed", "Ed"))).what
        ).toContain(`\`read-${OWN}\``);
        expect(fixed.run).not.toHaveBeenCalled();
      });
    });

    it("tells a super-admin that a name is none of the site's", async () => {
      expect(
        refusalOf(
          await run(list.id, { collection: MISSING }, local("ada", "Ada"))
        )
      ).toMatchObject({
        status: "refused",
        exitCode: 2,
        code: "INPUT_REFUSED",
        what: `\`nextly content list\` found no collection or Single named \`${MISSING}\`. Nothing was read or changed.`,
      });
    });

    it.each<[string, GateAnswer]>([
      ["while the database has no administrator", { kind: "no-administrator" }],
      ["on a database the gate does not hold", { kind: "not-held" }],
      ["before the gate has passed", { kind: "not-yet" }],
    ])("is refused, needing a person, %s", async (_when, answer) => {
      expect(
        refusalOf(await run(list.id, { collection: POSTS }, gated(answer)))
      ).toMatchObject({ exitCode: 2, code: "OPERATION_NEEDS_PERSON" });
    });

    /** The person `userId`, signed in on the command line, as the site's door runs them. */
    const signedIn = (userId: string) =>
      siteActorFor(adapterOf(t))({
        kind: "cli",
        credential: {
          purpose: "cli-sign-in",
          userId,
          credentialId: `${userId}-sign-in`,
        },
      } as unknown as Parameters<ReturnType<typeof siteActorFor>>[0]);

    describe("through the site's door", () => {
      /** A key of `owner`'s, as the door resolves the caller it is presented by. */
      async function keyOf(owner: string, input: Record<string, unknown>) {
        const service = t.getService("apiKeyService") as unknown as {
          createApiKey: (
            userId: string,
            input: Record<string, unknown>
          ) => Promise<{ key: string }>;
        };
        const { key: secret } = await service.createApiKey(owner, {
          expiresIn: "unlimited",
          ...input,
        });
        const key = await requireApiKeyAuth(
          new Request("http://localhost/admin/api/command", {
            headers: { authorization: `Bearer ${secret}` },
          })
        );
        if (key === null || "statusCode" in key) throw new Error("no key");
        return siteActorFor(adapterOf(t))({ kind: "api-key", key });
      }

      /** A key of Ed's holding `grants` alone. */
      const edsKey = async (name: string, grants: [string, string][]) =>
        keyOf("ed", {
          name,
          tokenType: "role-based",
          roleId: await role(t, name, grants),
        });

      const ask = async (
        actor: Awaited<ReturnType<typeof keyOf>>,
        collection: string
      ) => run(list.id, { collection }, actor.caller, "site", actor.site);

      it("runs for a key that holds the permission", async () => {
        const key = await edsKey("reads-posts", [["read", POSTS]]);
        expect(await ask(key, POSTS)).toMatchObject({
          status: "done",
          result: { items: [POSTS] },
        });
      });

      it("refuses a key what its owner may do and it may not", async () => {
        const key = await edsKey("reads-only-posts", [["read", POSTS]]);
        const refused = refusalOf(await ask(key, BUILT));
        expect(refused).toMatchObject({
          status: "refused",
          exitCode: 2,
          code: "ACTING_PERSON_NOT_PERMITTED",
          what: `Ed's API key may not run \`nextly content list\` here: it needs \`read-${BUILT}\`. Nothing was changed.`,
        });
        // A name the site doesn't have reads the same to it.
        expect(
          JSON.stringify(refusalOf(await ask(key, MISSING))).replaceAll(
            MISSING,
            BUILT
          )
        ).toBe(JSON.stringify(refused));

        // The control: Ed's own sign-in, through the same door.
        const ed = await signedIn("ed");
        expect(await ask(ed, BUILT)).toMatchObject({
          status: "done",
          result: { items: [BUILT] },
        });
      });

      it("refuses an update that a rule narrows to some entries, and says that is what they hold", async () => {
        const updates = async (
          actor: Awaited<ReturnType<typeof keyOf>>,
          collection: string
        ) =>
          refusalOf(
            await run(
              update.id,
              { collection },
              actor.caller,
              "site",
              actor.site
            )
          );
        const says = await updates(await signedIn("ed"), OWN);
        expect(says).toMatchObject({
          status: "refused",
          exitCode: 2,
          code: "ACTING_PERSON_NOT_PERMITTED",
          what: `Ed holds \`update-${OWN}\` for some entries alone, such as their own, and \`nextly content update\` can't be held to those. Nothing was changed.`,
        });
        // Of somebody without the permission, no rule is told: a key that only reads.
        const key = await edsKey("reads-own-alone", [["read", OWN]]);
        expect((await updates(key, OWN)).what).toBe(
          `Ed's API key may not run \`nextly content update\` here: it needs \`update-${OWN}\`. Nothing was changed.`
        );
      });

      it("tells the approval page of a person what a run of theirs is told", async () => {
        const may = personMayPerform("ed");
        expect(await may("read", OWN)).toBe(true);
        expect(await may("update", OWN)).toBe(false);
        expect(await may("read", SEALED)).toBe(false);
        // The permission alone, which reads a write's filter as held.
        expect(await personHolds("ed")(`update-${OWN}`)).toBe(true);
      });

      it("gives a key the entries its owner's rule matches, and no other", async () => {
        const key = await edsKey("reads-own", [["read", OWN]]);
        expect(await ask(key, OWN)).toMatchObject({
          status: "done",
          result: { items: ["ed's"], total: 1 },
        });
      });

      it.each(["a key", "a person"])(
        "refuses %s the same for a name the site has and one it doesn't, looking neither up",
        async who => {
          const actor =
            who === "a key"
              ? await edsKey("reads-nothing-here", [["update", SETTINGS]])
              : await signedIn("vi");
          const sent = await oneRefusal([POSTS, BUILT, MISSING], slug =>
            ask(actor, slug)
          );
          for (const each of sent) expect(each).not.toMatch(LOOKUP);
          // The control: the lookup made for someone who holds the permission is seen.
          const ada = await signedIn("ada");
          const held = await recorded(() => ask(ada, MISSING));
          expect(held.sent).toMatch(LOOKUP);
        }
      );

      it("refuses a super-admin a collection closed to them, wherever it was closed", async () => {
        const ada = await signedIn("ada");
        await oneRefusal([CLOSED_IN_CODE, CLOSED_IN_ADMIN], slug =>
          ask(ada, slug)
        );
      });

      it("refuses a key with none of the permission", async () => {
        const key = await edsKey("updates-settings", [["update", SETTINGS]]);
        expect(refusalOf(await ask(key, POSTS))).toMatchObject({
          code: "ACTING_PERSON_NOT_PERMITTED",
          exitCode: 2,
        });
      });

      it("refuses a super-admin's full-access key a collection closed to them, before the operation's code", async () => {
        const key = await keyOf("ada", {
          name: "everything-but-closed",
          tokenType: "full-access",
        });
        vi.mocked(list.plan!).mockClear();
        vi.mocked(list.run).mockClear();
        await oneRefusal([CLOSED_IN_CODE, CLOSED_IN_ADMIN], slug =>
          ask(key, slug)
        );
        expect(list.plan).not.toHaveBeenCalled();
        expect(list.run).not.toHaveBeenCalled();
        // The control: the same key on a collection closed to no one.
        expect(await ask(key, BUILT)).toMatchObject({ status: "done" });
        expect(list.plan).toHaveBeenCalledTimes(1);
      });

      it("refuses a key what the collection's own rule refuses, before the operation's code", async () => {
        const key = await edsKey("reads-sealed", [["read", SEALED]]);
        vi.mocked(list.plan!).mockClear();
        vi.mocked(list.run).mockClear();
        expect(refusalOf(await ask(key, SEALED))).toMatchObject({
          status: "refused",
          exitCode: 2,
          code: "ACTING_PERSON_NOT_PERMITTED",
          what: `Ed's API key may not run \`nextly content list\` here: it needs \`read-${SEALED}\`. Nothing was changed.`,
        });
        expect(list.plan).not.toHaveBeenCalled();
        expect(list.run).not.toHaveBeenCalled();
      });

      it("refuses a key a write its owner's rule answers with a filter", async () => {
        const key = await edsKey("updates-own", [["update", OWN]]);
        expect(
          refusalOf(
            await run(
              update.id,
              { collection: OWN },
              key.caller,
              "site",
              key.site
            )
          )
        ).toMatchObject({
          exitCode: 2,
          code: "ACTING_PERSON_NOT_PERMITTED",
        });
      });

      it("tells a super-admin's full-access key that a name is none of the site's", async () => {
        const key = await keyOf("ada", {
          name: "everything",
          tokenType: "full-access",
        });
        expect(await ask(key, BUILT)).toMatchObject({ status: "done" });
        expect(refusalOf(await ask(key, MISSING))).toMatchObject({
          status: "refused",
          exitCode: 2,
          code: "INPUT_REFUSED",
        });
      });
    });
  }
);
