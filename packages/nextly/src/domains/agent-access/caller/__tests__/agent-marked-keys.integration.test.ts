/**
 * An API key an admin marked as an agent's, on every configured dialect:
 * marked through the real key routes, stored in the site's own database, and
 * used at REST and at the command door with their real checks.
 *
 * - A key is marked when it is made or edited, and the mark can come off;
 *   the keys list says so, and each mark is in the key's row of the activity
 *   log: the creation row says whether the key is an agent's, and an edit
 *   names the mark among what changed. An edit that leaves the mark alone
 *   keeps it.
 * - A marked key is an agent: its REST write is recorded as an agent acting
 *   for the key, through the REST door, with the key as the credential; an
 *   unmarked key's write is the key's alone, as before.
 * - At the command door a marked key is the agent's-key caller, held to the
 *   AI access level as an agent is, where an unmarked key with the same
 *   grants is not; its runs are recorded as an agent's.
 * - An act kept for a person is refused to a marked key at the door, at
 *   Full, as to an unmarked one, and runs for the person's own sign-in.
 *   Each such act through REST: `agent-marked-key-person-acts`.
 * - While AI access is Off, set so or held there by `NEXTLY_AI=off` or the
 *   config's `ai: "off"`, a marked key is refused on REST, reads and writes
 *   alike, naming the switch, and the Direct API's key check calls it not
 *   valid; an unmarked key is untouched, and the marked key works again once
 *   the level is above Off.
 * - A database `nextly migrate` has not yet given the mark keeps every key
 *   authenticating, as an ordinary key.
 *
 * What separates a correct implementation from a plausible broken one: a
 * mark accepted but not stored, or stored but not read back; a mark dropped
 * from its activity row; an edit of the name that clears the mark; a marked
 * key classified as an ordinary key at either door, or an ordinary key
 * classified as an agent's; a mark that lifts a person-only refusal; and a
 * marked key let in at Off, or an ordinary key shut out there.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { createCommandDoor } from "../../../../api/command-door/route";
import { siteActorFor } from "../../../../api/command-door/site-actor";
import { commandDoorSiteReads } from "../../../../api/command-door/site-state";
import {
  CURRENT_PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "../../../../api/command-door/discovery/protocol";
import {
  createCliCredentialService,
  type CliCredentialService,
} from "../../../../auth/cli-credentials/service";
import { cliCredentialStore } from "../../../../auth/cli-credentials/store";
import { requireApiKeyAuth } from "../../../../auth/middleware";
import {
  account,
  makeSuperAdmin,
  minute,
} from "../../../../cli/__tests__/helpers/local-people";
import { defineCollection, text } from "../../../../config";
import {
  readOperation,
  writeOperation,
} from "../../../../operations/__tests__/fixtures";
import type {
  OperationContext,
  OperationRunContext,
} from "../../../../operations/definition";
import { assembleOperationList } from "../../../../operations/list";
import { OPERATION_RUN_ACTIVITY_COLLECTION } from "../../../../operations/run/activity";
import { rateLimitClient } from "../../../../plugins/routes/route-options";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../../routeHandler";
import { consoleLogger } from "../../../../shared/types";
import type { AIAccessLevel } from "../../../ai/ai-contract";
import { forgetAILock, recordAILock } from "../../../ai/ai-switch";
import {
  rest,
  securityRows,
} from "../../../audit/__tests__/security-rows-fixture";
import { AI_ACCESS_META_KEY } from "../../../command-door/ai-access-level";
import { memoryChangeLimit } from "../../limits/__tests__/helpers/memory-change-limit";
import { createCommandDoorLimits } from "../../../limits/command-door-limits";
import { createMemoryLimitStore } from "../../../limits/memory-limit-store";
import { MetaService } from "../../../meta/services/meta-service";

const SITE = "http://localhost";
const SECRET = process.env.NEXTLY_SECRET ?? "";

/** This suite's own collection. */
const NOTES = "agent-key-notes";

const COLLECTIONS = [
  defineCollection({
    slug: NOTES,
    dbName: "amk_notes",
    fields: [text({ name: "title" })],
  }),
];

interface Answer {
  status: number;
  body: Record<string, unknown>;
}

/** A key as the create route answers it. */
interface Created {
  key: string;
  doc: { id: string; forAgent?: boolean };
}

/** The error code of an answer, or undefined for one that is not an error. */
function codeOf(answer: Answer): string | undefined {
  return (answer.body.error as { code?: string } | undefined)?.code;
}

/** The Direct API the door handed an operation, as the person it acts for. */
function nextlyOf(context: OperationContext) {
  if (context.site === null) throw new Error("the door gave no site data");
  return context.site.nextly;
}

/** A read of the notes' titles, through the door's handle. */
const readNotes = readOperation({
  id: `${NOTES}.titles`,
  command: [NOTES, "titles"],
  input: z.object({}),
  output: z.object({ titles: z.array(z.unknown()) }),
  examples: [{ summary: "Every title", input: {} }],
  permission: { kind: "permission", name: `read-${NOTES}` },
  run: vi.fn(async (context: OperationRunContext) => {
    const found = await nextlyOf(context).find({ collection: NOTES });
    return {
      titles: (found.items as Record<string, unknown>[]).map(
        entry => entry.title
      ),
    };
  }),
});

/** A change to the notes, above what an agent may run at Drafts. */
const renameNotes = writeOperation({
  id: `${NOTES}.rename`,
  command: [NOTES, "rename"],
  input: z.object({}),
  output: z.object({ renamed: z.boolean() }),
  examples: [{ summary: "Rename", input: {} }],
  permission: { kind: "permission", name: `update-${NOTES}` },
  run: vi.fn(() => Promise.resolve({ renamed: true })),
});

/** An act kept for a person, at a level an agent at Full may run. */
const approveNote = writeOperation({
  id: `${NOTES}.approve`,
  command: [NOTES, "approve"],
  input: z.object({}),
  output: z.object({ approved: z.boolean() }),
  examples: [{ summary: "Approve", input: {} }],
  permission: { kind: "permission", name: `update-${NOTES}` },
  personOnly: true,
  run: vi.fn(() => Promise.resolve({ approved: true })),
});

for (const dialect of getConfiguredTestDialects()) {
  describe(`API keys marked as an agent's — ${dialect}`, () => {
    let t: TestNextly;
    let meta: MetaService;
    let credentials: CliCredentialService;
    let door: (req: Request, params: readonly string[]) => Promise<Response>;

    /** Store `level` as the AI access setting, as Settings would. */
    async function storeLevel(level: AIAccessLevel): Promise<void> {
      await meta.upsert(AI_ACCESS_META_KEY, {
        changeId: `test-${level}-${Math.random()}`,
        level,
        changedAt: new Date().toISOString(),
        changedBy: null,
        via: "settings",
      });
    }

    /** A key Ada makes through the key route, marked or not. */
    async function makeKey(
      name: string,
      mark: Record<string, unknown> = {}
    ): Promise<Created> {
      const res = await rest({ session: "ada" }, "POST", ["api-keys"], {
        name,
        tokenType: "full-access",
        // An agent's key always ends; any other key here never does.
        expiresIn: mark.forAgent === true ? "30d" : "unlimited",
        ...mark,
      });
      expect(res.status, await res.clone().text()).toBe(201);
      return ((await res.json()) as { item: Created }).item;
    }

    /** Ada's edit of the key `id` through the key route. */
    async function editKey(
      id: string,
      body: Record<string, unknown>
    ): Promise<{ forAgent?: boolean; name: string }> {
      const res = await rest(
        { session: "ada" },
        "PATCH",
        ["api-keys", id],
        body
      );
      expect(res.status, await res.clone().text()).toBe(200);
      return (
        (await res.json()) as { item: { forAgent?: boolean; name: string } }
      ).item;
    }

    /** The key `id` as the keys list shows it to Ada. */
    async function listed(id: string): Promise<{ forAgent?: boolean }> {
      const res = await rest({ session: "ada" }, "GET", ["api-keys"]);
      expect(res.status).toBe(200);
      const { items } = (await res.json()) as {
        items: Array<{ id: string; forAgent?: boolean }>;
      };
      const found = items.find(item => item.id === id);
      if (!found) throw new Error(`key ${id} is not listed`);
      return found;
    }

    /** The activity rows of the key `id`, of `kind`, in the order written. */
    async function keyRows(id: string, kind: string) {
      return (await securityRows(t, [kind])).filter(
        row => row.metadata?.apiKeyId === id
      );
    }

    /** A REST call with `key`, answered as status, error code and message. */
    async function restWith(
      key: string,
      method: "GET" | "POST"
    ): Promise<{ status: number; code?: string; message?: string }> {
      const handlers = createDynamicHandlers();
      const request = new Request(`${SITE}/api/collections/${NOTES}/entries`, {
        method,
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        ...(method === "POST"
          ? { body: JSON.stringify({ title: "written at Off" }) }
          : {}),
      });
      const context = {
        params: Promise.resolve({ params: ["collections", NOTES, "entries"] }),
      };
      const res =
        method === "GET"
          ? await handlers.GET(request, context)
          : await handlers.POST(request, context);
      const body = (await res.json()) as {
        error?: { code?: string; message?: string };
      };
      return {
        status: res.status,
        ...(body.error?.code === undefined ? {} : { code: body.error.code }),
        ...(body.error?.message === undefined
          ? {}
          : { message: body.error.message }),
      };
    }

    /** How many notes hold the title a refused write would have given. */
    async function notesWrittenAtOff(): Promise<number> {
      const found = await t.nextly.find({ collection: NOTES });
      return (found.items as Record<string, unknown>[]).filter(
        entry => entry.title === "written at Off"
      ).length;
    }

    /** A note made through REST with `key`. */
    async function writeWith(key: string): Promise<string> {
      const res = await createDynamicHandlers().POST(
        new Request(`${SITE}/api/collections/${NOTES}/entries`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ title: `by ${key.slice(8, 14)}` }),
        }),
        {
          params: Promise.resolve({
            params: ["collections", NOTES, "entries"],
          }),
        }
      );
      expect(res.status, await res.clone().text()).toBe(201);
      return String(((await res.json()) as { item: { id: string } }).item.id);
    }

    /** The activity row of the note `entryId`'s creation. */
    async function creationRowOf(entryId: string) {
      const rows = await t.adapter.select<{
        entryId: string | null;
        action: string;
        actorType: string;
        userId: string | null;
        agentName: string | null;
        door: string | null;
        credentialId: string | null;
      }>("activity_log");
      const found = rows.filter(
        row => row.entryId === entryId && row.action === "create"
      );
      expect(found).toHaveLength(1);
      return found[0];
    }

    /** Call the command door with `token`. */
    async function serve(body: unknown, token: string): Promise<Answer> {
      const response = await door(
        new Request(`${SITE}/api/command`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            [PROTOCOL_VERSION_HEADER]: String(CURRENT_PROTOCOL_VERSION),
          },
          body: JSON.stringify(body),
        }),
        ["command"]
      );
      return {
        status: response.status,
        body: (await response.json()) as Record<string, unknown>,
      };
    }

    beforeAll(async () => {
      recordAILock({ environment: {} });
      t = await createTestNextly({ dialect, collections: COLLECTIONS });
      meta = new MetaService(t.adapter, consoleLogger);
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      credentials = createCliCredentialService({
        store: cliCredentialStore(t.adapter),
        secret: SECRET,
      });

      const list = await assembleOperationList({
        core: [readNotes, renameNotes, approveNote],
      });
      door = createCommandDoor(() =>
        Promise.resolve({
          meta,
          credentials,
          apiKeys: requireApiKeyAuth,
          changes: memoryChangeLimit(),
          limits: createCommandDoorLimits({
            store: createMemoryLimitStore(),
            secret: SECRET,
            singleInstance: true,
            transactions: { transactionOpenInFlow: () => false },
            clientAddress: () => "203.0.113.9",
            clientOf: rateLimitClient,
          }),
          operations: () => Promise.resolve(list),
          actorFor: siteActorFor(t.adapter),
          runs: () => t.getService("dataRuns"),
          siteState: commandDoorSiteReads,
          phoneSignInAllowed: () => true,
        })
      );
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
      forgetAILock();
    });

    beforeEach(async () => {
      recordAILock({ environment: {} });
      await storeLevel("full");
      vi.clearAllMocks();
    });

    it("marks a key as an agent's when it is made, shows it in the list, and records it in the key's activity row", async () => {
      const marked = await makeKey("agent key", { forAgent: true });
      const plain = await makeKey("app key");

      expect(marked.doc.forAgent).toBe(true);
      expect(plain.doc.forAgent).toBe(false);
      expect((await listed(marked.doc.id)).forAgent).toBe(true);
      expect((await listed(plain.doc.id)).forAgent).toBe(false);

      const [markedRow] = await keyRows(marked.doc.id, "api-key-created");
      expect(markedRow?.metadata).toMatchObject({
        name: "agent key",
        forAgent: true,
      });
      const [plainRow] = await keyRows(plain.doc.id, "api-key-created");
      expect(plainRow?.metadata).toMatchObject({
        name: "app key",
        forAgent: false,
      });
      // Neither row holds the key.
      for (const [row, made] of [
        [markedRow, marked],
        [plainRow, plain],
      ] as const) {
        expect(JSON.stringify(row?.raw)).not.toContain(made.key);
      }
    });

    it("refuses to make an agent's key that never ends, and makes no key", async () => {
      const before = await rest({ session: "ada" }, "GET", ["api-keys"]);
      const count = async (res: Response) =>
        ((await res.json()) as { items: unknown[] }).items.length;
      const listedBefore = await count(before);

      const refused = await rest({ session: "ada" }, "POST", ["api-keys"], {
        name: "never-ending agent key",
        tokenType: "full-access",
        expiresIn: "unlimited",
        forAgent: true,
      });

      expect(refused.status, await refused.clone().text()).toBe(400);
      expect(await refused.text()).toContain("must end");
      expect(
        await count(await rest({ session: "ada" }, "GET", ["api-keys"]))
      ).toBe(listedBefore);
    });

    /** Ada's edit of the key `id`, answered whatever its status: status and body. */
    async function tryEdit(
      id: string,
      body: Record<string, unknown>
    ): Promise<{ status: number; text: string }> {
      const res = await rest(
        { session: "ada" },
        "PATCH",
        ["api-keys", id],
        body
      );
      return { status: res.status, text: await res.text() };
    }

    /** The key `id` as stored: its mark and when it ends. */
    async function storedKey(
      id: string
    ): Promise<{ forAgent: boolean; expiresAt: unknown; name: unknown }> {
      const [row] = await t.adapter.select<Record<string, unknown>>(
        "api_keys",
        {
          where: { and: [{ column: "id", op: "=", value: id }] },
        }
      );
      return {
        forAgent: Boolean(row?.for_agent ?? row?.forAgent),
        expiresAt: row?.expires_at ?? row?.expiresAt ?? null,
        name: row?.name,
      };
    }

    it.each([
      ["marks a key that never ends", "unlimited", false, { forAgent: true }],
      [
        "asks an agent's key never to end",
        "30d",
        true,
        { expiresIn: "unlimited" },
      ],
      [
        "marks a key that never ends and asks it never to end",
        "unlimited",
        false,
        { forAgent: true, expiresIn: "unlimited" },
      ],
    ] as const)(
      "refuses an edit that %s, and changes nothing",
      async (_case, expiresIn, forAgent, body) => {
        const made = await makeKey(`edit refused ${Math.random()}`, {
          expiresIn,
          forAgent,
        });
        const before = await storedKey(made.doc.id);

        const refused = await tryEdit(made.doc.id, body);

        expect(refused.status, refused.text).toBe(400);
        expect(refused.text).toContain("A key for an agent must end");
        expect(await storedKey(made.doc.id)).toEqual(before);
      }
    );

    it("still renames an agent's key that already never ends, from before the rule", async () => {
      // Made past the route's rule, as such a key was made before it.
      const service = t.getService("apiKeyService") as unknown as {
        createApiKey: (
          userId: string,
          input: Record<string, unknown>
        ) => Promise<{ meta: { id: string } }>;
      };
      const old = await service.createApiKey("ada", {
        name: "old agent key",
        tokenType: "full-access",
        expiresIn: "unlimited",
        forAgent: true,
      });

      const renamed = await tryEdit(old.meta.id, {
        name: "renamed old agent key",
      });
      expect(renamed.status, renamed.text).toBe(200);
      // The mark sent unchanged with a rename goes through too.
      const resent = await tryEdit(old.meta.id, {
        name: "renamed again",
        forAgent: true,
      });
      expect(resent.status, resent.text).toBe(200);
      expect(await storedKey(old.meta.id)).toMatchObject({
        forAgent: true,
        expiresAt: null,
        name: "renamed again",
      });
    });

    it("marks a key when it is edited, keeps the mark through a rename, and takes it off, each change in the activity log", async () => {
      // A key that ends: one that never ends can't be marked.
      const made = await makeKey("later agent key", { expiresIn: "30d" });
      expect(made.doc.forAgent).toBe(false);

      expect((await editKey(made.doc.id, { forAgent: true })).forAgent).toBe(
        true
      );
      expect((await listed(made.doc.id)).forAgent).toBe(true);
      // A rename that says nothing of the mark keeps it.
      const renamed = await editKey(made.doc.id, { name: "renamed agent key" });
      expect(renamed).toMatchObject({
        name: "renamed agent key",
        forAgent: true,
      });
      expect((await editKey(made.doc.id, { forAgent: false })).forAgent).toBe(
        false
      );
      expect((await listed(made.doc.id)).forAgent).toBe(false);

      // Compared sorted: the three rows are written within one second, which
      // is as fine as MySQL's stored time reads, so their order can tie.
      const rows = await keyRows(made.doc.id, "api-key-updated");
      const sorted = (list: unknown[][]) =>
        [...list].sort((x, y) =>
          JSON.stringify(x).localeCompare(JSON.stringify(y))
        );
      expect(
        sorted(rows.map(row => [row.metadata?.changed, row.metadata?.forAgent]))
      ).toEqual(
        sorted([
          [["forAgent"], true],
          [["name"], true],
          [["forAgent"], false],
        ])
      );
    });

    it("records a marked key's REST write as an agent acting for the key, and an unmarked key's as the key's own", async () => {
      const marked = await makeKey("writing agent key", { forAgent: true });
      const plain = await makeKey("writing app key");

      const byAgent = await creationRowOf(await writeWith(marked.key));
      expect(byAgent).toMatchObject({
        actorType: "apiKey",
        userId: marked.doc.id,
        agentName: "an agent",
        door: "rest-key",
        credentialId: marked.doc.id,
      });

      const byKey = await creationRowOf(await writeWith(plain.key));
      expect(byKey).toMatchObject({
        actorType: "apiKey",
        userId: plain.doc.id,
        agentName: null,
        door: null,
        credentialId: null,
      });
    });

    it("holds a marked key at the command door to the AI access level, as an agent, where an unmarked key with the same grants runs", async () => {
      const marked = await makeKey("door agent key", { forAgent: true });
      const plain = await makeKey("door app key");
      const rename = { operation: renameNotes.id, input: {} };
      const read = { operation: readNotes.id, input: {} };

      await storeLevel("drafts");
      const refused = await serve(rename, marked.key);
      expect(refused.status).toBe(403);
      expect(codeOf(refused)).toBe("AI_ACCESS_LEVEL_EXCEEDED");
      expect(renameNotes.run).not.toHaveBeenCalled();
      // The control: the same key reads, which Drafts lets an agent do...
      expect((await serve(read, marked.key)).status).toBe(200);
      // ...and an unmarked key with the same grants is not capped.
      expect((await serve(rename, plain.key)).status).toBe(200);
      expect(renameNotes.run).toHaveBeenCalledTimes(1);

      // At Full the marked key runs it, recorded as an agent acting for the
      // key's maker, through the command door, with the key as credential.
      await storeLevel("full");
      expect((await serve(rename, marked.key)).status).toBe(200);
      const runs = (
        await t.adapter.select<{
          collection: string;
          entryId: string | null;
          action: string;
          agentName: string | null;
          door: string | null;
          credentialId: string | null;
          metadata: unknown;
        }>("activity_log")
      ).filter(
        row =>
          row.collection === OPERATION_RUN_ACTIVITY_COLLECTION &&
          row.entryId === renameNotes.id &&
          row.action === "run"
      );
      // Each row as its outcome, attribution and credential kind: the
      // refusal at Drafts and the run at Full carry the same attribution,
      // and only the outcome tells them apart.
      const factsOf = (row: { metadata: unknown }) =>
        (typeof row.metadata === "string"
          ? (JSON.parse(row.metadata) as {
              credential?: string;
              outcome?: string;
            })
          : (row.metadata as {
              credential?: string;
              outcome?: string;
            } | null)) ?? {};
      const described = (list: typeof runs) =>
        list
          .map(row => [
            factsOf(row).outcome,
            row.agentName,
            row.door,
            factsOf(row).credential,
          ])
          .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
      expect(
        described(runs.filter(row => row.credentialId === marked.doc.id))
      ).toEqual([
        ["done", "an agent", "command", "agent-key"],
        ["refused", "an agent", "command", "agent-key"],
      ]);
      expect(
        described(runs.filter(row => row.credentialId === plain.doc.id))
      ).toEqual([["done", null, "command", "api-key"]]);
    });

    it("refuses an act kept for a person to a marked key at the door, at Full, as to an unmarked key, and runs it for the person's own sign-in", async () => {
      const marked = await makeKey("person-act agent key", { forAgent: true });
      const plain = await makeKey("person-act app key");
      const approve = { operation: approveNote.id, input: {} };

      for (const key of [marked.key, plain.key]) {
        const refused = await serve(approve, key);
        expect(refused.status, JSON.stringify(refused.body)).toBe(403);
        expect(codeOf(refused)).toBe("OPERATION_KEPT_FOR_PERSON");
      }
      expect(approveNote.run).not.toHaveBeenCalled();

      // The control: Ada's own sign-in approves.
      const signIn = await credentials.signIn({
        userId: "ada",
        machine: "laptop",
      });
      if (!signIn.ok) throw new Error(`sign-in refused: ${signIn.reason}`);
      expect((await serve(approve, signIn.accessToken)).status).toBe(200);
      expect(approveNote.run).toHaveBeenCalledTimes(1);
    });

    it("names a marked key's caller as an agent in the door's caller answer, the name its runs are recorded under, and an unmarked key's as no agent", async () => {
      const marked = await makeKey("caller agent key", { forAgent: true });
      const plain = await makeKey("caller app key");
      /** The door's caller answer for `token`: the credential and agent it names. */
      const callerOf = async (token: string) => {
        const response = await door(
          new Request(`${SITE}/api/command/caller`, {
            method: "GET",
            headers: {
              authorization: `Bearer ${token}`,
              [PROTOCOL_VERSION_HEADER]: String(CURRENT_PROTOCOL_VERSION),
            },
          }),
          ["command", "caller"]
        );
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
          credential: string;
          agent: string | null;
        };
        return { credential: body.credential, agent: body.agent };
      };

      // The command line asks a person at their terminal before a write, and
      // never an agent: the answer must name the marked key's agent, by the
      // name its runs are recorded under ("an agent", above), or an
      // unattended agent would be held to a person's confirmation.
      expect(await callerOf(marked.key)).toEqual({
        credential: "agent-key",
        agent: "an agent",
      });
      // The controls: the same grants unmarked, and a person's own sign-in.
      expect(await callerOf(plain.key)).toEqual({
        credential: "api-key",
        agent: null,
      });
      const signIn = await credentials.signIn({
        userId: "ada",
        machine: "laptop",
      });
      if (!signIn.ok) throw new Error(`sign-in refused: ${signIn.reason}`);
      expect(await callerOf(signIn.accessToken)).toEqual({
        credential: "cli-sign-in",
        agent: null,
      });
    });

    it("refuses a marked key on REST while AI access is Off, naming the setting, and lets an unmarked key through", async () => {
      const marked = await makeKey("off agent key", { forAgent: true });
      const plain = await makeKey("off app key");
      // The control: at Full the marked key reads.
      expect((await restWith(marked.key, "GET")).status).toBe(200);

      await storeLevel("off");
      for (const method of ["GET", "POST"] as const) {
        const refused = await restWith(marked.key, method);
        expect(refused.status, method).toBe(403);
        expect(refused.code, method).toBe("AGENT_KEY_AI_ACCESS_OFF");
        expect(refused.message, method).toContain("Settings › AI › Access");
      }
      expect(await notesWrittenAtOff()).toBe(0);
      // An ordinary key is not an agent: Off does not touch it.
      expect((await restWith(plain.key, "GET")).status).toBe(200);
    });

    it.each([
      [
        "NEXTLY_AI=off",
        { environment: { NEXTLY_AI: "off" } },
        "`NEXTLY_AI=off`",
      ],
      [
        'the config\'s ai: "off"',
        { environment: {}, configuration: true },
        '`ai: "off"`',
      ],
    ] as const)(
      "refuses a marked key on REST while %s holds a stored Full at Off, naming the lock",
      async (_lock, lock, named) => {
        const marked = await makeKey(`locked agent key ${named}`, {
          forAgent: true,
        });
        const plain = await makeKey(`locked app key ${named}`);
        recordAILock(lock);

        const refused = await restWith(marked.key, "GET");
        expect(refused.status).toBe(403);
        expect(refused.code).toBe("AGENT_KEY_AI_ACCESS_OFF");
        expect(refused.message).toContain(named);
        expect((await restWith(plain.key, "GET")).status).toBe(200);

        // The control: without the lock the stored Full is in force again.
        recordAILock({ environment: {} });
        expect((await restWith(marked.key, "GET")).status).toBe(200);
      }
    );

    it("answers the Direct API's key check as REST does: a marked key is not valid at Off, an unmarked one is", async () => {
      const marked = await makeKey("checked agent key", { forAgent: true });
      const plain = await makeKey("checked app key");
      const check = (rawKey: string) =>
        t.nextly.access.checkApiKey({ rawKey }).then(answer => answer.valid);

      expect(await check(marked.key)).toBe(true);
      // A valid answer says whether the key is an agent's, so server code
      // that authenticates through it can tell.
      expect(
        await t.nextly.access.checkApiKey({ rawKey: marked.key })
      ).toMatchObject({ valid: true, forAgent: true });
      expect(
        await t.nextly.access.checkApiKey({ rawKey: plain.key })
      ).toMatchObject({ valid: true, forAgent: false });
      await storeLevel("off");
      expect(await check(marked.key)).toBe(false);
      expect(await check(plain.key)).toBe(true);
    });

    it("answers a marked key's standing, which a run re-checks before each step, as refused once AI access is Off, and an unmarked key's as active", async () => {
      const marked = await makeKey("run agent key", { forAgent: true });
      const plain = await makeKey("run app key");
      const standing = async (id: string) =>
        (await t.getService("apiKeyService").keyStandingById(id)).verdict;

      expect(await standing(marked.doc.id)).toBe("active");
      await storeLevel("off");
      expect(await standing(marked.doc.id)).toBe("ai-access-off");
      expect(await standing(plain.doc.id)).toBe("active");

      // Held at Off by the lock over a stored Full, the same; and active
      // again once the lock is gone.
      await storeLevel("full");
      recordAILock({ environment: { NEXTLY_AI: "off" } });
      expect(await standing(marked.doc.id)).toBe("ai-access-off");
      recordAILock({ environment: {} });
      expect(await standing(marked.doc.id)).toBe("active");
    });

    // Last: it takes the mark's column away, as a database `nextly migrate`
    // has not yet reached holds the table.
    it("keeps every key authenticating, checked, listed, renamed and revoked, as an ordinary key, on a database migrate has not given the mark", async () => {
      const marked = await makeKey("before-migrate agent key", {
        forAgent: true,
      });
      const plain = await makeKey("before-migrate app key");
      await t.adapter.executeQuery(
        dialect === "mysql"
          ? "ALTER TABLE api_keys DROP COLUMN for_agent"
          : 'ALTER TABLE "api_keys" DROP COLUMN "for_agent"'
      );

      const row = await creationRowOf(await writeWith(marked.key));
      expect(row).toMatchObject({
        actorType: "apiKey",
        userId: marked.doc.id,
        agentName: null,
        door: null,
      });
      // The Direct API's check reads the key's metadata too: an ordinary
      // key is still valid there.
      const checked = await t.nextly.access.checkApiKey({ rawKey: plain.key });
      expect(checked).toMatchObject({ valid: true, apiKeyId: plain.doc.id });
      // And the keys list still answers, each key unmarked.
      expect((await listed(plain.doc.id)).forAgent).toBe(false);
      expect((await listed(marked.doc.id)).forAgent).toBe(false);

      // Keys stay manageable: a revoke takes effect, and a rename is saved.
      // Both read the key back inside their transaction, which must not name
      // the missing column: on PostgreSQL that error aborts the transaction,
      // and the revoke would be rolled back, leaving the key working.
      const revoked = await rest({ session: "ada" }, "DELETE", [
        "api-keys",
        marked.doc.id,
      ]);
      expect(revoked.status, await revoked.clone().text()).toBe(200);
      expect((await restWith(marked.key, "GET")).status).toBe(401);
      expect(
        (await editKey(plain.doc.id, { name: "renamed before migrate" })).name
      ).toBe("renamed before migrate");
    });
  });
}
