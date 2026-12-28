/**
 * An operation judged on the collection or Single its input names (`entity`), on a site with a
 * database, as each door asks it:
 *
 * - the local door asks the entity's own gate, its code-defined rules included, for a collection
 *   and a Single alike, and finds one made outside the configuration in the database;
 * - a refusal reads nothing of the entries and never looks the name up, whether it exists or not;
 * - the site's door holds an API key to the key's own permissions, narrower than its owner's;
 * - a name the site doesn't have is refused to a super-admin, on both doors.
 *
 * What separates a correct path from a plausible broken one: a check of the stored permission
 * alone lets Ed read what the collection's code rule refuses; a lookup made before the permission
 * is asked shows in what the database is sent; and a key judged by its owner reads what the key
 * was never given.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { recordStatements } from "../../__tests__/helpers/record-statements";
import { siteActorFor } from "../../api/command-door/site-actor";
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
import {
  giveRole,
  role,
} from "../../domains/workflows/__tests__/helpers/step-harness";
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
const MISSING = "ea-nosuch";

const titled = (slug: string) => ({
  slug,
  dbName: slug.replaceAll("-", "_"),
  fields: [text({ name: "title" })],
});

const DECLARED = {
  collections: [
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
/** On the site, and in no configuration the local door is given, as one made in the admin is. */
const built = defineCollection(titled(BUILT));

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
  output: z.object({ items: z.array(z.unknown()) }),
  examples: [{ summary: "The posts", input: { collection: POSTS } }],
  permission: { kind: "entity", action: "read", reason: REASON },
  plan: undefined,
  run: vi.fn(async (context: OperationRunContext, input: unknown) => {
    const { collection = "" } = input as z.output<typeof NAMES>;
    const found = await nextlyOf(context).find({ collection });
    return {
      items: (found.items as Record<string, unknown>[]).map(e => e.title),
    };
  }),
});

const update = writeOperation({
  id: "content.update",
  command: ["content", "update"],
  input: NAMES,
  output: z.object({ single: z.unknown() }),
  examples: [{ summary: "The settings", input: { single: SETTINGS } }],
  permission: { kind: "entity", action: "update", reason: REASON },
  plan: vi.fn(() =>
    Promise.resolve({ steps: ["Update it"], triggers: [], target: {} })
  ),
  run: vi.fn((_context: OperationRunContext, input: unknown) =>
    Promise.resolve({ single: (input as z.output<typeof NAMES>).single })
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

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        collections: [...DECLARED.collections, built],
        singles: DECLARED.singles,
      });
      operations = await assembleOperationList({ core: [list, update] });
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
          ["update", SETTINGS],
          ["update", FOOTER],
        ])
      );
      await account(t, "vi", "Vi", minute(3));
      for (const collection of [POSTS, SEALED, BUILT]) {
        await t.nextly.create({ collection, data: { title: collection } });
      }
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

    /** A run, and every statement the database was sent for it. */
    async function recorded(input: unknown, caller: RunCaller) {
      const recorder = await recordStatements(adapterOf(t), dialect);
      try {
        const outcome = await run(list.id, input, caller);
        return { outcome, statements: [...recorder.statements] };
      } finally {
        recorder.uninstall();
      }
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
        result: { single: SETTINGS },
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

    it("is refused the same for a name the site has and one it doesn't, reading and looking up nothing", async () => {
      const vi = local("vi", "Vi");
      const answers: string[] = [];
      for (const slug of [POSTS, BUILT, MISSING]) {
        const { outcome, statements } = await recorded(
          { collection: slug },
          vi
        );
        answers.push(
          JSON.stringify(refusalOf(outcome)).replaceAll(slug, "<slug>")
        );
        const sent = statements.join("\n");
        expect(sent).not.toMatch(/dynamic_(collections|singles)/);
        expect(sent).not.toContain(slug.replaceAll("-", "_"));
      }
      expect(answers[0]).toContain("`read-<slug>`");
      expect(new Set(answers).size).toBe(1);

      // The control: the recorder sees the lookup made for someone who holds the permission.
      const held = await recorded({ collection: MISSING }, local("ada", "Ada"));
      expect(held.statements.join("\n")).toMatch(/dynamic_collections/);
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
        const ed = await siteActorFor(adapterOf(t))({
          kind: "cli",
          credential: {
            purpose: "cli-sign-in",
            userId: "ed",
            credentialId: "sign-in-1",
          },
        } as unknown as Parameters<ReturnType<typeof siteActorFor>>[0]);
        expect(await ask(ed, BUILT)).toMatchObject({
          status: "done",
          result: { items: [BUILT] },
        });
      });

      it("refuses a key with none of the permission", async () => {
        const key = await edsKey("updates-settings", [["update", SETTINGS]]);
        expect(refusalOf(await ask(key, POSTS))).toMatchObject({
          code: "ACTING_PERSON_NOT_PERMITTED",
          exitCode: 2,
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
