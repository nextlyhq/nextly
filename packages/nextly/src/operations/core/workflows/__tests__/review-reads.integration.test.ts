/**
 * `workflows.get`, `workflows.status` and `workflows.waiting` on a site with a database,
 * through each door.
 *
 * - each answers what `nextly.workflows` answers the same caller, with every time as text;
 * - a language its reader may not read the document in is left out;
 * - something that isn't there and something the caller may not read end byte for byte alike, on
 *   either door: a collection, a Single, an entry of a collection they can't read, and one a rule
 *   keeps from them; and for a collection they can't read, no statement touches its entries;
 * - an API key is judged by its own scope, narrower than its owner's, and is known by its own ID;
 * - the waiting list goes through every part once by its cursor, states the total only where it was
 *   counted, and names each document as `workflows.status` takes it.
 *
 * What separates a correct read from a plausible broken one: a refusal that passes on which check
 * refused; a key that sees what its owner does; a cursor page whose size reads as the list's; and a
 * Single named by its stored ID, which no read takes.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { recordStatements } from "../../../../__tests__/helpers/record-statements";
import { siteActorFor } from "../../../../api/command-door/site-actor";
import { requireApiKeyAuth } from "../../../../auth/middleware";
import { adapterOf } from "../../../../cli/__tests__/helpers/local-people";
import { toCliError } from "../../../../cli/errors/from-thrown";
import { defineCollection, text } from "../../../../config";
import {
  bootSteps,
  entry,
  person,
  role,
  saveIn,
  seedState,
} from "../../../../domains/workflows/__tests__/helpers/step-harness";
import { editorial } from "../../../../domains/workflows/__tests__/helpers/step-workflows";
import { workflowDefinitionHash } from "../../../../domains/workflows/hash";
import { NextlyError } from "../../../../errors/nextly-error";
import {
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { NO_ROWS } from "../../../__tests__/run-fixtures";
import { assembleOperationList, type OperationList } from "../../../list";
import type { ApprovalDecider } from "../../../run/approval";
import { localCaller } from "../../../run/local-door";
import { LOCAL_SITE } from "../../../run/local-site";
import type {
  OperationRunOutcome,
  RunCaller,
  SiteHandles,
} from "../../../run/request";
import { WORKFLOWS_OPERATIONS } from "../index";
import type {
  WaitingListOutput,
  WorkflowGetOutput,
  WorkflowStatusOutput,
} from "../input";

/** Its rule keeps the entry titled `Locked` from everyone but a super-admin. */
const GUARDED = "rsr-guarded";
const guarded = defineCollection({
  slug: GUARDED,
  dbName: "rsr_guarded",
  status: true,
  versions: { drafts: true },
  workflow: editorial,
  access: { read: () => ({ title: { not_equals: "Locked" } }) },
  fields: [text({ name: "title" })],
});

/** Approval rules that let every run go ahead: these tests are about what a read tells. */
const EVERY_RUN: ApprovalDecider = {
  decide: () => Promise.resolve({ kind: "run" }),
};

/** Who a run acts as, through which door. */
interface Reader {
  readonly caller: RunCaller;
  readonly door: "local" | "site";
  readonly site: SiteHandles;
}

type OperationId = "workflows.get" | "workflows.status" | "workflows.waiting";

/** What a run that ended well answered, or the test fails naming how it ended. */
function answered<T>(outcome: OperationRunOutcome): T {
  if (outcome.status !== "done") {
    throw new Error(`ended ${outcome.status}`, { cause: outcome.error });
  }
  return outcome.result as T;
}

/** Everything a refused run says, on this machine and as a site's door sends it, as one text. */
function refusalOf(outcome: OperationRunOutcome): string {
  const { status, exitCode, result, error } = outcome;
  if (!NextlyError.is(error)) throw new Error(`ended ${status}`);
  // Its words and codes, without the moment it was thrown at.
  const { code, what, why, next } = toCliError(error);
  return JSON.stringify({
    status,
    exitCode,
    result,
    cli: { code, what, why, next },
    site: {
      code: error.code,
      message: error.publicMessage,
      data: error.publicData,
      status: error.statusCode,
      reason: error.logContext?.reason,
    },
  });
}

const HASH = workflowDefinitionHash(editorial);

/** What a document in no workflow is answered with, and any to someone who only reads it. */
const NOTHING_OF_A_REVIEW = {
  workflow: null,
  parts: [],
  mayPublishWithoutReview: false,
};

/**
 * Rae reads everything here, edits pages, letters and guarded entries, and may
 * clear a page; Ori only reads, so is told nothing of a review; Nia holds nothing at all.
 */
type Person = "rae" | "ori" | "nia";

describe.each(getConfiguredTestDialects())(
  "reading review state (%s)",
  dialect => {
    let t: TestNextly;
    let operations: OperationList;
    const ids: Record<
      "oldest" | "middle" | "newest" | "letter" | "open" | "locked",
      string
    > = {
      oldest: "",
      middle: "",
      newest: "",
      letter: "",
      open: "",
      locked: "",
    };

    const run = (
      { caller, door, site }: Reader,
      operation: OperationId,
      input: Record<string, unknown> = {}
    ) =>
      operations.run(
        { operation, input, door, caller },
        { activity: NO_ROWS, approval: EVERY_RUN, site }
      );

    const local = (id: Person): Promise<Reader> =>
      Promise.resolve({
        caller: localCaller(
          adapterOf(t),
          {
            kind: "person",
            person: {
              kind: "person",
              userId: id,
              email: `${id}@example.test`,
              name: id,
              role: "",
              chosen: false,
            },
          },
          { collections: [], singles: [] }
        ),
        door: "local",
        site: LOCAL_SITE,
      });

    const signedIn = async (id: Person): Promise<Reader> => {
      const actorFor = siteActorFor(adapterOf(t));
      return {
        ...(await actorFor({
          kind: "cli",
          credential: {
            purpose: "cli-sign-in",
            userId: id,
            credentialId: `${id}-sign-in`,
          },
        } as unknown as Parameters<typeof actorFor>[0])),
        door: "site",
      };
    };

    /** A key of Rae's holding only `grants`, through the site's door. */
    const keyOf = async (
      name: string,
      grants: [string, string][]
    ): Promise<Reader> => {
      const service = t.getService("apiKeyService") as unknown as {
        createApiKey: (
          userId: string,
          input: Record<string, unknown>
        ) => Promise<{ key: string }>;
      };
      const made = await service.createApiKey("rae", {
        name,
        expiresIn: "unlimited",
        tokenType: "role-based",
        roleId: await role(t, name, grants),
      });
      const key = await requireApiKeyAuth(
        new Request("http://localhost/admin/api/command", {
          headers: { authorization: `Bearer ${made.key}` },
        })
      );
      if (key === null || "statusCode" in key) throw new Error("no key");
      const actorFor = siteActorFor(adapterOf(t));
      return { ...(await actorFor({ kind: "api-key", key })), door: "site" };
    };

    beforeAll(async () => {
      t = await bootSteps(dialect, undefined, {
        tablePrefix: "rsr_",
        perLanguageStorage: true,
        collections: [guarded],
      });
      operations = await assembleOperationList({ core: WORKFLOWS_OPERATIONS });
      await person(t, "rae", [
        ["read", "posts"],
        ["read", "pages"],
        ["read", "letters"],
        ["read", "banner"],
        ["read", GUARDED],
        ["update", "pages"],
        ["update", "letters"],
        ["update", GUARDED],
        ["sign-off", "pages"],
        ["sign-off", "banner"],
      ]);
      await person(t, "ori", [
        ["read", "pages"],
        ["read", "letters"],
        ["read", "banner"],
      ]);
      await person(t, "nia", []);

      // Three pages in Legal check, each waiting for whoever may clear it, a day apart.
      for (const [index, name] of (
        ["oldest", "middle", "newest"] as const
      ).entries()) {
        ids[name] = await entry(t, "pages");
        await seedState(
          t,
          {
            scopeKind: "collection",
            scopeSlug: "pages",
            entryId: ids[name],
            part: null,
          },
          "legal",
          {
            definitionHash: HASH,
            enteredAt: new Date(Date.UTC(2026, 10, 2 + index, 10)),
          }
        );
      }
      // The Single, sent to Legal check after the pages.
      const banner = (await t.nextly.updateSingle({
        slug: "banner",
        data: { title: "Sale", _overwrite: true },
      } as never)) as { item?: { id?: unknown }; id?: unknown };
      await seedState(
        t,
        {
          scopeKind: "single",
          scopeSlug: "banner",
          entryId: String(banner.item?.id ?? banner.id),
          part: null,
        },
        "legal",
        {
          definitionHash: HASH,
          enteredAt: new Date(Date.UTC(2026, 10, 9, 10)),
        }
      );
      ids.letter = await entry(t, "letters");
      await saveIn(t, "letters", ids.letter, "es", { title: "Hola" });
      ids.open = await entry(t, GUARDED);
      ids.locked = await entry(t, GUARDED);
      await saveIn(t, GUARDED, ids.locked, "en", { title: "Locked" });
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
    });

    describe.each([
      ["this machine", local],
      ["the site's door", signedIn],
    ])("through %s", (_door, as) => {
      it("get answers the workflow attached, as nextly.workflows does", async () => {
        const read = answered<WorkflowGetOutput>(
          await run(await as("rae"), "workflows.get", { collection: "pages" })
        );
        expect(read).toEqual(
          await t.nextly.workflows.definitionOf({
            overrideAccess: true,
            collection: "pages",
          })
        );
        expect(read.workflow?.stages.map(stage => stage.name)).toEqual([
          "writing",
          "legal",
          "hold",
          "cleared",
        ]);
        expect(
          answered(
            await run(await as("rae"), "workflows.get", { single: "banner" })
          )
        ).toEqual(read);
      });

      it("status answers what nextly.workflows answers that person, each time as text", async () => {
        const document = { collection: "pages", id: ids.oldest };
        const read = answered<WorkflowStatusOutput>(
          await run(await as("rae"), "workflows.status", document)
        );
        const direct = await t.nextly.workflows.reviewState({
          overrideAccess: false,
          user: { id: "rae" },
          document,
        });
        expect(read).toEqual(JSON.parse(JSON.stringify(direct)));
        expect(read.parts).toHaveLength(1);
        expect(read.parts[0]).toMatchObject({
          part: null,
          stage: "legal",
          enteredAt: "2026-11-02T10:00:00.000Z",
        });
        expect(
          read.parts[0].steps.find(step => step.name === "clear")?.mayTake
        ).toBe(true);
      });

      it("status leaves out a language its reader may not read the document in", async () => {
        const document = { collection: "letters", id: ids.letter };
        const trusted = await t.nextly.workflows.reviewState({
          overrideAccess: true,
          document,
        });
        expect(trusted.parts.map(part => part.part)).toContain("es");
        const read = answered<WorkflowStatusOutput>(
          await run(await as("rae"), "workflows.status", document)
        );
        expect(read.parts.map(part => part.part)).toContain("en");
        expect(read.parts.map(part => part.part)).not.toContain("es");
      });

      it("status tells someone who only reads nothing of a review, whether one is under way or not", async () => {
        const ori = await as("ori");
        for (const document of [
          { collection: "pages", id: ids.oldest },
          { collection: "letters", id: ids.letter },
          { single: "banner" },
        ]) {
          expect(
            answered(await run(ori, "workflows.status", document)),
            JSON.stringify(document)
          ).toEqual(NOTHING_OF_A_REVIEW);
        }
      });

      it("answers a collection or Single that isn't there and one not theirs byte for byte alike", async () => {
        const nia = await as("nia");
        for (const [operation, there, missing] of [
          ["workflows.get", { collection: "pages" }, { collection: "pagez" }],
          ["workflows.get", { single: "banner" }, { single: "bannez" }],
          [
            "workflows.status",
            { collection: "pages", id: ids.oldest },
            { collection: "pagez", id: ids.oldest },
          ],
          ["workflows.status", { single: "banner" }, { single: "bannez" }],
        ] as const) {
          const notTheirs = refusalOf(await run(nia, operation, there));
          expect(notTheirs).toContain('"code":"NOT_FOUND"');
          const notThere = refusalOf(await run(nia, operation, missing));
          // The same but for the name, which the caller typed.
          expect(
            notThere.replaceAll("pagez", "pages").replaceAll("bannez", "banner")
          ).toBe(notTheirs);
        }
      });

      it("answers an entry that isn't there and one not theirs byte for byte alike", async () => {
        const rae = await as("rae");
        expect(
          answered<WorkflowStatusOutput>(
            await run(rae, "workflows.status", {
              collection: GUARDED,
              id: ids.open,
            })
          ).workflow?.slug
        ).toBe("editorial");
        const refused = async (who: Reader, collection: string, id: string) =>
          refusalOf(await run(who, "workflows.status", { collection, id }));
        const locked = await refused(rae, GUARDED, ids.locked);
        expect(locked).toContain('"code":"NOT_FOUND"');
        expect(await refused(rae, GUARDED, "no-such-entry")).toBe(locked);
        // Nor does it tell someone who can't read the collection which of its IDs exist.
        const nia = await as("nia");
        expect(await refused(nia, GUARDED, ids.open)).toBe(locked);
        expect(await refused(nia, GUARDED, "no-such-entry")).toBe(locked);
      });

      it("reads nothing of a document before its collection is found readable", async () => {
        const touching = async (who: Reader) => {
          const recorder = await recordStatements(adapterOf(t), dialect);
          try {
            await run(who, "workflows.status", {
              collection: "pages",
              id: ids.oldest,
            });
            await run(who, "workflows.waiting");
          } finally {
            recorder.uninstall();
          }
          return recorder.statements.filter(text => text.includes("rsr_"));
        };
        // The control: the same reads by someone who may do reach the table.
        expect((await touching(await as("rae"))).length).toBeGreaterThan(0);
        expect(await touching(await as("nia"))).toEqual([]);
      });

      it("lists each waiting part once by its cursor, oldest first, the total where it was counted", async () => {
        const rae = await as("rae");
        const page = async (input: Record<string, unknown>) =>
          answered<WaitingListOutput>(
            await run(rae, "workflows.waiting", input)
          );
        const whole = await page({});
        const documents = [
          ...[ids.oldest, ids.middle, ids.newest].map(id => ({
            collection: "pages",
            id,
          })),
          // A Single by its slug alone, as `workflows.status` takes it.
          { single: "banner" },
        ];
        expect(whole.items.map(item => item.document)).toEqual(documents);
        expect(whole.meta).toEqual({
          limit: 20,
          next: null,
          total: 4,
          truncated: false,
        });
        expect(whole.items[0]).toMatchObject({
          title: "Hello",
          stage: "legal",
          stageLabel: "Legal check",
          enteredAt: "2026-11-02T10:00:00.000Z",
        });

        const walked: unknown[] = [];
        let after: string | undefined;
        do {
          const read = await page({
            limit: 3,
            ...(after === undefined ? {} : { after }),
          });
          // Counted on the first page alone: a later one knows only its own size.
          expect(read.meta.total).toBe(after === undefined ? 4 : null);
          walked.push(...read.items.map(item => item.document));
          after = read.meta.next ?? undefined;
        } while (after !== undefined && walked.length < 10);
        expect(walked).toEqual(documents);

        for (const document of documents) {
          const read = answered<WorkflowStatusOutput>(
            await run(rae, "workflows.status", document)
          );
          expect(read.parts[0].stage).toBe("legal");
          // Handed over whole, as the list gave it, it is the same document.
          expect(
            answered(await run(rae, "workflows.status", { document }))
          ).toEqual(read);
        }
      });

      it("lists nothing for someone nothing waits for", async () => {
        const read = answered<WaitingListOutput>(
          await run(await as("nia"), "workflows.waiting")
        );
        expect(read).toEqual({
          items: [],
          meta: { limit: 20, next: null, total: 0, truncated: false },
        });
      });
    });

    describe("with an API key", () => {
      it("answers by the key's own scope, never its owner's", async () => {
        const document = { collection: "pages", id: ids.oldest };
        // Its owner is told of the review; a key that only reads is not.
        const reads = await keyOf("rsr-reads-pages", [["read", "pages"]]);
        expect(
          answered(await run(reads, "workflows.status", document))
        ).toEqual(NOTHING_OF_A_REVIEW);
        const key = await keyOf("rsr-edits-pages", [
          ["read", "pages"],
          ["update", "pages"],
        ]);
        const read = answered<WorkflowStatusOutput>(
          await run(key, "workflows.status", document)
        );
        expect(read.parts[0].stage).toBe("legal");
        // Its owner may clear the page; the key holds no such step.
        expect(
          read.parts[0].steps.find(step => step.name === "clear")?.mayTake
        ).toBe(false);
        expect(
          answered<WaitingListOutput>(await run(key, "workflows.waiting")).items
        ).toEqual([]);

        // What its owner reads and it does not, answered as a name nothing has.
        const refused = async (collection: string) =>
          refusalOf(await run(key, "workflows.get", { collection }));
        expect(
          (await refused("letterz")).replaceAll("letterz", "letters")
        ).toBe(await refused("letters"));
      });
    });

    describe("an input that names", () => {
      it.each([
        ["neither a collection nor a Single", "workflows.get", {}],
        [
          "both a collection and a Single",
          "workflows.get",
          { collection: "pages", single: "banner" },
        ],
        [
          "a collection and no entry of it",
          "workflows.status",
          { collection: "pages" },
        ],
        [
          "an ID beside a Single",
          "workflows.status",
          { single: "banner", id: "an-id" },
        ],
        [
          "a cursor this list did not give",
          "workflows.waiting",
          { after: "eyJvIjoxfQ" },
        ],
        [
          "who to ask as",
          "workflows.waiting",
          { user: { id: "rae" }, overrideAccess: true },
        ],
      ] as const)(
        "%s is refused before anything is read",
        async (_what, operation, input) => {
          const outcome = await run(await local("rae"), operation, input);
          expect(outcome.status).toBe("invalid");
        }
      );
    });
  }
);
