/**
 * AI results kept for a person, on a started site: a suggestion task's run
 * keeps its answer as a suggestion beside the target's field, a draft task's
 * run saves it as a draft as the run's caller, and only a signed-in person
 * accepts a suggestion, through the ordinary save.
 *
 * Every run goes through core's `nextly.ai.run` to the package's pipeline and
 * a model server on this machine; every decision goes through the package's
 * routes, through core's handler, with a real session or a real API key. One
 * site per dialect, its entries made fresh by each case.
 */
// Set before the harness boots (env validation reads it once).
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createHash } from "node:crypto";

import { definePlugin, type AuthenticatedScope } from "@nextlyhq/plugin-sdk";
import { eq, isNotNull } from "@nextlyhq/plugin-sdk/db";
import {
  archiveTestKit,
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { ServiceContainer } from "nextly";
import { buildClaims, signAccessToken } from "nextly/auth";
import { createDynamicHandlers } from "nextly/runtime";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import * as ledgerRecord from "../ledger/record";
import { updateRunResult } from "../ledger/record";
import { newRunId } from "../ledger/run-id";
import { noteRunStart } from "../ledger/started-by";
import { usageTable } from "../ledger/tables";
import * as pipelineCall from "../pipeline/call";
import { pipelineSiteOf } from "../pipeline/register";
import { pipelineRunner } from "../pipeline/runner";
import { recordUsage } from "../pipeline/steps/usage";
import { aiPlugin } from "../plugin";
import type { AIRuntime } from "../runtime";
import { AI_PLUGIN_NAME } from "../name";
import {
  suggestions as suggestionsTable,
  versionOrigins,
} from "../schema/tables";
import {
  startStubModelServer,
  type StubModelServer,
} from "../test-support/stub-model-server";

import { activityWords } from "./activity";
import { cleanUpSuggestions } from "./cleanup";
import { aiOriginsOfEntry, recordVersionOrigin } from "./origins";
import { recoverLapsedClaims } from "./review";
import { suggestionsOf, type SuggestionSite } from "./started";
import * as suggestionStore from "./store";
import {
  ACCEPT_CLAIM_LEASE_MS,
  claimForAccept,
  completeClaim,
  keepSuggestion,
  moveSuggestion,
  openKeyOf,
} from "./store";

const ORIGIN = "http://localhost";
const PREFIX = ["plugins", "@nextlyhq", "plugin-ai"];
const OWNER = "@test/words";
/** What the model answers every run with: the value proposed for the field. */
const ANSWER = "A heron standing in reeds at dusk.";
const SLOW = 120_000;

/** One task on the fast role, its result going where `resultGoesTo` says. */
function task(
  name: string,
  resultGoesTo: "suggestion" | "draft",
  reads: readonly string[] = ["title"]
) {
  return {
    name,
    version: 2,
    title: name,
    description: `The ${name} task.`,
    input: z.object({}),
    output: z.string(),
    role: "fast" as const,
    instructions: "Write alt text for the entry's image.",
    reads,
    resultGoesTo,
  };
}

/** The people the notes' `alt` field is hidden from, by its read rule. */
const altHiddenFrom = new Set<string>();
/** The people the notes' `alt` field is closed to, by its update rule. */
const altLockedFor = new Set<string>();
/**
 * While armed, the next note update has a `beforeUpdate` hook write its
 * `screened` field as "blocked", a value that field's rule refuses.
 */
const screenRewrite = { armed: false };
/**
 * While armed, the next note update has a `beforeUpdate` hook add
 * `blocked: true` to its `settings`, a value that field's rule refuses.
 */
const settingsRewrite = { armed: false };
/** The people the notes' list rows' `secret` child is closed to, by its update rule. */
const rowSecretLockedFor = new Set<string>();
/** The people the notes' `meta.secret` child is hidden from, by its read rule. */
const secretHiddenFrom = new Set<string>();
/** How many updates of a note its `beforeChange` hook was run for. */
const noteUpdates = { count: 0 };
/** Work the next note update's `beforeChange` hook does mid-save, once. */
const noteSaving: { during?: () => Promise<void> } = {};

/** The id a field rule is told its caller is, as text. */
function callerIdOf(args: { user?: unknown }): string {
  const id = (args.user as { id?: unknown } | undefined)?.id;
  return typeof id === "string" || typeof id === "number" ? String(id) : "";
}

/** A hex SHA-256 of a field value, as a suggestion's content hash is made. */
function hashOf(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify({ value: value ?? null }))
    .digest("hex");
}

interface Answer {
  status: number;
  json: Record<string, unknown>;
}

interface Site {
  t: TestNextly;
  models: StubModelServer;
  runtime: () => AIRuntime;
  suggestions: () => SuggestionSite;
  ids: Record<string, string>;
  cookies: Record<string, string>;
  keys: Record<string, string>;
  scopes: Record<string, { actor: AuthenticatedScope; apiKeyId: string }>;
}

function describeSuggestions(dialect: TestDialect): void {
  const configured = getConfiguredTestDialects().includes(dialect);
  (configured ? describe : describe.skip)(
    `AI results kept for a person (${dialect})`,
    () => {
      let site: Site;

      beforeAll(async () => {
        site = await startSite(dialect);
      }, 180_000);

      afterAll(async () => {
        vi.unstubAllEnvs();
        await site?.t.destroy();
        await site?.models.close();
      });

      /** A package route through core's handler, with a session or a key. */
      async function route(
        method: "GET" | "POST" | "DELETE",
        path: string,
        who: { cookie?: string; bearer?: string },
        body?: unknown
      ): Promise<Answer> {
        const [pathname, query] = path.split("?");
        const params = [
          ...PREFIX,
          ...(pathname ?? "").split("/").filter(Boolean),
        ];
        const response = await createDynamicHandlers()[method](
          new Request(
            `${ORIGIN}/api/${params.join("/")}${query === undefined ? "" : `?${query}`}`,
            {
              method,
              headers: {
                origin: ORIGIN,
                ...(who.cookie === undefined ? {} : { cookie: who.cookie }),
                ...(who.bearer === undefined
                  ? {}
                  : { authorization: `Bearer ${who.bearer}` }),
                ...(body === undefined
                  ? {}
                  : { "content-type": "application/json" }),
              },
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            }
          ),
          { params: Promise.resolve({ params }) }
        );
        const text = await response.text();
        let json: Record<string, unknown> = {};
        try {
          json = JSON.parse(text) as Record<string, unknown>;
        } catch {
          json = { text };
        }
        return { status: response.status, json };
      }

      /** A published entry of `collection`, its alt text `alt`. */
      async function entry(
        collection: string,
        alt: string,
        status: "published" | "draft" = "published"
      ): Promise<string> {
        const made = await site.t.nextly.create({
          collection,
          overrideAccess: true,
          data: {
            title: "A heron",
            alt,
            ...(collection === "articles" ? { status } : {}),
          },
        } as never);
        return String(
          (made as unknown as { item: { id: string | number } }).item.id
        );
      }

      /** A run of `name` on `collection`'s entry `id`, as `who`, for `field` (`alt`). */
      async function run(
        name: string,
        collection: string,
        id: string,
        who: {
          user: string;
          key?: string;
          agent?: { id: string; name: string };
        },
        field = "alt",
        locale?: string
      ): Promise<{ code: string | null; status: number | null }> {
        try {
          await site.t.nextly.ai.run({
            user: { id: who.user },
            ...(who.key === undefined ? {} : site.scopes[who.key]),
            ...(who.agent === undefined ? {} : { agent: who.agent }),
            task: { owner: OWNER, name },
            input: {},
            target: {
              collection,
              id,
              field,
              ...(locale === undefined ? {} : { locale }),
            },
          } as never);
          return { code: null, status: null };
        } catch (error) {
          const failed = error as { code?: unknown; statusCode?: unknown };
          return {
            code: String(failed.code),
            status:
              typeof failed.statusCode === "number" ? failed.statusCode : null,
          };
        }
      }

      /** Every suggestion row for one entry, read straight from the table. */
      async function rowsOf(entryId: string) {
        const db = site.suggestions().db;
        return db
          .select(suggestionsTable)
          .where(eq(db.table(suggestionsTable).entryId, entryId))
          .all();
      }

      /** The one open suggestion of an entry, by the list route, as `cookie`. */
      async function openOne(
        collection: string,
        entryId: string,
        cookie = site.cookies.editor
      ) {
        const listed = await route(
          "GET",
          `suggestions?collection=${collection}&entry=${entryId}`,
          { cookie }
        );
        expect(listed.status, JSON.stringify(listed.json)).toBe(200);
        const items = listed.json["items"] as Record<string, unknown>[];
        expect(items).toHaveLength(1);
        return items[0] ?? {};
      }

      /** The ledger row of a run, by its id. */
      async function ledgerRow(runId: string) {
        const db = site.suggestions().db;
        return db
          .select(usageTable)
          .where(eq(db.table(usageTable).id, runId))
          .first();
      }

      /** What a draft run made `entryId`'s `versions` with, recorded as a run records it. */
      async function recordDraftOrigin(
        entryId: string,
        versions: { versionNo: number; locale: string | null }[]
      ) {
        await recordVersionOrigin(site.suggestions(), {
          collection: "notes",
          entryId,
          language: null,
          via: "draft",
          attribution: {
            taskOwner: OWNER,
            taskName: "alt-draft",
            taskVersion: 2,
            provider: "stub",
            model: "small",
            personId: site.ids.editor ?? null,
            agentId: null,
            agentName: null,
            startedBy: "api",
            madeByKeyId: null,
            runId: null,
          },
          versions,
        });
      }

      /**
       * The site's suggestions, its package started first by a run of its
       * own, as every site's first run starts it: a test that keeps a
       * suggestion by hand stands alone, whatever ran before it.
       */
      async function startedSuggestions(): Promise<SuggestionSite> {
        await run(
          "alt-suggestion",
          "notes",
          await entry("notes", "first run"),
          {
            user: site.ids.editor ?? "",
          }
        );
        return site.suggestions();
      }

      /** An entry's versions, newest first, as the system reads them. */
      async function versionsOf(collection: string, id: string) {
        const listed = await site.t.nextly.versions.list({
          collection,
          id,
          overrideAccess: true,
        } as never);
        return (
          listed as unknown as {
            items: { versionNo: number | null; createdBy: string | null }[];
          }
        ).items;
      }

      /** An entry as the system reads it: the live copy, or its working draft. */
      async function read(collection: string, id: string, draft = false) {
        return (await site.t.nextly.findByID({
          collection,
          id,
          overrideAccess: true,
          status: "all",
          ...(draft ? { draft: true } : {}),
        } as never)) as Record<string, unknown>;
      }

      it(
        "keeps a suggestion with its target, proposed value, content hash, run and what made it, and writes nothing to the entry",
        async () => {
          const id = await entry("articles", "old alt");
          const before = (await versionsOf("articles", id)).length;
          expect(
            await run("alt-suggestion", "articles", id, {
              user: site.ids.editor ?? "",
            })
          ).toEqual({ code: null, status: null });

          const listed = await openOne("articles", id);
          expect(listed).toMatchObject({
            collection: "articles",
            entryId: id,
            field: "alt",
            // The site's default language, named on the run's target.
            language: "en",
            proposedValue: ANSWER,
            contentHash: hashOf("old alt"),
            state: "waiting",
            reviewerId: null,
            attribution: {
              origin: "ai",
              task: { owner: OWNER, name: "alt-suggestion", version: 2 },
              provider: "stub",
              model: "small",
              personId: site.ids.editor,
              agent: null,
              apiKeyId: null,
            },
          });
          // The run's ledger row waits for the person, under the run's id.
          const runId = (listed["attribution"] as { runId: string }).runId;
          expect((await ledgerRow(runId))?.result).toBe("waiting");
          // Nothing was written to the entry: its live copy and its history
          // are as they were.
          expect((await read("articles", id))["alt"]).toBe("old alt");
          expect(await versionsOf("articles", id)).toHaveLength(before);
        },
        SLOW
      );

      it(
        "keeps any JSON value and a newer suggestion for the same field replaces the waiting one, its run discarded",
        async () => {
          const id = await entry("notes", "n");
          // Stored values on an entry of their own, so this one's list holds
          // only its runs' suggestions.
          const stored = await entry("notes", "stored");
          const db = site.suggestions().db;
          const base = {
            collection: "notes",
            entryId: stored,
            field: "alt",
            language: null,
            contentHash: hashOf("n"),
            taskOwner: OWNER,
            taskName: "alt-suggestion",
            taskVersion: 2,
            provider: "stub",
            model: "small",
            personId: site.ids.editor ?? null,
            agentId: null,
            agentName: null,
            startedBy: "api",
            madeByKeyId: null,
            runId: null,
          };
          for (const value of [null, "text", { a: [1, { b: true }] }, [1, 2]]) {
            const { kept } = await keepSuggestion(
              db,
              site.suggestions().dialect,
              {
                ...base,
                field: `f${String(Math.random()).slice(2, 8)}`,
                proposedValue: { value },
              }
            );
            expect(
              (kept.proposedValue as { value: unknown }).value
            ).toStrictEqual(value);
          }
          expect(
            await run("alt-suggestion", "notes", id, {
              user: site.ids.editor ?? "",
            })
          ).toEqual({ code: null, status: null });
          const first = await openOne("notes", id);
          const firstRun = (first["attribution"] as { runId: string }).runId;
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const second = await openOne("notes", id);
          expect(second["id"]).not.toBe(first["id"]);
          expect((await ledgerRow(firstRun))?.result).toBe("discarded");
        },
        SLOW
      );

      it(
        "refuses a draft run's save where the entry was edited while the model answered, and keeps that edit",
        async () => {
          // A draft is saved against the version its run checked before the
          // model was asked: an edit made in between is not written over.
          const id = await entry("articles", "published alt");
          const callThrough = pipelineCall.callModel;
          const call = vi
            .spyOn(pipelineCall, "callModel")
            .mockImplementationOnce(async (...args) => {
              await site.t.nextly.update({
                collection: "articles",
                id,
                overrideAccess: true,
                data: { alt: "edited meanwhile", _overwrite: true },
              } as never);
              return callThrough(...args);
            });
          let ran: Awaited<ReturnType<typeof run>>;
          let calls: number;
          try {
            ran = await run("alt-draft", "articles", id, {
              user: site.ids.editor ?? "",
            });
            calls = call.mock.calls.length;
          } finally {
            call.mockRestore();
          }
          expect(calls).toBe(1);
          expect(ran.code).toBe("STALE_VERSION");
          expect((await read("articles", id, true))["alt"]).toBe(
            "edited meanwhile"
          );
        },
        SLOW
      );

      it(
        "leaves a published entry's published version unchanged, and records what AI made the draft version with",
        async () => {
          const id = await entry("articles", "published alt");
          expect(
            await run("alt-draft", "articles", id, {
              user: site.ids.editor ?? "",
            })
          ).toEqual({ code: null, status: null });

          // The live copy is the published one, as it was; the draft holds
          // the AI's value, for a person to publish or not.
          const live = await read("articles", id);
          expect(live["alt"]).toBe("published alt");
          expect(live["status"]).toBe("published");
          expect((await read("articles", id, true))["alt"]).toBe(ANSWER);

          const versions = await versionsOf("articles", id);
          const origins = await route(
            "GET",
            `suggestions/origins?collection=articles&entry=${id}`,
            { cookie: site.cookies.editor }
          );
          expect(origins.status, JSON.stringify(origins.json)).toBe(200);
          const items = origins.json["items"] as Record<string, unknown>[];
          expect(items).toHaveLength(1);
          expect(items[0]).toMatchObject({
            origin: "ai",
            via: "draft",
            versionNo: versions[0]?.versionNo,
            task: { owner: OWNER, name: "alt-draft", version: 2 },
            provider: "stub",
            model: "small",
            personId: site.ids.editor,
            agent: null,
            reviewerId: null,
          });
          expect(versions[0]?.versionNo).not.toBeNull();
          expect(versions[0]?.createdBy).toBe(site.ids.editor);
        },
        SLOW
      );

      it(
        "refuses a draft run on a collection whose saves go live, before anything is sent",
        async () => {
          const id = await entry("notes", "live alt");
          const sent = site.models.requests.length;
          const refused = await run("alt-draft", "notes", id, {
            user: site.ids.editor ?? "",
          });
          expect(refused).toEqual({ code: "CONFLICT", status: 409 });
          expect(site.models.requests.length).toBe(sent);
          expect((await read("notes", id))["alt"]).toBe("live alt");
        },
        SLOW
      );

      it(
        "accepts as the signed-in person: one save in the history, by them, the reviewer and time recorded, the run kept",
        async () => {
          const id = await entry("articles", "old alt");
          await run("alt-suggestion", "articles", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("articles", id);
          const before = await versionsOf("articles", id);

          const accepted = await route(
            "POST",
            `suggestions/${String(suggestion["id"])}/accept`,
            { cookie: site.cookies.editor }
          );
          expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
          const item = accepted.json["item"] as {
            suggestion: Record<string, unknown>;
          };
          expect(item.suggestion).toMatchObject({
            state: "accepted",
            reviewerId: site.ids.editor,
          });
          expect(typeof item.suggestion["reviewedAt"]).toBe("string");

          // Held as the draft of the published entry, as the person's own
          // save of a published article is; the live copy is unchanged.
          expect((await read("articles", id, true))["alt"]).toBe(ANSWER);
          expect((await read("articles", id))["alt"]).toBe("old alt");
          // One save, so one new version, by the person: one step to undo.
          const after = await versionsOf("articles", id);
          expect(after).toHaveLength(before.length + 1);
          expect(after[0]?.createdBy).toBe(site.ids.editor);
          const runId = (suggestion["attribution"] as { runId: string }).runId;
          expect((await ledgerRow(runId))?.result).toBe("kept");

          // The version it wrote records the AI origin and its reviewer.
          const origins = await route(
            "GET",
            `suggestions/origins?collection=articles&entry=${id}`,
            { cookie: site.cookies.editor }
          );
          expect(
            (origins.json["items"] as Record<string, unknown>[])[0]
          ).toMatchObject({
            via: "accepted",
            versionNo: after[0]?.versionNo,
            suggestionId: suggestion["id"],
            reviewerId: site.ids.editor,
            personId: site.ids.editor,
            model: "small",
          });

          // Accepting it again is refused: it was decided.
          expect(
            (
              await route(
                "POST",
                `suggestions/${String(suggestion["id"])}/accept`,
                { cookie: site.cookies.editor }
              )
            ).status
          ).toBe(409);
        },
        SLOW
      );

      it(
        "accepts in a collection with no drafts as the person's ordinary save",
        async () => {
          const id = await entry("notes", "old note alt");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("notes", id);
          const accepted = await route(
            "POST",
            `suggestions/${String(suggestion["id"])}/accept`,
            { cookie: site.cookies.editor }
          );
          expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
          expect((await read("notes", id))["alt"]).toBe(ANSWER);
        },
        SLOW
      );

      it(
        "refuses the accept of a person who lost the right to edit since the run, and the suggestion still waits",
        async () => {
          const id = await entry("notes", "kept alt");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.fickle ?? "",
          });
          const suggestion = await openOne("notes", id, site.cookies.fickle);
          // The person's role keeps reading notes, and no longer edits them.
          await site.t.nextly.roles.setPermissions({
            roleId: site.ids.fickleRole,
            permissionIds: await permissionIds(site.t, [
              "use-ai",
              "read-notes",
            ]),
          });
          const refused = await route(
            "POST",
            `suggestions/${String(suggestion["id"])}/accept`,
            { cookie: site.cookies.fickle }
          );
          expect(refused.status, JSON.stringify(refused.json)).toBe(403);
          expect((await read("notes", id))["alt"]).toBe("kept alt");
          const [row] = await rowsOf(id);
          expect(row).toMatchObject({
            state: "waiting",
            reviewerId: null,
            reviewedAt: null,
          });
        },
        SLOW
      );

      it(
        "marks a suggestion outdated once its field changed, and accepts it only with the current value's hash the person was shown",
        async () => {
          const id = await entry("notes", "first alt");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("notes", id);
          const path = `suggestions/${String(suggestion["id"])}`;
          await site.t.nextly.update({
            collection: "notes",
            id,
            overrideAccess: true,
            data: { alt: "edited by hand", _overwrite: true },
          } as never);

          const reviewed = await route("GET", path, {
            cookie: site.cookies.editor,
          });
          expect(reviewed.status).toBe(200);
          expect(reviewed.json).toMatchObject({
            state: "outdated",
            currentValue: "edited by hand",
            currentHash: hashOf("edited by hand"),
            proposedValue: ANSWER,
          });

          const missing = await route("POST", `${path}/accept`, {
            cookie: site.cookies.editor,
          });
          expect(missing.status).toBe(409);
          expect(JSON.stringify(missing.json)).not.toContain(
            hashOf("edited by hand")
          );
          const stale = await route(
            "POST",
            `${path}/accept`,
            { cookie: site.cookies.editor },
            { seenHash: hashOf("first alt") }
          );
          expect(stale.status).toBe(409);
          expect((await read("notes", id))["alt"]).toBe("edited by hand");

          const seen = await route(
            "POST",
            `${path}/accept`,
            { cookie: site.cookies.editor },
            { seenHash: reviewed.json["currentHash"] }
          );
          expect(seen.status, JSON.stringify(seen.json)).toBe(200);
          expect((await read("notes", id))["alt"]).toBe(ANSWER);
        },
        SLOW
      );

      it(
        "keeps a suggestion outdated when its field was edited while the model answered, so accepting it asks for the value the person was shown",
        async () => {
          // A suggestion's baseline is the field as it stood before the model
          // was asked. An edit made while the model answers is one the
          // suggestion never saw: accepting it without the value the person
          // was shown would overwrite that edit.
          const editedMidRun = "edited while the model answered";
          const id = await entry("notes", "before the run");
          const callThrough = pipelineCall.callModel;
          const call = vi
            .spyOn(pipelineCall, "callModel")
            .mockImplementationOnce(async (...args) => {
              await site.t.nextly.update({
                collection: "notes",
                id,
                overrideAccess: true,
                data: { alt: editedMidRun, _overwrite: true },
              } as never);
              return callThrough(...args);
            });
          let ran: Awaited<ReturnType<typeof run>>;
          let calls: number;
          try {
            ran = await run("alt-suggestion", "notes", id, {
              user: site.ids.editor ?? "",
            });
            calls = call.mock.calls.length;
          } finally {
            call.mockRestore();
          }
          // The edit happened inside the model's call, after the run was admitted.
          expect(calls).toBe(1);
          expect(ran).toEqual({ code: null, status: null });
          const suggestion = await openOne("notes", id);
          const path = `suggestions/${String(suggestion["id"])}`;

          const reviewed = await route("GET", path, {
            cookie: site.cookies.editor,
          });
          expect(reviewed.status).toBe(200);
          expect(reviewed.json).toMatchObject({
            state: "outdated",
            currentValue: editedMidRun,
            currentHash: hashOf(editedMidRun),
            proposedValue: ANSWER,
          });

          const missing = await route("POST", `${path}/accept`, {
            cookie: site.cookies.editor,
          });
          expect(missing.status).toBe(409);
          expect((await read("notes", id))["alt"]).toBe(editedMidRun);

          // Shown the edit, the person may still take the suggestion.
          const seen = await route(
            "POST",
            `${path}/accept`,
            { cookie: site.cookies.editor },
            { seenHash: reviewed.json["currentHash"] }
          );
          expect(seen.status, JSON.stringify(seen.json)).toBe(200);
          expect((await read("notes", id))["alt"]).toBe(ANSWER);

          // The control: with no edit while the model answers, the suggestion
          // is current and is accepted as it is.
          const quiet = await entry("notes", "nobody edits this one");
          await run("alt-suggestion", "notes", quiet, {
            user: site.ids.editor ?? "",
          });
          const current = await openOne("notes", quiet);
          const currentPath = `suggestions/${String(current["id"])}`;
          const shown = await route("GET", currentPath, {
            cookie: site.cookies.editor,
          });
          expect(shown.json).toMatchObject({ state: "waiting" });
          const taken = await route("POST", `${currentPath}/accept`, {
            cookie: site.cookies.editor,
          });
          expect(taken.status, JSON.stringify(taken.json)).toBe(200);
          expect((await read("notes", quiet))["alt"]).toBe(ANSWER);
        },
        SLOW
      );

      it(
        "lets an API key produce a suggestion and dismiss its owner's, never accept one, and decides nothing on which key made it",
        async () => {
          const id = await entry("notes", "key alt");
          expect(
            await run("alt-suggestion", "notes", id, {
              user: site.ids.editor ?? "",
              key: "editor",
            })
          ).toEqual({ code: null, status: null });
          const suggestion = await openOne("notes", id);
          const path = `suggestions/${String(suggestion["id"])}`;
          // The key that made it is recorded, for attribution.
          expect(suggestion["attribution"]).toMatchObject({
            apiKeyId: site.scopes.editor?.apiKeyId,
            personId: site.ids.editor,
          });

          const accept = await route("POST", `${path}/accept`, {
            bearer: site.keys.editor,
          });
          expect(accept.status).toBe(403);
          expect(JSON.stringify(accept.json)).toContain(
            "Only a signed-in person can accept an AI suggestion."
          );
          expect((await read("notes", id))["alt"]).toBe("key alt");

          // Another person's key may not dismiss it, a super admin's included.
          expect(
            (await route("DELETE", path, { bearer: site.keys.owner })).status
          ).toBe(403);
          expect(await rowsOf(id)).toHaveLength(1);

          // A second key of the same person dismisses it: which key made a
          // suggestion is attribution, and decides nothing.
          const dismissed = await route("DELETE", path, {
            bearer: site.keys.editorSecond,
          });
          expect(dismissed.status, JSON.stringify(dismissed.json)).toBe(200);
          expect(await rowsOf(id)).toHaveLength(0);
          const runId = (suggestion["attribution"] as { runId: string }).runId;
          expect((await ledgerRow(runId))?.result).toBe("discarded");
        },
        SLOW
      );

      it(
        "takes one accept of two sent at once",
        async () => {
          const id = await entry("notes", "race alt");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("notes", id);
          const path = `suggestions/${String(suggestion["id"])}/accept`;
          const answers = await Promise.all([
            route("POST", path, { cookie: site.cookies.editor }),
            route("POST", path, { cookie: site.cookies.editor }),
          ]);
          expect(answers.map(answer => answer.status).sort()).toEqual([
            200, 409,
          ]);
          // The claim itself is guarded: a suggestion already accepted is
          // claimed by no second accept, however the two interleave.
          const db = site.suggestions().db;
          expect(
            await moveSuggestion(
              db,
              String(suggestion["id"]),
              ["waiting", "outdated"],
              "accepted",
              { reviewerId: site.ids.fickle ?? null, reviewedAt: new Date() }
            )
          ).toBe(false);
          expect((await rowsOf(id))[0]?.reviewerId).toBe(site.ids.editor);
        },
        SLOW
      );

      it(
        "records each run in the activity log, worded for the person, and for an agent acting for them",
        async () => {
          const id = await entry("notes", "words alt");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const agentEntry = await entry("notes", "agent alt");
          await run("alt-suggestion", "notes", agentEntry, {
            user: site.ids.editor ?? "",
            agent: { id: "docs-agent", name: "Docs Agent" },
          });
          const rows = await site.t.adapter.executeQuery<{
            kind: string;
            actor_user_id?: string | null;
            actorUserId?: string | null;
            metadata: unknown;
          }>("SELECT * FROM audit_log");
          const made = rows
            .filter(row => row.kind === "nextlyhq-plugin-ai.suggestion-made")
            .map(row => ({
              actor: row.actor_user_id ?? row.actorUserId,
              facts: (typeof row.metadata === "string"
                ? JSON.parse(row.metadata)
                : row.metadata) as Record<string, unknown>,
            }));
          const forEntry = (entryId: string) =>
            made.find(row => row.facts["entryId"] === entryId);
          expect(forEntry(id)?.actor).toBe(site.ids.editor);
          expect(activityWords(forEntry(id)?.facts ?? {}, "Edith Editor")).toBe(
            "AI (alt-suggestion, small) for Edith Editor"
          );
          expect(
            activityWords(forEntry(agentEntry)?.facts ?? {}, "Edith Editor")
          ).toBe("Docs Agent for Edith Editor, using the site's AI");
          // Never the proposed value or the field's content.
          expect(JSON.stringify(made)).not.toContain(ANSWER);
          expect(JSON.stringify(made)).not.toContain("words alt");
        },
        SLOW
      );

      it(
        "shows a suggestion only to a caller who may read its field, in the list and alone",
        async () => {
          const id = await entry("notes", "hidden alt");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("notes", id);
          const list = `suggestions?collection=notes&entry=${id}`;
          const detail = `suggestions/${String(suggestion["id"])}`;
          // The control: a reader who may read the field sees it.
          const shown = await route("GET", list, {
            cookie: site.cookies.reader,
          });
          expect(shown.json["items"]).toHaveLength(1);
          altHiddenFrom.add(site.ids.reader ?? "");
          try {
            const listed = await route("GET", list, {
              cookie: site.cookies.reader,
            });
            expect(listed.status).toBe(200);
            expect(listed.json["items"]).toEqual([]);
            const alone = await route("GET", detail, {
              cookie: site.cookies.reader,
            });
            expect(alone.status).toBe(404);
            expect(JSON.stringify([listed.json, alone.json])).not.toContain(
              ANSWER
            );
          } finally {
            altHiddenFrom.delete(site.ids.reader ?? "");
          }
        },
        SLOW
      );

      it(
        "shows a proposal adding properties to a JSON field to whoever may read the field, and hides it from whoever may not",
        async () => {
          const made = await site.t.nextly.create({
            collection: "notes",
            overrideAccess: true,
            data: { title: "A heron", alt: "json", data: {} },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          const { kept } = await keepSuggestion(
            site.suggestions().db,
            site.suggestions().dialect,
            {
              ...seedOf(id, "data"),
              proposedValue: { value: { summary: "New content" } },
              contentHash: hashOf({}),
            }
          );
          const list = `suggestions?collection=notes&entry=${id}`;
          const detail = `suggestions/${kept.id}`;
          // The property is new to the value, not a child field the read
          // left out: one who may read the field sees the proposal.
          const listed = await route("GET", list, {
            cookie: site.cookies.reader,
          });
          expect(
            (listed.json["items"] as Record<string, unknown>[]).map(
              item => item["id"]
            )
          ).toEqual([kept.id]);
          expect(
            (await route("GET", detail, { cookie: site.cookies.reader })).status
          ).toBe(200);
          altHiddenFrom.add(site.ids.reader ?? "");
          try {
            const hidden = await route("GET", list, {
              cookie: site.cookies.reader,
            });
            expect(hidden.json["items"]).toEqual([]);
            expect(
              (await route("GET", detail, { cookie: site.cookies.reader }))
                .status
            ).toBe(404);
          } finally {
            altHiddenFrom.delete(site.ids.reader ?? "");
          }
        },
        SLOW
      );

      it(
        "reads a suggestion's field with the caller's verified claims, as their own read does",
        async () => {
          const made = await site.t.nextly.create({
            collection: "notes",
            overrideAccess: true,
            data: {
              title: "A heron",
              alt: "claims",
              memo: "kept for the plan",
            },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          const suggestions = await startedSuggestions();
          const { kept } = await keepSuggestion(
            suggestions.db,
            suggestions.dialect,
            {
              ...seedOf(id, "memo"),
              proposedValue: { value: "a proposed memo" },
              contentHash: hashOf("kept for the plan"),
            }
          );
          const list = `suggestions?collection=notes&entry=${id}`;
          const detail = `suggestions/${kept.id}`;
          const listedAs = async (cookie: string | undefined) =>
            (
              (await route("GET", list, { cookie })).json["items"] as Record<
                string,
                unknown
              >[]
            ).map(item => item["id"]);
          // The control: the claim reaches the field's rule on the caller's
          // own read, which leaves the field out.
          const segments = ["collections", "notes", "entries", id];
          const own = await createDynamicHandlers().GET(
            new Request(`${ORIGIN}/api/${segments.join("/")}`, {
              headers: {
                origin: ORIGIN,
                cookie: site.cookies.readerSuspended ?? "",
              },
            }),
            { params: Promise.resolve({ params: segments }) }
          );
          expect(own.status).toBe(200);
          expect(Object.hasOwn(await own.json(), "memo")).toBe(false);
          // So the suggestion's list and detail leave it out too.
          expect(await listedAs(site.cookies.readerSuspended)).not.toContain(
            kept.id
          );
          expect(
            (
              await route("GET", detail, {
                cookie: site.cookies.readerSuspended,
              })
            ).status
          ).toBe(404);
          // The same person with no such claim reads the field, and sees it.
          expect(await listedAs(site.cookies.reader)).toContain(kept.id);
        },
        SLOW
      );

      it(
        "judges a field inside a presentational group by its own shape, as the entry stores it",
        async () => {
          const made = await site.t.nextly.create({
            collection: "notes",
            overrideAccess: true,
            data: { title: "A heron", alt: "extras", payload: {} },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          // A property new to a JSON value, whose field sits in a group with
          // no name: one value, readable whole by whoever reads the field.
          const suggestions = await startedSuggestions();
          const { kept } = await keepSuggestion(
            suggestions.db,
            suggestions.dialect,
            {
              ...seedOf(id, "payload"),
              proposedValue: { value: { summary: "New content" } },
              contentHash: hashOf({}),
            }
          );
          const listed = await route(
            "GET",
            `suggestions?collection=notes&entry=${id}`,
            { cookie: site.cookies.reader }
          );
          expect(
            (listed.json["items"] as Record<string, unknown>[]).map(
              item => item["id"]
            )
          ).toEqual([kept.id]);
          expect(
            (
              await route("GET", `suggestions/${kept.id}`, {
                cookie: site.cookies.reader,
              })
            ).status
          ).toBe(200);
        },
        SLOW
      );

      it(
        "judges each proposed list row by the caller's read of that row, so a secret one row hides isn't shown through another",
        async () => {
          const made = await site.t.nextly.create({
            collection: "notes",
            overrideAccess: true,
            data: {
              title: "A heron",
              alt: "rows",
              rows: [
                { visibility: "public", secret: "open" },
                { visibility: "private", secret: "closed" },
              ],
            },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          const stored = (await site.t.nextly.findByID({
            collection: "notes",
            id,
            overrideAccess: true,
          } as never)) as unknown as { rows: { id: string }[] };
          const [open, closed] = stored.rows;
          const db = site.suggestions().db;
          const dialect = site.suggestions().dialect;
          const list = `suggestions?collection=notes&entry=${id}`;
          const listedFor = async () =>
            (
              (await route("GET", list, { cookie: site.cookies.reader })).json[
                "items"
              ] as Record<string, unknown>[]
            ).map(item => item["id"]);
          // A secret for the private row, which the reader's read of that
          // row leaves out: held back, though the public row shows the key.
          const leak = await keepSuggestion(db, dialect, {
            ...seedOf(id, "rows"),
            proposedValue: {
              value: [
                { id: open?.id, visibility: "public", secret: "new" },
                { id: closed?.id, visibility: "private", secret: "leak" },
              ],
            },
          });
          expect(await listedFor()).not.toContain(leak.kept.id);
          // The same rows with the private row's secret left out: shown.
          const fine = await keepSuggestion(db, dialect, {
            ...seedOf(id, "rows"),
            proposedValue: {
              value: [
                { id: open?.id, visibility: "public", secret: "new" },
                { id: closed?.id, visibility: "private" },
              ],
            },
          });
          expect(await listedFor()).toEqual([fine.kept.id]);
        },
        SLOW
      );

      it(
        "judges a new list row by what every row's read shows at every depth, so a nested secret one row hides isn't shown",
        async () => {
          const made = await site.t.nextly.create({
            collection: "notes",
            overrideAccess: true,
            data: {
              title: "A heron",
              alt: "cards",
              cards: [
                { meta: { visibility: "public", secret: "open" } },
                { meta: { visibility: "private", secret: "closed" } },
              ],
            },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          const db = site.suggestions().db;
          const dialect = site.suggestions().dialect;
          const list = `suggestions?collection=notes&entry=${id}`;
          const listedFor = async () =>
            (
              (await route("GET", list, { cookie: site.cookies.reader })).json[
                "items"
              ] as Record<string, unknown>[]
            ).map(item => item["id"]);
          // A new row carrying a secret: the second row's read leaves its
          // group's secret out, so the key isn't one every row shows.
          const leak = await keepSuggestion(db, dialect, {
            ...seedOf(id, "cards"),
            proposedValue: {
              value: [{ meta: { visibility: "private", secret: "leak" } }],
            },
          });
          expect(await listedFor()).not.toContain(leak.kept.id);
          // A new row without it: shown.
          const fine = await keepSuggestion(db, dialect, {
            ...seedOf(id, "cards"),
            proposedValue: { value: [{ meta: { visibility: "private" } }] },
          });
          expect(await listedFor()).toEqual([fine.kept.id]);
        },
        SLOW
      );

      it(
        "judges a new row's nested list against each row of the read alone, so a book one shelf shows lends nothing to another",
        async () => {
          const made = await site.t.nextly.create({
            collection: "notes",
            overrideAccess: true,
            data: {
              title: "A heron",
              alt: "shelves",
              shelves: [
                { books: [{ visibility: "public", secret: "open" }] },
                { books: [{ visibility: "private", secret: "closed" }] },
              ],
            },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          const stored = (await read("notes", id))["shelves"] as {
            books: { id?: unknown }[];
          }[];
          const shownBook = stored[0]?.books[0]?.id;
          const { db, dialect } = await startedSuggestions();
          const list = `suggestions?collection=notes&entry=${id}`;
          const listedFor = async () =>
            (
              (await route("GET", list, { cookie: site.cookies.reader })).json[
                "items"
              ] as Record<string, unknown>[]
            ).map(item => item["id"]);
          // A new shelf holding the first shelf's book with a secret: the
          // second shelf's book leaves its secret out, so it isn't shown.
          const leak = await keepSuggestion(db, dialect, {
            ...seedOf(id, "shelves"),
            proposedValue: {
              value: [
                {
                  books: [
                    {
                      id: shownBook,
                      visibility: "public",
                      secret: "restricted",
                    },
                  ],
                },
              ],
            },
          });
          expect(await listedFor()).not.toContain(leak.kept.id);
          const detail = await route("GET", `suggestions/${leak.kept.id}`, {
            cookie: site.cookies.reader,
          });
          expect(detail.status).toBe(404);
          // The control: the same book without its secret is shown.
          const fine = await keepSuggestion(db, dialect, {
            ...seedOf(id, "shelves"),
            proposedValue: {
              value: [{ books: [{ id: shownBook, visibility: "public" }] }],
            },
          });
          expect(await listedFor()).toEqual([fine.kept.id]);
        },
        SLOW
      );

      it(
        "lets a translator dismiss a suggestion in the language their rules allow, and not one in another",
        async () => {
          const made = await site.t.nextly.create({
            collection: "dossiers",
            overrideAccess: true,
            data: { title: "A heron", alt: "english" },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          await site.t.nextly.update({
            collection: "dossiers",
            id,
            locale: "fr",
            overrideAccess: true,
            data: { title: "Un héron", alt: "français", _overwrite: true },
          } as never);
          const db = site.suggestions().db;
          const dialect = site.suggestions().dialect;
          const french = await keepSuggestion(db, dialect, {
            ...seedOf(id, "alt"),
            collection: "dossiers",
            language: "fr",
          });
          const english = await keepSuggestion(db, dialect, {
            ...seedOf(id, "alt"),
            collection: "dossiers",
            language: "en",
          });
          const inFrench = await route(
            "DELETE",
            `suggestions/${french.kept.id}`,
            { cookie: site.cookies.translator }
          );
          expect(inFrench.status, JSON.stringify(inFrench.json)).toBe(200);
          const inEnglish = await route(
            "DELETE",
            `suggestions/${english.kept.id}`,
            { cookie: site.cookies.translator }
          );
          expect(inEnglish.status).not.toBe(200);
          expect(
            (
              await db
                .select(suggestionsTable)
                .where(eq(db.table(suggestionsTable).id, english.kept.id))
                .first()
            )?.state
          ).toBe("waiting");
        },
        SLOW
      );

      it(
        "refuses a dismissal by one who may read the entry in the suggestion's language but not edit it there",
        async () => {
          const made = await site.t.nextly.create({
            collection: "folios",
            overrideAccess: true,
            data: { title: "A heron", alt: "english" },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          const db = site.suggestions().db;
          const { kept } = await keepSuggestion(
            db,
            site.suggestions().dialect,
            {
              ...seedOf(id, "alt"),
              collection: "folios",
              language: "en",
              contentHash: hashOf("english"),
            }
          );
          // The translator reads it in English, so the read lets them see it.
          const shown = await route("GET", `suggestions/${kept.id}`, {
            cookie: site.cookies.translator,
          });
          expect(shown.status, JSON.stringify(shown.json)).toBe(200);
          // They may edit the entry in French alone: no English dismissal.
          const dismissed = await route("DELETE", `suggestions/${kept.id}`, {
            cookie: site.cookies.translator,
          });
          expect(dismissed.status, JSON.stringify(dismissed.json)).toBe(403);
          expect(
            (
              await db
                .select(suggestionsTable)
                .where(eq(db.table(suggestionsTable).id, kept.id))
                .first()
            )?.state
          ).toBe("waiting");
        },
        SLOW
      );

      /** Every item of a document's list, page after page, at `limit` a page. */
      async function everyPage(query: string, limit: number) {
        const ids: unknown[] = [];
        const metas: Record<string, unknown>[] = [];
        for (let page = 1; page <= 10; page += 1) {
          const answer = await route(
            "GET",
            `${query}&limit=${String(limit)}&page=${String(page)}`,
            { cookie: site.cookies.editor }
          );
          expect(answer.status, JSON.stringify(answer.json)).toBe(200);
          const items = answer.json["items"] as Record<string, unknown>[];
          const meta = answer.json["meta"] as Record<string, unknown>;
          ids.push(...items.map(item => item["id"]));
          metas.push(meta);
          if (meta["hasNext"] !== true) break;
        }
        return { ids, metas };
      }

      it(
        "pages a document's kept suggestions past one page, losing none, with honest page facts",
        async () => {
          // The package started first, so the test stands alone.
          await startedSuggestions();
          const id = await entry("notes", "many kept");
          const db = site.suggestions().db;
          const dialect = site.suggestions().dialect;
          const made: string[] = [];
          for (let index = 0; index < 105; index += 1) {
            const { kept } = await keepSuggestion(db, dialect, {
              ...seedOf(id, "alt"),
              contentHash: hashOf("many kept"),
            });
            // Accepted, so the next one for the field is a new suggestion.
            await moveSuggestion(db, kept.id, ["waiting"], "accepted", {
              reviewerId: site.ids.editor ?? null,
              reviewedAt: new Date(),
              openKey: null,
            });
            made.push(kept.id);
          }
          const query = `suggestions?collection=notes&entry=${id}&all=true`;
          const { ids, metas } = await everyPage(query, 100);
          expect(ids).toHaveLength(105);
          expect(new Set(ids)).toEqual(new Set(made));
          expect(metas[0]).toMatchObject({
            total: 105,
            page: 1,
            limit: 100,
            totalPages: 2,
            hasNext: true,
            hasPrev: false,
          });
          expect(metas[1]).toMatchObject({ page: 2, hasNext: false });
          // A modest page when none is asked for.
          const first = await route("GET", query, {
            cookie: site.cookies.editor,
          });
          expect(first.json["items"]).toHaveLength(50);
          expect(first.json["meta"]).toMatchObject({ total: 105, limit: 50 });
        },
        SLOW
      );

      it(
        "pages a document's open suggestions past one page, losing none of its targets",
        async () => {
          // The package started first, so the test stands alone.
          await startedSuggestions();
          const made = await site.t.nextly.create({
            collection: "wide",
            overrideAccess: true,
            data: { f0: "a" },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          const db = site.suggestions().db;
          const dialect = site.suggestions().dialect;
          const kept: string[] = [];
          for (let index = 0; index < 105; index += 1) {
            const field = `f${String(index)}`;
            const one = await keepSuggestion(db, dialect, {
              ...seedOf(id, field),
              collection: "wide",
              contentHash: hashOf(index === 0 ? "a" : null),
            });
            kept.push(one.kept.id);
          }
          const { ids } = await everyPage(
            `suggestions?collection=wide&entry=${id}`,
            100
          );
          expect(ids).toHaveLength(105);
          expect(new Set(ids)).toEqual(new Set(kept));
        },
        SLOW
      );

      it(
        "pages an entry's AI origins past one page, losing none, with honest page facts",
        async () => {
          // The package started first, so the test stands alone.
          await startedSuggestions();
          const id = await entry("notes", "many origins");
          const versions = Array.from({ length: 105 }, (_, index) => ({
            versionNo: index + 1,
            locale: null,
          }));
          await recordDraftOrigin(id, versions);
          const numbers: unknown[] = [];
          const metas: Record<string, unknown>[] = [];
          for (let page = 1; page <= 10; page += 1) {
            const answer = await route(
              "GET",
              `suggestions/origins?collection=notes&entry=${id}&limit=100&page=${String(page)}`,
              { cookie: site.cookies.editor }
            );
            expect(answer.status, JSON.stringify(answer.json)).toBe(200);
            const items = answer.json["items"] as Record<string, unknown>[];
            const meta = answer.json["meta"] as Record<string, unknown>;
            numbers.push(...items.map(item => item["versionNo"]));
            metas.push(meta);
            if (meta["hasNext"] !== true) break;
          }
          expect(numbers).toHaveLength(105);
          expect(new Set(numbers)).toEqual(
            new Set(versions.map(version => version.versionNo))
          );
          expect(metas[0]).toMatchObject({
            total: 105,
            page: 1,
            limit: 100,
            totalPages: 2,
            hasNext: true,
            hasPrev: false,
          });
          expect(metas[1]).toMatchObject({
            page: 2,
            hasNext: false,
            hasPrev: true,
          });
        },
        SLOW
      );

      it(
        "refuses a page past the most a list answers, or no page at all",
        async () => {
          const id = await entry("notes", "page bounds");
          for (const list of ["suggestions", "suggestions/origins"]) {
            for (const asked of ["limit=101", "limit=0", "page=0"]) {
              const answer = await route(
                "GET",
                `${list}?collection=notes&entry=${id}&${asked}`,
                { cookie: site.cookies.editor }
              );
              expect(answer.status, `${list} ${asked}`).toBe(400);
            }
          }
        },
        SLOW
      );

      it(
        "refuses an accept once the field's own rule closes it to the person, and leaves the suggestion open",
        async () => {
          const id = await entry("notes", "locked alt");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("notes", id);
          const runId = (suggestion["attribution"] as { runId: string }).runId;
          const updatesBefore = noteUpdates.count;
          altLockedFor.add(site.ids.editor ?? "");
          try {
            const refused = await route(
              "POST",
              `suggestions/${String(suggestion["id"])}/accept`,
              { cookie: site.cookies.editor }
            );
            expect(refused.status, JSON.stringify(refused.json)).toBe(403);
          } finally {
            altLockedFor.delete(site.ids.editor ?? "");
          }
          // Refused before the save: no hook ran.
          expect(noteUpdates.count).toBe(updatesBefore);
          expect((await read("notes", id))["alt"]).toBe("locked alt");
          expect((await rowsOf(id))[0]).toMatchObject({
            state: "waiting",
            reviewerId: null,
          });
          expect((await ledgerRow(runId))?.result).toBe("waiting");
        },
        SLOW
      );

      it(
        "refuses a suggestion for an entry that isn't there before a model is asked, whatever the task reads",
        async () => {
          const sent = site.models.requests.length;
          const refused = await run(
            "alt-blind",
            "notes",
            "0190a7f0-0000-7000-8000-00000000dead",
            { user: site.ids.editor ?? "" }
          );
          expect(refused.code).toBe("AI_TARGET_NOT_FOUND");
          expect(site.models.requests.length).toBe(sent);
        },
        SLOW
      );

      it(
        "keeps a suggestion a person accepted while a newer one was replacing it",
        async () => {
          const id = await entry("notes", "race");
          const db = site.suggestions().db;
          const first = await keepSuggestion(
            db,
            site.suggestions().dialect,
            seedOf(id, "alt")
          );
          // The accept lands between the replacement's read and its delete.
          const racing = interleaved(db, tx =>
            tx
              .update(suggestionsTable, { state: "accepted", openKey: null })
              .where(eq(tx.table(suggestionsTable).id, first.kept.id))
          );
          const { replaced } = await keepSuggestion(
            racing,
            site.suggestions().dialect,
            seedOf(id, "alt")
          );
          expect(replaced).toEqual([]);
          const rows = await rowsOf(id);
          expect(rows.map(row => row.state).sort()).toEqual([
            "accepted",
            "waiting",
          ]);
        },
        SLOW
      );

      it(
        "replaces an open suggestion only with its run marked discarded, both or neither",
        async () => {
          const id = await entry("notes", "replaced together");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const older = await openOne("notes", id);
          const olderRun = (older["attribution"] as { runId: string }).runId;
          expect((await ledgerRow(olderRun))?.result).toBe("waiting");
          // The ledger refuses the one write that marks the older run.
          const failing = vi
            .spyOn(ledgerRecord, "updateRunResult")
            .mockRejectedValueOnce(new Error("the ledger is unavailable"));
          try {
            await expect(
              keepSuggestion(
                site.suggestions().db,
                site.suggestions().dialect,
                // For the same target: its field and its language.
                {
                  ...seedOf(id, "alt"),
                  language: (older["language"] as string | null) ?? null,
                }
              )
            ).rejects.toThrow("the ledger is unavailable");
          } finally {
            failing.mockRestore();
          }
          // Nothing of the replacement stands: the older suggestion is still
          // the open one, and its run is still waiting on it.
          expect((await rowsOf(id)).map(row => row.id)).toEqual([older["id"]]);
          expect((await ledgerRow(olderRun))?.result).toBe("waiting");
        },
        SLOW
      );

      it(
        "dismisses a suggestion only with its run marked discarded, both or neither",
        async () => {
          const id = await entry("notes", "dismissed together");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("notes", id);
          const runId = (suggestion["attribution"] as { runId: string }).runId;
          const path = `suggestions/${String(suggestion["id"])}`;
          // The ledger refuses the one write that marks its run.
          const failing = vi
            .spyOn(ledgerRecord, "updateRunResult")
            .mockRejectedValueOnce(new Error("the ledger is unavailable"));
          let refused: Answer;
          try {
            refused = await route("DELETE", path, {
              cookie: site.cookies.editor,
            });
          } finally {
            failing.mockRestore();
          }
          expect(refused.status).toBe(500);
          // Still there to dismiss, its run still waiting on it.
          expect((await rowsOf(id)).map(row => row.id)).toEqual([
            suggestion["id"],
          ]);
          expect((await ledgerRow(runId))?.result).toBe("waiting");
          // Dismissed again, it goes, and its run is settled with it.
          const dismissed = await route("DELETE", path, {
            cookie: site.cookies.editor,
          });
          expect(dismissed.status, JSON.stringify(dismissed.json)).toBe(200);
          expect(await rowsOf(id)).toEqual([]);
          expect((await ledgerRow(runId))?.result).toBe("discarded");
        },
        SLOW
      );

      it(
        "removes an expired suggestion only with its run marked discarded, both or neither",
        async () => {
          const id = await entry("notes", "expired together");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("notes", id);
          const runId = (suggestion["attribution"] as { runId: string }).runId;
          const db = site.suggestions().db;
          await db
            .update(suggestionsTable, {
              createdAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
            })
            .where(eq(db.table(suggestionsTable).id, String(suggestion["id"])));
          const failing = vi
            .spyOn(ledgerRecord, "updateRunResult")
            .mockRejectedValueOnce(new Error("the ledger is unavailable"));
          try {
            await expect(
              cleanUpSuggestions(
                { db },
                new Date(),
                new Date(Date.now() + 60_000)
              )
            ).rejects.toThrow("the ledger is unavailable");
          } finally {
            failing.mockRestore();
          }
          // Still there for the next pass, its run still waiting on it.
          expect((await rowsOf(id)).map(row => row.id)).toEqual([
            suggestion["id"],
          ]);
          expect((await ledgerRow(runId))?.result).toBe("waiting");
          // The next pass removes it and settles its run.
          await cleanUpSuggestions(
            { db },
            new Date(),
            new Date(Date.now() + 60_000)
          );
          expect(await rowsOf(id)).toEqual([]);
          expect((await ledgerRow(runId))?.result).toBe("discarded");
        },
        SLOW
      );

      it(
        "leaves the run of a suggestion accepted during the clean-up to its accept",
        async () => {
          const id = await entry("notes", "late");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("notes", id);
          const runId = (suggestion["attribution"] as { runId: string }).runId;
          const db = site.suggestions().db;
          const table = db.table(suggestionsTable);
          await db
            .update(suggestionsTable, {
              createdAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
            })
            .where(eq(table.id, String(suggestion["id"])));
          // The accept claims it between the clean-up's read and its delete.
          const racing = interleaved(db, tx =>
            tx
              .update(suggestionsTable, { state: "accepted", openKey: null })
              .where(
                eq(tx.table(suggestionsTable).id, String(suggestion["id"]))
              )
          );
          await cleanUpSuggestions(
            { db: racing },
            new Date(),
            new Date(Date.now() + 60_000)
          );
          expect((await rowsOf(id))[0]?.state).toBe("accepted");
          // The accept's save finishes, and its run is kept.
          await updateRunResult(db, runId, "kept");
          expect((await ledgerRow(runId))?.result).toBe("kept");
        },
        SLOW
      );

      it(
        "goes into this site's backup and never an export, and a restore brings it back by id",
        async () => {
          // A suggestion and a version origin of its own, so it stands alone.
          const id = await entry("notes", "backed up");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("notes", id);
          await recordDraftOrigin(id, [{ versionNo: 1, locale: null }]);
          const db = site.suggestions().db;
          const own = await db
            .select(versionOrigins)
            .where(eq(db.table(versionOrigins).entryId, id))
            .all();
          expect(own).toHaveLength(1);
          const allOf = async () => ({
            suggestions: (await db.select(suggestionsTable).all())
              .map(row => row.id)
              .sort(),
            origins: (await db.select(versionOrigins).all())
              .map(row => row.id)
              .sort(),
          });
          const held = await allOf();
          expect(held.suggestions).toContain(suggestion["id"]);
          expect(held.origins).toContain(own[0]?.id);
          const ours = (part: { plugin: string; name: string }) =>
            part.plugin === AI_PLUGIN_NAME &&
            (part.name === "suggestions" || part.name === "version_origins");

          const kit = archiveTestKit(site.t);
          const exported = await kit.export({
            kind: "export",
            includePersonal: true,
          });
          expect(
            exported.parts.filter(ours).flatMap(part => part.rows)
          ).toEqual([]);
          const backup = await kit.export({ kind: "backup" });
          const carried = JSON.parse(
            JSON.stringify(backup.parts.filter(ours))
          ) as Parameters<typeof kit.importTables>[0];
          expect(carried.flatMap(part => part.rows)).toHaveLength(
            held.suggestions.length + held.origins.length
          );

          // Gone, then restored; handed twice, to no other effect.
          await db
            .delete(suggestionsTable)
            .where(isNotNull(db.table(suggestionsTable).id));
          await db
            .delete(versionOrigins)
            .where(isNotNull(db.table(versionOrigins).id));
          await kit.importTables(carried, { sameSite: true });
          await kit.importTables(carried, { sameSite: true });
          expect(await allOf()).toEqual(held);
        },
        SLOW
      );

      it(
        "keeps an unchanged relationship suggestion waiting: the review reads the target as the run did",
        async () => {
          const article = await entry("articles", "a");
          const made = await site.t.nextly.create({
            collection: "notes",
            overrideAccess: true,
            data: { title: "linked", alt: "x", related: article },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          expect(
            await run(
              "alt-suggestion",
              "notes",
              id,
              { user: site.ids.editor ?? "" },
              "related"
            )
          ).toEqual({ code: null, status: null });
          const suggestion = await openOne("notes", id);
          const reviewed = await route(
            "GET",
            `suggestions/${String(suggestion["id"])}`,
            { cookie: site.cookies.editor }
          );
          expect(reviewed.status).toBe(200);
          expect(reviewed.json["state"]).toBe("waiting");
        },
        SLOW
      );

      it(
        "shows a structured proposal only to a reader whose read shows every value in it",
        async () => {
          const made = await site.t.nextly.create({
            collection: "notes",
            overrideAccess: true,
            data: {
              title: "grouped",
              alt: "x",
              meta: { caption: "c", secret: "s" },
            },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          const { kept } = await keepSuggestion(
            site.suggestions().db,
            site.suggestions().dialect,
            {
              ...seedOf(id, "meta"),
              proposedValue: {
                value: { caption: "new caption", secret: "leaked-secret" },
              },
            }
          );
          const list = `suggestions?collection=notes&entry=${id}`;
          const detail = `suggestions/${kept.id}`;
          // The control: a reader who may read the child sees the proposal.
          const shown = await route("GET", list, {
            cookie: site.cookies.reader,
          });
          expect(shown.json["items"]).toHaveLength(1);
          secretHiddenFrom.add(site.ids.reader ?? "");
          try {
            const listed = await route("GET", list, {
              cookie: site.cookies.reader,
            });
            expect(listed.json["items"]).toEqual([]);
            const alone = await route("GET", detail, {
              cookie: site.cookies.reader,
            });
            expect(alone.status).toBe(404);
            expect(JSON.stringify([listed.json, alone.json])).not.toContain(
              "leaked-secret"
            );
          } finally {
            secretHiddenFrom.delete(site.ids.reader ?? "");
          }
        },
        SLOW
      );

      it(
        "accepts a proposal a hook changes as it saves it, once",
        async () => {
          const id = await entry("notes", "plain");
          const { kept } = await keepSuggestion(
            site.suggestions().db,
            site.suggestions().dialect,
            {
              ...seedOf(id, "alt"),
              contentHash: hashOf("plain"),
              proposedValue: { value: "  padded alt  " },
            }
          );
          const updatesBefore = noteUpdates.count;
          const accepted = await route(
            "POST",
            `suggestions/${kept.id}/accept`,
            { cookie: site.cookies.editor }
          );
          expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
          expect((await read("notes", id))["alt"]).toBe("padded alt");
          expect((await rowsOf(id))[0]?.state).toBe("accepted");
          expect(noteUpdates.count - updatesBefore).toBe(1);
        },
        SLOW
      );

      it(
        "holds one open suggestion per target when two runs finish at once",
        async () => {
          const id = await entry("notes", "twice");
          const db = site.suggestions().db;
          const dialect = site.suggestions().dialect;
          const first = await keepSuggestion(db, dialect, seedOf(id, "alt"));
          // The second read nothing to replace, as a run that read before the
          // first committed does.
          const { kept, replaced } = await keepSuggestion(
            staleOnce(db),
            dialect,
            seedOf(id, "alt")
          );
          expect(replaced.map(row => row.id)).toEqual([first.kept.id]);
          const open = (await rowsOf(id)).filter(
            row => row.state === "waiting"
          );
          expect(open.map(row => row.id)).toEqual([kept.id]);
        },
        SLOW
      );

      it(
        "answers a run's recorded row even where bringing it in line with its suggestion fails",
        async () => {
          // The package started first, so the test stands alone.
          await startedSuggestions();
          const id = await entry("notes", "settle fails");
          const db = site.suggestions().db;
          const dialect = site.suggestions().dialect;
          const runId = newRunId();
          const { kept } = await keepSuggestion(db, dialect, {
            ...seedOf(id, "alt"),
            runId,
          });
          const deps = {
            runtime: site.runtime(),
            site: pipelineSiteOf(site.runtime()),
          };
          noteRunStart(deps, { startedBy: "api", jobId: null });
          const failing = vi
            .spyOn(suggestionStore, "settleRunOf")
            .mockRejectedValueOnce(new Error("the ledger is unavailable"));
          let recorded: Awaited<ReturnType<typeof recordUsage>>;
          let settleCalls = 0;
          try {
            recorded = await recordUsage(
              {
                task: { owner: OWNER, name: "alt-suggestion", version: 2 },
                role: "fast",
                provider: "stub",
                model: "small",
                usage: {
                  model: "small",
                  tokensIn: 5,
                  tokensOut: 3,
                  estimatedCostMicroUsd: null,
                },
                result: "answered",
                code: null,
                leftOutFields: 0,
                personId: site.ids.editor ?? null,
                agentId: null,
                runId,
                awaitsReview: true,
                suggestionId: kept.id,
              },
              deps
            );
          } finally {
            settleCalls = failing.mock.calls.length;
            failing.mockRestore();
          }
          // The row was written, and the run is told so, its id with it.
          expect(settleCalls).toBe(1);
          expect(recorded.runId).toBe(runId);
          expect((await ledgerRow(runId))?.result).toBe("waiting");
        },
        SLOW
      );

      it(
        "records a run whose suggestion was replaced before its row was written as discarded",
        async () => {
          const id = await entry("notes", "early");
          const db = site.suggestions().db;
          const dialect = site.suggestions().dialect;
          const runId = newRunId();
          const first = await keepSuggestion(db, dialect, {
            ...seedOf(id, "alt"),
            runId,
          });
          // A newer run replaces it before the first run's row exists: its
          // decision falls on no row.
          await keepSuggestion(db, dialect, seedOf(id, "alt"));
          const deps = {
            runtime: site.runtime(),
            site: pipelineSiteOf(site.runtime()),
          };
          noteRunStart(deps, { startedBy: "api", jobId: null });
          await recordUsage(
            {
              task: { owner: OWNER, name: "alt-suggestion", version: 2 },
              role: "fast",
              provider: "stub",
              model: "small",
              usage: {
                model: "small",
                tokensIn: 5,
                tokensOut: 3,
                estimatedCostMicroUsd: null,
              },
              result: "answered",
              code: null,
              leftOutFields: 0,
              personId: site.ids.editor ?? null,
              agentId: null,
              runId,
              awaitsReview: true,
              suggestionId: first.kept.id,
            },
            deps
          );
          expect((await ledgerRow(runId))?.result).toBe("discarded");
        },
        SLOW
      );

      it(
        "leaves a run waiting while an accept has only claimed its suggestion, so a failed save and a later dismissal settle it discarded",
        async () => {
          const id = await entry("notes", "claimed");
          // A run first, as every site's first run starts the package.
          await run(
            "alt-suggestion",
            "notes",
            id,
            { user: site.ids.editor ?? "" },
            "title"
          );
          const db = site.suggestions().db;
          const dialect = site.suggestions().dialect;
          const runId = newRunId();
          const { kept } = await keepSuggestion(db, dialect, {
            ...seedOf(id, "alt"),
            runId,
          });
          // A person's accept claims it, its save not yet done, when the
          // run's row is written.
          await moveSuggestion(db, kept.id, ["waiting"], "accepting", {
            reviewerId: site.ids.editor ?? null,
            reviewedAt: new Date(),
            openKey: null,
          });
          const deps = {
            runtime: site.runtime(),
            site: pipelineSiteOf(site.runtime()),
          };
          noteRunStart(deps, { startedBy: "api", jobId: null });
          await recordUsage(
            {
              task: { owner: OWNER, name: "alt-suggestion", version: 2 },
              role: "fast",
              provider: "stub",
              model: "small",
              usage: {
                model: "small",
                tokensIn: 5,
                tokensOut: 3,
                estimatedCostMicroUsd: null,
              },
              result: "answered",
              code: null,
              leftOutFields: 0,
              personId: site.ids.editor ?? null,
              agentId: null,
              runId,
              awaitsReview: true,
              suggestionId: kept.id,
            },
            deps
          );
          expect((await ledgerRow(runId))?.result).toBe("waiting");
          // The save fails: the suggestion is put back, open again.
          await moveSuggestion(db, kept.id, ["accepting"], "waiting", {
            reviewerId: null,
            reviewedAt: null,
            openKey: openKeyOf({
              collection: "notes",
              entryId: id,
              field: "alt",
              language: null,
            }),
          });
          const dismissed = await route("DELETE", `suggestions/${kept.id}`, {
            cookie: site.cookies.editor,
          });
          expect(dismissed.status, JSON.stringify(dismissed.json)).toBe(200);
          expect((await ledgerRow(runId))?.result).toBe("discarded");
        },
        SLOW
      );

      it(
        "attributes an accept to exactly the version its save recorded, though the same person saves again before the origin is written",
        async () => {
          const id = await entry("articles", "old alt");
          await run("alt-suggestion", "articles", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("articles", id);
          const before = await versionsOf("articles", id);
          // Paused between the accept's save and its origin being written:
          // when the accept settles the run's ledger row (the step just
          // before, in the accept's own transaction), the same person saves
          // the entry again, in that transaction, so after the accept's save.
          const keep = ledgerRecord.updateRunResult;
          let competed = false;
          const pausing = vi
            .spyOn(ledgerRecord, "updateRunResult")
            .mockImplementationOnce(async (db, runId, result) => {
              await site.t.nextly.update({
                collection: "articles",
                id,
                overrideAccess: true,
                user: { id: site.ids.editor },
                data: { title: "Edited meanwhile", _overwrite: true },
              } as never);
              competed = true;
              return keep(db, runId, result);
            });
          let accepted: Answer;
          try {
            accepted = await route(
              "POST",
              `suggestions/${String(suggestion["id"])}/accept`,
              { cookie: site.cookies.editor }
            );
          } finally {
            pausing.mockRestore();
          }
          expect(accepted.status).toBe(200);
          expect(competed).toBe(true);
          // Two new versions by the same person: the accept's, then the
          // competing save's, the newest.
          const versions = await versionsOf("articles", id);
          expect(versions).toHaveLength(before.length + 2);
          expect(versions[0]?.createdBy).toBe(site.ids.editor);
          expect(versions[1]?.createdBy).toBe(site.ids.editor);
          const acceptedVersion = versions[1]?.versionNo;
          const origins = await route(
            "GET",
            `suggestions/origins?collection=articles&entry=${id}`,
            { cookie: site.cookies.editor }
          );
          const items = origins.json["items"] as Record<string, unknown>[];
          expect(items.map(item => item["versionNo"])).toEqual([
            acceptedVersion,
          ]);
        },
        SLOW
      );

      it(
        "lists a document's suggestions in the languages the caller may read it in, leaving out the others",
        async () => {
          const made = await site.t.nextly.create({
            collection: "pages",
            overrideAccess: true,
            data: { title: "A page", alt: "page alt" },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          const db = site.suggestions().db;
          const dialect = site.suggestions().dialect;
          const english = await keepSuggestion(db, dialect, {
            ...seedOf(id, "alt"),
            collection: "pages",
            language: "en",
          });
          await keepSuggestion(db, dialect, {
            ...seedOf(id, "alt"),
            collection: "pages",
            language: "fr",
          });
          const listed = await route(
            "GET",
            `suggestions?collection=pages&entry=${id}`,
            { cookie: site.cookies.editor }
          );
          expect(listed.status, JSON.stringify(listed.json)).toBe(200);
          expect(
            (listed.json["items"] as Record<string, unknown>[]).map(
              item => item["id"]
            )
          ).toEqual([english.kept.id]);
        },
        SLOW
      );

      it(
        "lists a document's version origins in the languages the caller may read it in, leaving out the others",
        async () => {
          const made = await site.t.nextly.create({
            collection: "pages",
            overrideAccess: true,
            data: { title: "A page", alt: "page alt" },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          await recordVersionOrigin(await startedSuggestions(), {
            collection: "pages",
            entryId: id,
            language: null,
            via: "draft",
            attribution: {
              taskOwner: OWNER,
              taskName: "alt-draft",
              taskVersion: 2,
              provider: "stub",
              model: "small",
              personId: site.ids.editor ?? null,
              agentId: null,
              agentName: null,
              startedBy: "api",
              madeByKeyId: null,
              runId: null,
            },
            versions: [
              { versionNo: 1, locale: null },
              { versionNo: 2, locale: "en" },
              { versionNo: 3, locale: "fr" },
            ],
          });
          // The control: all three are stored, one in French.
          const db = site.suggestions().db;
          const stored = await db
            .select(versionOrigins)
            .where(eq(db.table(versionOrigins).entryId, id))
            .all();
          expect(new Set(stored.map(row => row.language))).toEqual(
            new Set([null, "en", "fr"])
          );
          // The editor reads pages in English, never in French: the French
          // version's origin is left out, and not counted.
          const listed = await route(
            "GET",
            `suggestions/origins?collection=pages&entry=${id}`,
            { cookie: site.cookies.editor }
          );
          expect(listed.status, JSON.stringify(listed.json)).toBe(200);
          expect(
            (listed.json["items"] as Record<string, unknown>[])
              .map(item => item["versionNo"])
              .sort()
          ).toEqual([1, 2]);
          expect(
            (listed.json["meta"] as Record<string, unknown>)["total"]
          ).toBe(2);
        },
        SLOW
      );

      it(
        "shows a reader of one language alone the entry's suggestions and origins in it, and answers both as missing to a reader of none",
        async () => {
          const suggestions = await startedSuggestions();
          const made = await site.t.nextly.create({
            collection: "dossiers",
            overrideAccess: true,
            data: { title: "A dossier", alt: "dossier alt" },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          await site.t.nextly.update({
            collection: "dossiers",
            id,
            locale: "fr",
            overrideAccess: true,
            data: { title: "Un dossier", alt: "texte", _overwrite: true },
          } as never);
          const { kept } = await keepSuggestion(
            suggestions.db,
            suggestions.dialect,
            { ...seedOf(id, "alt"), collection: "dossiers", language: "fr" }
          );
          await recordVersionOrigin(suggestions, {
            collection: "dossiers",
            entryId: id,
            language: "fr",
            via: "draft",
            attribution: {
              taskOwner: OWNER,
              taskName: "alt-draft",
              taskVersion: 2,
              provider: "stub",
              model: "small",
              personId: site.ids.translator ?? null,
              agentId: null,
              agentName: null,
              startedBy: "api",
              madeByKeyId: null,
              runId: null,
            },
            versions: [{ versionNo: 1, locale: "fr" }],
          });
          const list = `suggestions?collection=dossiers&entry=${id}`;
          const origins = `suggestions/origins?collection=dossiers&entry=${id}`;
          // The translator reads dossiers in French alone: both are theirs.
          const listed = await route("GET", list, {
            cookie: site.cookies.translator,
          });
          expect(listed.status, JSON.stringify(listed.json)).toBe(200);
          expect(
            (listed.json["items"] as Record<string, unknown>[]).map(
              item => item["id"]
            )
          ).toEqual([kept.id]);
          const found = await route("GET", origins, {
            cookie: site.cookies.translator,
          });
          expect(found.status, JSON.stringify(found.json)).toBe(200);
          expect(
            (found.json["items"] as Record<string, unknown>[]).map(item => [
              item["versionNo"],
              item["language"],
            ])
          ).toEqual([[1, "fr"]]);
          // A reader of notes alone reads dossiers in no language: both are
          // missing to them.
          expect(
            (await route("GET", list, { cookie: site.cookies.reader })).status
          ).toBe(404);
          expect(
            (await route("GET", origins, { cookie: site.cookies.reader }))
              .status
          ).toBe(404);
        },
        SLOW
      );

      it(
        "lists a French suggestion to a caller who may read the entry in French but not in the default language",
        async () => {
          const made = await site.t.nextly.create({
            collection: "leaflets",
            overrideAccess: true,
            data: { title: "A leaflet", alt: "leaflet alt" },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          await site.t.nextly.update({
            collection: "leaflets",
            id,
            locale: "fr",
            overrideAccess: true,
            data: { title: "Un dépliant", alt: "texte", _overwrite: true },
          } as never);
          const { kept } = await keepSuggestion(
            site.suggestions().db,
            site.suggestions().dialect,
            { ...seedOf(id, "alt"), collection: "leaflets", language: "fr" }
          );
          const listed = await route(
            "GET",
            `suggestions?collection=leaflets&entry=${id}`,
            { cookie: site.cookies.editor }
          );
          expect(listed.status, JSON.stringify(listed.json)).toBe(200);
          expect(
            (listed.json["items"] as Record<string, unknown>[]).map(
              item => item["id"]
            )
          ).toEqual([kept.id]);
        },
        SLOW
      );

      it(
        "opens an accept's claim again once its lease lapses, while a live claim still blocks",
        async () => {
          const db = site.suggestions().db;
          const dialect = site.suggestions().dialect;
          const table = db.table(suggestionsTable);
          // A claim whose accept stopped mid-save, made longer ago than the
          // lease: open again.
          const staleId = await entry("notes", "stale");
          const stale = await keepSuggestion(db, dialect, {
            ...seedOf(staleId, "alt"),
            contentHash: hashOf("stale"),
          });
          await claimForAccept(db, stale.kept.id, {
            reviewerId: site.ids.editor ?? "",
            reviewedAt: new Date(Date.now() - ACCEPT_CLAIM_LEASE_MS - 60_000),
          });
          const listed = await openOne("notes", staleId);
          expect(listed["state"]).toBe("waiting");
          const accepted = await route(
            "POST",
            `suggestions/${stale.kept.id}/accept`,
            { cookie: site.cookies.editor }
          );
          expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
          expect((await rowsOf(staleId))[0]?.state).toBe("accepted");

          // A live claim blocks a second accept and a dismissal.
          const liveId = await entry("notes", "live");
          const live = await keepSuggestion(db, dialect, {
            ...seedOf(liveId, "alt"),
            contentHash: hashOf("live"),
          });
          await claimForAccept(db, live.kept.id, {
            reviewerId: site.ids.editor ?? "",
            reviewedAt: new Date(),
          });
          const blocked = await route(
            "POST",
            `suggestions/${live.kept.id}/accept`,
            { cookie: site.cookies.editor }
          );
          expect(blocked.status).toBe(409);
          const notDismissed = await route(
            "DELETE",
            `suggestions/${live.kept.id}`,
            { cookie: site.cookies.editor }
          );
          expect(notDismissed.status).toBe(409);
          expect(
            (
              await db
                .select(suggestionsTable)
                .where(eq(table.id, live.kept.id))
                .first()
            )?.state
          ).toBe("accepting");
        },
        SLOW
      );

      it(
        "ends only its own claim: an accept whose claim lapsed and was taken again saves nothing, and leaves the suggestion to decide once, on every dialect",
        async () => {
          const db = (await startedSuggestions()).db;
          const table = db.table(suggestionsTable);
          /**
           * The end every dialect shares once the first accept has ended:
           * nothing of it saved, the suggestion not accepted and not the
           * first person's, and still to decide, so one accept saves it,
           * once. The second claim itself ends as any write another request
           * makes while an accept's transaction is open does: PostgreSQL and
           * MySQL make it on a connection of its own, where it commits and
           * stands; SQLite's one connection takes it into the open
           * transaction, which undoes it with the save, and the first
           * accept puts the suggestion back open. A claim left standing
           * lapses as any other, so neither end loses the suggestion.
           */
          const expectStillToDecide = async (
            entryId: string,
            suggestionId: string,
            held: string
          ) => {
            expect((await read("notes", entryId))["alt"]).toBe(held);
            const row = (await rowsOf(entryId))[0];
            expect(row?.state).not.toBe("accepted");
            expect(row?.reviewerId).not.toBe(site.ids.editor);
            // Whatever claim is left on it lapses; then one accept saves it,
            // in one save.
            await db
              .update(suggestionsTable, {
                reviewedAt: new Date(
                  Date.now() - ACCEPT_CLAIM_LEASE_MS - 60_000
                ),
              })
              .where(eq(table.id, suggestionId));
            const updatesBefore = noteUpdates.count;
            const settled = await route(
              "POST",
              `suggestions/${suggestionId}/accept`,
              { cookie: site.cookies.editor }
            );
            expect(settled.status, JSON.stringify(settled.json)).toBe(200);
            expect((await read("notes", entryId))["alt"]).toBe(ANSWER);
            expect((await rowsOf(entryId))[0]?.state).toBe("accepted");
            expect(noteUpdates.count - updatesBefore).toBe(1);
          };
          /** Mid-save: the accept's claim lapses, and a second person claims it. */
          const takenDuringSave = (id: string, then?: () => never) => {
            const taken: { claim: unknown } = { claim: null };
            noteSaving.during = async () => {
              await db
                .update(suggestionsTable, {
                  reviewedAt: new Date(
                    Date.now() - ACCEPT_CLAIM_LEASE_MS - 60_000
                  ),
                })
                .where(eq(table.id, id));
              taken.claim = await claimForAccept(db, id, {
                reviewerId: "second-person",
                reviewedAt: new Date(),
              });
              then?.();
            };
            return taken;
          };
          try {
            // The first accept's save finishes late: it doesn't complete
            // what the second person claimed.
            const doneId = await entry("notes", "late done");
            await run("alt-suggestion", "notes", doneId, {
              user: site.ids.editor ?? "",
            });
            const done = String((await openOne("notes", doneId))["id"]);
            const first = takenDuringSave(done);
            const late = await route("POST", `suggestions/${done}/accept`, {
              cookie: site.cookies.editor,
            });
            expect(first.claim).not.toBeNull();
            expect(late.status, JSON.stringify(late.json)).toBe(409);
            await expectStillToDecide(doneId, done, "late done");

            // The first accept's save fails late: nothing of it stands
            // either.
            const failId = await entry("notes", "late fail");
            await run("alt-suggestion", "notes", failId, {
              user: site.ids.editor ?? "",
            });
            const fail = String((await openOne("notes", failId))["id"]);
            const second = takenDuringSave(fail, () => {
              throw new Error("The save failed.");
            });
            const failed = await route("POST", `suggestions/${fail}/accept`, {
              cookie: site.cookies.editor,
            });
            expect(second.claim).not.toBeNull();
            expect(failed.status).not.toBe(200);
            await expectStillToDecide(failId, fail, "late fail");
          } finally {
            noteSaving.during = undefined;
          }
        },
        SLOW
      );

      it(
        "leaves nothing of an accept whose record fails after its save, and saves once when it is accepted again",
        async () => {
          const id = await entry("articles", "old alt");
          await run("alt-suggestion", "articles", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("articles", id);
          const runId = (suggestion["attribution"] as { runId: string }).runId;
          const path = `suggestions/${String(suggestion["id"])}/accept`;
          const before = await versionsOf("articles", id);
          const db = site.suggestions().db;
          const originsOfEntry = () =>
            db
              .select(versionOrigins)
              .where(eq(db.table(versionOrigins).entryId, id))
              .all();
          // The ledger refuses the write that keeps the run, after the save.
          const failing = vi
            .spyOn(ledgerRecord, "updateRunResult")
            .mockRejectedValueOnce(new Error("the ledger is unavailable"));
          let refused: Answer;
          try {
            refused = await route("POST", path, {
              cookie: site.cookies.editor,
            });
          } finally {
            failing.mockRestore();
          }
          expect(refused.status).toBe(500);
          // Nothing of it stands: no save, no version, no accept, no record.
          expect((await read("articles", id, true))["alt"]).toBe("old alt");
          expect(await versionsOf("articles", id)).toHaveLength(before.length);
          expect((await rowsOf(id))[0]).toMatchObject({
            state: "waiting",
            reviewerId: null,
          });
          expect((await ledgerRow(runId))?.result).toBe("waiting");
          expect(await originsOfEntry()).toEqual([]);
          // Accepted again, it saves once: one version, one record of it.
          const accepted = await route("POST", path, {
            cookie: site.cookies.editor,
          });
          expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
          expect((await read("articles", id, true))["alt"]).toBe(ANSWER);
          const after = await versionsOf("articles", id);
          expect(after).toHaveLength(before.length + 1);
          expect((await ledgerRow(runId))?.result).toBe("kept");
          expect((await originsOfEntry()).map(row => row.versionNo)).toEqual([
            after[0]?.versionNo,
          ]);
        },
        SLOW
      );

      it(
        "undoes an accept's save when its claim lapses and is recovered while it saves",
        async () => {
          const id = await entry("notes", "recovered mid-save");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("notes", id);
          const suggestionId = String(suggestion["id"]);
          const runId = (suggestion["attribution"] as { runId: string }).runId;
          const db = site.suggestions().db;
          let recovered = false;
          // Mid-save, its lease lapses and another request settles the
          // lapsed claim, opening the suggestion again.
          noteSaving.during = async () => {
            await db
              .update(suggestionsTable, {
                reviewedAt: new Date(
                  Date.now() - ACCEPT_CLAIM_LEASE_MS - 60_000
                ),
              })
              .where(eq(db.table(suggestionsTable).id, suggestionId));
            const lapsed = await suggestionStore.findSuggestion(
              db,
              suggestionId
            );
            if (lapsed !== null) {
              await recoverLapsedClaims(site.suggestions(), [lapsed]);
              recovered = true;
            }
          };
          let late: Answer;
          try {
            late = await route("POST", `suggestions/${suggestionId}/accept`, {
              cookie: site.cookies.editor,
            });
          } finally {
            noteSaving.during = undefined;
          }
          expect(recovered).toBe(true);
          expect(late.status, JSON.stringify(late.json)).toBe(409);
          expect(JSON.stringify(late.json)).toContain("nothing was saved");
          // The save went with the accept: the field holds what it held,
          // and the suggestion is open, its run waiting.
          expect((await read("notes", id))["alt"]).toBe("recovered mid-save");
          expect((await rowsOf(id))[0]?.state).toBe("waiting");
          expect((await ledgerRow(runId))?.result).toBe("waiting");
        },
        SLOW
      );

      it(
        "answers plainly, and saves nothing, when another save changes the entry while an accept saves",
        async () => {
          const id = await entry("notes", "raced alt");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("notes", id);
          // Another save lands after the accept read the entry and before
          // its save, which is then made against a version no longer
          // current.
          const claim = suggestionStore.claimForAccept;
          const racing = vi
            .spyOn(suggestionStore, "claimForAccept")
            .mockImplementationOnce(async (db, claimed, set) => {
              await site.t.nextly.update({
                collection: "notes",
                id,
                overrideAccess: true,
                data: { title: "Saved meanwhile", _overwrite: true },
              } as never);
              return claim(db, claimed, set);
            });
          let raced: Answer;
          try {
            raced = await route(
              "POST",
              `suggestions/${String(suggestion["id"])}/accept`,
              { cookie: site.cookies.editor }
            );
          } finally {
            racing.mockRestore();
          }
          expect(raced.status, JSON.stringify(raced.json)).toBe(409);
          expect(JSON.stringify(raced.json)).toContain(
            "This entry changed while the suggestion was being accepted, so nothing was saved."
          );
          expect((await read("notes", id))["alt"]).toBe("raced alt");
          expect((await read("notes", id))["title"]).toBe("Saved meanwhile");
          expect((await rowsOf(id))[0]?.state).toBe("waiting");
        },
        SLOW
      );

      it(
        "refuses an accept made from a view that doesn't show a pending edit of the entry, and leaves the edit as it was",
        async () => {
          const suggestions = await startedSuggestions();
          /** A published dispatch and an open suggestion for its alt text. */
          const dispatchWithSuggestion = async (alt: string) => {
            const made = await site.t.nextly.create({
              collection: "dispatches",
              overrideAccess: true,
              data: { title: "A heron", alt, status: "published" },
            } as never);
            const id = String(
              (made as unknown as { item: { id: string | number } }).item.id
            );
            const { kept } = await keepSuggestion(
              suggestions.db,
              suggestions.dialect,
              {
                ...seedOf(id, "alt"),
                collection: "dispatches",
                contentHash: hashOf(alt),
                proposedValue: { value: ANSWER },
              }
            );
            return { id, suggestionId: kept.id };
          };
          // The control: with no pending edit, the accept goes through.
          const plain = await dispatchWithSuggestion("plain dispatch");
          const accepted = await route(
            "POST",
            `suggestions/${plain.suggestionId}/accept`,
            { cookie: site.cookies.editor }
          );
          expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
          expect((await read("dispatches", plain.id, true))["alt"]).toBe(
            ANSWER
          );
          // A person's edit of the field is held as the draft, which the
          // editor's filtered view of the entry doesn't show.
          const held = await dispatchWithSuggestion("live dispatch");
          await site.t.nextly.update({
            collection: "dispatches",
            id: held.id,
            overrideAccess: true,
            data: { alt: "a pending edit", _overwrite: true },
          } as never);
          expect((await read("dispatches", held.id, true))["alt"]).toBe(
            "a pending edit"
          );
          expect((await read("dispatches", held.id))["alt"]).toBe(
            "live dispatch"
          );
          const refused = await route(
            "POST",
            `suggestions/${held.suggestionId}/accept`,
            { cookie: site.cookies.editor }
          );
          expect(refused.status, JSON.stringify(refused.json)).toBe(409);
          expect(JSON.stringify(refused.json)).toContain(
            "pending edit your view of it doesn't show"
          );
          // The pending edit is as it was, and the suggestion still open.
          expect((await read("dispatches", held.id, true))["alt"]).toBe(
            "a pending edit"
          );
          expect((await rowsOf(held.id))[0]?.state).toBe("waiting");
        },
        SLOW
      );

      it(
        "refuses an accept whose save kept part of the proposal back, a list row's child closing after the check before it, and saves nothing",
        async () => {
          const suggestions = await startedSuggestions();
          /**
           * A note with one public row, and a suggestion changing both of its
           * values: its visibility, which the editor may always write, and
           * its secret.
           */
          const noteWithRowSuggestion = async (secret: string) => {
            const made = await site.t.nextly.create({
              collection: "notes",
              overrideAccess: true,
              data: {
                title: "A heron",
                alt: "rows",
                rows: [{ visibility: "public", secret: "old secret" }],
              },
            } as never);
            const id = String(
              (made as unknown as { item: { id: string | number } }).item.id
            );
            const rows = (await read("notes", id))["rows"] as {
              id: string;
            }[];
            const { kept } = await keepSuggestion(
              suggestions.db,
              suggestions.dialect,
              {
                ...seedOf(id, "rows"),
                proposedValue: {
                  value: [{ id: rows[0]?.id, visibility: "private", secret }],
                },
              }
            );
            // The field as the editor is shown it, its hash the one they saw.
            const shown = await route("GET", `suggestions/${kept.id}`, {
              cookie: site.cookies.editor,
            });
            expect(shown.status, JSON.stringify(shown.json)).toBe(200);
            return {
              id,
              suggestionId: kept.id,
              seenHash: shown.json["currentHash"],
            };
          };
          const secretOf = async (id: string) =>
            ((await read("notes", id))["rows"] as { secret?: unknown }[])[0]
              ?.secret;
          // The control: a list the editor may write whole is accepted whole.
          const whole = await noteWithRowSuggestion("a whole new secret");
          const accepted = await route(
            "POST",
            `suggestions/${whole.suggestionId}/accept`,
            { cookie: site.cookies.editor },
            { seenHash: whole.seenHash }
          );
          expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
          expect(await secretOf(whole.id)).toBe("a whole new secret");
          // The rows' secret closes to the editor once the accept has passed
          // its check before the save, as it claims the suggestion.
          const part = await noteWithRowSuggestion("a part kept back");
          const claim = suggestionStore.claimForAccept;
          const closing = vi
            .spyOn(suggestionStore, "claimForAccept")
            .mockImplementationOnce(async (db, claimed, set) => {
              rowSecretLockedFor.add(site.ids.editor ?? "");
              return claim(db, claimed, set);
            });
          let refused: Answer;
          try {
            refused = await route(
              "POST",
              `suggestions/${part.suggestionId}/accept`,
              { cookie: site.cookies.editor },
              { seenHash: part.seenHash }
            );
          } finally {
            closing.mockRestore();
            rowSecretLockedFor.delete(site.ids.editor ?? "");
          }
          expect(refused.status, JSON.stringify(refused.json)).toBe(403);
          // Nothing of it saved, not even the part the editor may write, and
          // the suggestion still to decide.
          const stored = (await read("notes", part.id))["rows"] as {
            visibility?: unknown;
            secret?: unknown;
          }[];
          expect(stored[0]).toMatchObject({
            visibility: "public",
            secret: "old secret",
          });
          expect((await rowsOf(part.id))[0]).toMatchObject({
            state: "outdated",
            reviewerId: null,
          });
        },
        SLOW
      );

      it(
        "keeps a suggestion under the id its entry is stored under, whatever spelling the run named",
        async () => {
          await startedSuggestions();
          const id = await entry("notes", "spelled alt");
          const spelled = id.toUpperCase();
          expect(spelled).not.toBe(id);
          const ran = await run("alt-suggestion", "notes", spelled, {
            user: site.ids.editor ?? "",
          });
          if (dialect === "mysql") {
            // MySQL compares ids without their case, so the run names the
            // entry; its suggestion is kept under the entry's own id, one
            // open key for the field however the run spelled it.
            expect(ran).toEqual({ code: null, status: null });
            const rows = await rowsOf(id);
            expect(rows.map(row => row.entryId)).toEqual([id]);
          } else {
            // Elsewhere the spelling names no entry at all.
            expect(ran.code).toBe("AI_TARGET_NOT_FOUND");
            expect(await rowsOf(id)).toEqual([]);
          }
        },
        SLOW
      );

      it(
        "lists each open suggestion in the state its field is in now, as its detail does, without waiting for a review",
        async () => {
          const { db, dialect } = await startedSuggestions();
          const id = await entry("notes", "the baseline");
          const { kept } = await keepSuggestion(db, dialect, {
            ...seedOf(id, "alt"),
            contentHash: hashOf("the baseline"),
          });
          const list = `suggestions?collection=notes&entry=${id}`;
          const stateIn = async () => {
            const listed = await route("GET", list, {
              cookie: site.cookies.editor,
            });
            const items = listed.json["items"] as Record<string, unknown>[];
            const detail = await route("GET", `suggestions/${kept.id}`, {
              cookie: site.cookies.editor,
            });
            return {
              listed: items.find(item => item["id"] === kept.id)?.["state"],
              detail: detail.json["state"],
            };
          };
          const editAlt = (alt: string) =>
            site.t.nextly.update({
              collection: "notes",
              id,
              overrideAccess: true,
              data: { alt, _overwrite: true },
            } as never);

          expect(await stateIn()).toEqual({
            listed: "waiting",
            detail: "waiting",
          });
          // The field edited: the list says so before anyone reviews it.
          await editAlt("edited by hand");
          const listedFirst = await route("GET", list, {
            cookie: site.cookies.editor,
          });
          expect(
            (listedFirst.json["items"] as Record<string, unknown>[]).find(
              item => item["id"] === kept.id
            )?.["state"]
          ).toBe("outdated");
          expect(await stateIn()).toEqual({
            listed: "outdated",
            detail: "outdated",
          });
          // And back at its baseline: waiting again, in the list first.
          await editAlt("the baseline");
          expect(await stateIn()).toEqual({
            listed: "waiting",
            detail: "waiting",
          });
        },
        SLOW
      );

      it(
        "sends a suggestion's run the entry as its caller could edit it, the pending draft where one is held, and keeps it against that same read",
        async () => {
          // Published, with a pending edit held as its draft: the title the
          // task reads, and the alt text it suggests a value for.
          const id = await entry("articles", "live alt");
          await site.t.nextly.update({
            collection: "articles",
            id,
            overrideAccess: true,
            data: {
              title: "A drafted heron",
              alt: "drafted alt",
              _overwrite: true,
            },
          } as never);
          const sent = site.models.requests.length;
          expect(
            await run("alt-suggestion", "articles", id, {
              user: site.ids.editor ?? "",
            })
          ).toEqual({ code: null, status: null });
          const asked = JSON.stringify(
            site.models.requests[sent]?.body ?? null
          );
          expect(asked).toContain("A drafted heron");
          expect(asked).not.toContain("A heron");
          // Its baseline is that same read: current against the draft.
          const suggestion = await openOne("articles", id);
          const shown = await route(
            "GET",
            `suggestions/${String(suggestion["id"])}`,
            { cookie: site.cookies.editor }
          );
          expect(shown.json).toMatchObject({
            state: "waiting",
            currentValue: "drafted alt",
            currentHash: hashOf("drafted alt"),
          });

          // The control: with no pending draft, the live entry is what the
          // run is sent.
          const plain = await entry("articles", "plain alt");
          const before = site.models.requests.length;
          await run("alt-suggestion", "articles", plain, {
            user: site.ids.editor ?? "",
          });
          expect(
            JSON.stringify(site.models.requests[before]?.body ?? null)
          ).toContain("A heron");
        },
        SLOW
      );

      it(
        "accepts from an editor whose view of the entry is its working draft, the editable view itself",
        async () => {
          const suggestions = await startedSuggestions();
          const id = await entry("articles", "live alt");
          // A pending edit, held as the published article's draft, which an
          // editor with no read filter is shown.
          await site.t.nextly.update({
            collection: "articles",
            id,
            overrideAccess: true,
            data: { alt: "drafted alt", _overwrite: true },
          } as never);
          expect((await read("articles", id, true))["alt"]).toBe("drafted alt");
          const { kept } = await keepSuggestion(
            suggestions.db,
            suggestions.dialect,
            {
              ...seedOf(id, "alt"),
              collection: "articles",
              contentHash: hashOf("drafted alt"),
              proposedValue: { value: ANSWER },
            }
          );
          const accepted = await route(
            "POST",
            `suggestions/${kept.id}/accept`,
            { cookie: site.cookies.editor }
          );
          expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
          expect((await read("articles", id, true))["alt"]).toBe(ANSWER);
          expect((await read("articles", id))["alt"]).toBe("live alt");
        },
        SLOW
      );

      it(
        "refuses a suggestion run before any model is asked, and an accept with nothing saved, into a field group whose parts have edit rules of their own, at its top, nested in a group, or contributed by a plugin; one whose parts have none is accepted",
        async () => {
          const suggestions = await startedSuggestions();
          const made = await site.t.nextly.create({
            collection: "kits",
            overrideAccess: true,
            data: {
              title: "A kit",
              alt: "kit",
              ruled: { label: "old label", code: "old code" },
              nested: { details: { label: "old label", code: "old code" } },
              open: { label: "old label" },
              pluginPart: { label: "old label", code: "old code" },
            },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          /** Accepts a suggestion for `field`, with the hash the editor was shown. */
          const accept = async (field: string, value: unknown) => {
            const { kept } = await keepSuggestion(
              suggestions.db,
              suggestions.dialect,
              {
                ...seedOf(id, field),
                collection: "kits",
                proposedValue: { value },
              }
            );
            const shown = await route("GET", `suggestions/${kept.id}`, {
              cookie: site.cookies.editor,
            });
            expect(shown.status, JSON.stringify(shown.json)).toBe(200);
            return {
              suggestionId: kept.id,
              answer: await route(
                "POST",
                `suggestions/${kept.id}/accept`,
                { cookie: site.cookies.editor },
                { seenHash: shown.json["currentHash"] }
              ),
            };
          };
          const asked: [string, unknown][] = [
            ["ruled", { label: "new label", code: "new code" }],
            ["nested", { details: { label: "new label", code: "new code" } }],
            ["pluginPart", { label: "new label", code: "new code" }],
          ];
          for (const [field, value] of asked) {
            // A run for the field is refused before any model is asked.
            const sent = site.models.requests.length;
            const refusedRun = await run(
              "alt-suggestion",
              "kits",
              id,
              { user: site.ids.editor ?? "" },
              field
            );
            expect(refusedRun.code, field).toBe("FORBIDDEN");
            expect(site.models.requests.length, field).toBe(sent);
            const { suggestionId, answer } = await accept(field, value);
            expect(answer.status, JSON.stringify(answer.json)).toBe(403);
            expect(JSON.stringify(answer.json)).toContain(
              "AI can't fill this field yet, because some of its parts have their own edit rules. The suggestion is still open."
            );
            // Nothing of it saved, not even the part the editor may change,
            // and the suggestion still to decide.
            expect(
              JSON.stringify((await read("kits", id))[field] ?? null)
            ).not.toContain("new label");
            const left = (await rowsOf(id)).find(
              row => row.id === suggestionId
            );
            expect(left?.state).not.toBe("accepted");
            expect(left?.reviewerId).toBeNull();
          }
          // The control: a field group whose parts have no rules of their own.
          const { answer } = await accept("open", { label: "new label" });
          expect(answer.status, JSON.stringify(answer.json)).toBe(200);
          expect(
            ((await read("kits", id))["open"] as { label?: unknown })?.label
          ).toBe("new label");
        },
        SLOW
      );

      it(
        "refuses an accept whose save a hook turns back into the value the field already holds, the case a refused value can't be told from",
        async () => {
          const id = await entry("notes", "padded alt");
          const suggestions = await startedSuggestions();
          const { kept } = await keepSuggestion(
            suggestions.db,
            suggestions.dialect,
            {
              ...seedOf(id, "alt"),
              contentHash: hashOf("padded alt"),
              proposedValue: { value: "  padded alt  " },
            }
          );
          // The trimmed proposal lands exactly on the value the field held,
          // as a value the field rules refused is put back: judged refused,
          // failing closed, though it changed nothing.
          const refused = await route("POST", `suggestions/${kept.id}/accept`, {
            cookie: site.cookies.editor,
          });
          expect(refused.status, JSON.stringify(refused.json)).toBe(403);
          expect((await read("notes", id))["alt"]).toBe("padded alt");
          expect((await rowsOf(id))[0]).toMatchObject({
            state: "waiting",
            reviewerId: null,
          });
        },
        SLOW
      );

      it(
        "refuses an accept whose save a hook rewrote into a value the field's rule refuses, and saves nothing",
        async () => {
          const suggestions = await startedSuggestions();
          /** A note holding `screened`, and a suggestion of "allowed" for it. */
          const screenedNote = async () => {
            const made = await site.t.nextly.create({
              collection: "notes",
              overrideAccess: true,
              data: { title: "A heron", alt: "screen", screened: "old screen" },
            } as never);
            const id = String(
              (made as unknown as { item: { id: string | number } }).item.id
            );
            const { kept } = await keepSuggestion(
              suggestions.db,
              suggestions.dialect,
              {
                ...seedOf(id, "screened"),
                contentHash: hashOf("old screen"),
                proposedValue: { value: "allowed" },
              }
            );
            return { id, suggestionId: kept.id };
          };
          // "allowed" passes the rule before the save; the hook makes it
          // "blocked", which the save's own field rules refuse.
          const rewritten = await screenedNote();
          screenRewrite.armed = true;
          let refused: Answer;
          try {
            refused = await route(
              "POST",
              `suggestions/${rewritten.suggestionId}/accept`,
              { cookie: site.cookies.editor }
            );
          } finally {
            screenRewrite.armed = false;
          }
          expect(refused.status, JSON.stringify(refused.json)).toBe(403);
          expect((await read("notes", rewritten.id))["screened"]).toBe(
            "old screen"
          );
          expect((await rowsOf(rewritten.id))[0]).toMatchObject({
            state: "waiting",
            reviewerId: null,
          });
          // The control: the same proposal, with no hook rewriting it, is
          // accepted whole.
          const plain = await screenedNote();
          const accepted = await route(
            "POST",
            `suggestions/${plain.suggestionId}/accept`,
            { cookie: site.cookies.editor }
          );
          expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
          expect((await read("notes", plain.id))["screened"]).toBe("allowed");
        },
        SLOW
      );

      it(
        "refuses an accept whose group left out a child the rules keep, beside a sibling it did change",
        async () => {
          const suggestions = await startedSuggestions();
          const made = await site.t.nextly.create({
            collection: "notes",
            overrideAccess: true,
            data: {
              title: "A heron",
              alt: "meta",
              meta: { caption: "old", secret: "keep" },
            },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          // The secret is left out, a removal its rule refuses the editor;
          // the caption changes, as the editor may.
          const { kept } = await keepSuggestion(
            suggestions.db,
            suggestions.dialect,
            {
              ...seedOf(id, "meta"),
              contentHash: hashOf({ caption: "old", secret: "keep" }),
              proposedValue: { value: { caption: "new" } },
            }
          );
          rowSecretLockedFor.add(site.ids.editor ?? "");
          let refused: Answer;
          try {
            refused = await route("POST", `suggestions/${kept.id}/accept`, {
              cookie: site.cookies.editor,
            });
          } finally {
            rowSecretLockedFor.delete(site.ids.editor ?? "");
          }
          expect(refused.status, JSON.stringify(refused.json)).toBe(403);
          // Nothing of it saved, not even the change the editor may make.
          expect((await read("notes", id))["meta"]).toMatchObject({
            caption: "old",
            secret: "keep",
          });
        },
        SLOW
      );

      it(
        "refuses an accept clearing a JSON value a hook made refusable, the whole of it kept as it was",
        async () => {
          const suggestions = await startedSuggestions();
          /** A note holding settings, and a suggestion clearing them. */
          const settled = async () => {
            const made = await site.t.nextly.create({
              collection: "notes",
              overrideAccess: true,
              data: { title: "A heron", alt: "json", settings: { keep: "me" } },
            } as never);
            const id = String(
              (made as unknown as { item: { id: string | number } }).item.id
            );
            const { kept } = await keepSuggestion(
              suggestions.db,
              suggestions.dialect,
              {
                ...seedOf(id, "settings"),
                contentHash: hashOf({ keep: "me" }),
                proposedValue: { value: {} },
              }
            );
            return { id, suggestionId: kept.id };
          };
          // `{}` passes the rule before the save; the hook adds
          // `blocked: true`, which the save's own field rules refuse.
          const rewritten = await settled();
          settingsRewrite.armed = true;
          let refused: Answer;
          try {
            refused = await route(
              "POST",
              `suggestions/${rewritten.suggestionId}/accept`,
              { cookie: site.cookies.editor }
            );
          } finally {
            settingsRewrite.armed = false;
          }
          expect(refused.status, JSON.stringify(refused.json)).toBe(403);
          expect((await read("notes", rewritten.id))["settings"]).toEqual({
            keep: "me",
          });
          // The control: the same clearing, with no hook adding to it, is
          // accepted.
          const plain = await settled();
          const accepted = await route(
            "POST",
            `suggestions/${plain.suggestionId}/accept`,
            { cookie: site.cookies.editor }
          );
          expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
          expect((await read("notes", plain.id))["settings"]).toEqual({});
        },
        SLOW
      );

      it(
        "settles, as a list is read, only the lapsed claims its caller may see",
        async () => {
          const made = await site.t.nextly.create({
            collection: "pages",
            overrideAccess: true,
            data: { title: "A page", alt: "page alt" },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          await site.t.nextly.update({
            collection: "pages",
            id,
            locale: "fr",
            overrideAccess: true,
            data: { title: "Une page", alt: "texte", _overwrite: true },
          } as never);
          // A French suggestion from a run, claimed by an accept whose lease
          // lapsed.
          expect(
            await run(
              "alt-suggestion",
              "pages",
              id,
              { user: site.ids.owner ?? "" },
              "alt",
              "fr"
            )
          ).toEqual({ code: null, status: null });
          const french = (await rowsOf(id)).find(row => row.language === "fr");
          const frenchId = String(french?.id);
          const runId = String(french?.runId);
          await claimForAccept(site.suggestions().db, frenchId, {
            reviewerId: site.ids.owner ?? "",
            reviewedAt: new Date(Date.now() - ACCEPT_CLAIM_LEASE_MS - 60_000),
          });
          const claim = async () =>
            (await rowsOf(id)).find(row => row.id === frenchId);
          // The editor reads pages in English, never in French: their list
          // of the entry settles nothing of the French claim.
          const listed = await route(
            "GET",
            `suggestions?collection=pages&entry=${id}&all=true`,
            { cookie: site.cookies.editor }
          );
          expect(listed.status, JSON.stringify(listed.json)).toBe(200);
          expect(await claim()).toMatchObject({
            state: "accepting",
            reviewerId: site.ids.owner,
          });
          expect((await ledgerRow(runId))?.result).toBe("waiting");
          // The control: a list by one who may see it settles it.
          await route("GET", `suggestions?collection=pages&entry=${id}`, {
            cookie: site.cookies.owner,
          });
          expect(await claim()).toMatchObject({
            state: "waiting",
            reviewerId: null,
          });
        },
        SLOW
      );

      it(
        "removes, of the rows a restore found clashing, only those still open and holding the key they were read with",
        async () => {
          const suggestions = await startedSuggestions();
          const db = suggestions.db;
          const openId = await entry("notes", "still open");
          const open = await keepSuggestion(db, suggestions.dialect, {
            ...seedOf(openId, "alt"),
          });
          const decidedId = await entry("notes", "decided meanwhile");
          const decided = await keepSuggestion(db, suggestions.dialect, {
            ...seedOf(decidedId, "alt"),
          });
          // Read with their open keys; then the second is accepted.
          const read = [open.kept, decided.kept].map(row => ({
            id: row.id,
            openKey: String(row.openKey),
          }));
          const claim = await claimForAccept(db, decided.kept.id, {
            reviewerId: site.ids.editor ?? "",
            reviewedAt: new Date(),
          });
          expect(claim).not.toBeNull();
          if (claim !== null) {
            expect(await completeClaim(db, decided.kept.id, claim)).toBe(true);
          }
          const removed = await suggestionStore.removeStillOpenHolding(
            db,
            read
          );
          expect(removed).toEqual([open.kept.id]);
          expect(await rowsOf(openId)).toEqual([]);
          expect((await rowsOf(decidedId))[0]?.state).toBe("accepted");
        },
        SLOW
      );

      it(
        "settles the run of a newer suggestion a restored one replaces",
        async () => {
          const id = await entry("notes", "restored over");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const older = await openOne("notes", id);
          const kit = archiveTestKit(site.t);
          const backup = await kit.export({ kind: "backup" });
          const carried = JSON.parse(
            JSON.stringify(
              backup.parts.filter(
                part =>
                  part.plugin === AI_PLUGIN_NAME && part.name === "suggestions"
              )
            )
          ) as Parameters<typeof kit.importTables>[0];
          // A newer run's suggestion replaces the one backed up.
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const newer = await openOne("notes", id);
          expect(newer["id"]).not.toBe(older["id"]);
          const newerRun = (newer["attribution"] as { runId: string }).runId;
          expect((await ledgerRow(newerRun))?.result).toBe("waiting");
          // The restore brings the older one back, open, in its place: the
          // newer goes, and its run is settled with it.
          await kit.importTables(carried, { sameSite: true });
          expect((await openOne("notes", id))["id"]).toBe(older["id"]);
          expect((await rowsOf(id)).map(row => row.id)).not.toContain(
            newer["id"]
          );
          expect((await ledgerRow(newerRun))?.result).toBe("discarded");
        },
        SLOW
      );

      it(
        "settles nothing of a suggestion for a caller who may not read it: a lapsed claim stays claimed, a superseded one stays, and its run stays waiting",
        async () => {
          const id = await entry("articles", "unread alt");
          // A run's suggestion, claimed by an accept whose lease lapsed.
          await run("alt-suggestion", "articles", id, {
            user: site.ids.editor ?? "",
          });
          const claimed = await openOne("articles", id);
          const claimedId = String(claimed["id"]);
          const runId = (claimed["attribution"] as { runId: string }).runId;
          const db = site.suggestions().db;
          await claimForAccept(db, claimedId, {
            reviewerId: site.ids.editor ?? "",
            reviewedAt: new Date(Date.now() - ACCEPT_CLAIM_LEASE_MS - 60_000),
          });
          const asClaimed = async () =>
            (await rowsOf(id)).find(row => row.id === claimedId);
          const before = await asClaimed();
          expect(before).toMatchObject({
            state: "accepting",
            reviewerId: site.ids.editor,
          });
          // The reader may read notes, never articles: every route answers
          // the suggestion as missing, and settles nothing of it.
          const tryAll = async () => {
            for (const [method, path] of [
              ["GET", `suggestions/${claimedId}`],
              ["POST", `suggestions/${claimedId}/accept`],
              ["DELETE", `suggestions/${claimedId}`],
            ] as const) {
              const answer = await route(method, path, {
                cookie: site.cookies.reader,
              });
              expect(answer.status, `${method} ${path}`).toBe(404);
            }
          };
          await tryAll();
          expect(await asClaimed()).toMatchObject({
            state: "accepting",
            reviewerId: site.ids.editor,
          });
          expect((await ledgerRow(runId))?.result).toBe("waiting");
          // A newer suggestion takes the target: the lapsed claim's recovery
          // would remove it and discard its run, which a caller who may not
          // read it never sets going either.
          await keepSuggestion(db, site.suggestions().dialect, {
            ...seedOf(id, "alt"),
            collection: "articles",
          });
          await tryAll();
          expect(await asClaimed()).toMatchObject({
            state: "accepting",
            reviewerId: site.ids.editor,
          });
          expect((await ledgerRow(runId))?.result).toBe("waiting");
        },
        SLOW
      );

      it(
        "refuses an accept whose save the field's rule stripped, the rule closing after the check before it",
        async () => {
          const id = await entry("notes", "closing alt");
          const suggestions = await startedSuggestions();
          const { kept } = await keepSuggestion(
            suggestions.db,
            suggestions.dialect,
            {
              ...seedOf(id, "alt"),
              contentHash: hashOf("closing alt"),
              proposedValue: { value: "a new alt" },
            }
          );
          // The field's rule closes to the person once the accept has passed
          // its check before the save, as it claims the suggestion.
          const claim = suggestionStore.claimForAccept;
          const closing = vi
            .spyOn(suggestionStore, "claimForAccept")
            .mockImplementationOnce(async (db, claimed, set) => {
              altLockedFor.add(site.ids.editor ?? "");
              return claim(db, claimed, set);
            });
          let refused: Answer;
          try {
            refused = await route("POST", `suggestions/${kept.id}/accept`, {
              cookie: site.cookies.editor,
            });
          } finally {
            closing.mockRestore();
            altLockedFor.delete(site.ids.editor ?? "");
          }
          expect(refused.status, JSON.stringify(refused.json)).toBe(403);
          expect((await read("notes", id))["alt"]).toBe("closing alt");
          expect((await rowsOf(id))[0]).toMatchObject({
            state: "waiting",
            reviewerId: null,
          });
        },
        SLOW
      );

      it(
        "refuses a target naming a field in another case, before anything is sent",
        async () => {
          const id = await entry("notes", "case");
          const sent = site.models.requests.length;
          const refused = await run(
            "alt-suggestion",
            "notes",
            id,
            { user: site.ids.editor ?? "" },
            "ALT"
          );
          expect(refused.status).toBe(400);
          expect(site.models.requests.length).toBe(sent);
          expect(await rowsOf(id)).toHaveLength(0);
        },
        SLOW
      );

      it(
        "records an origin against its version's own language, none for a version of the shared part",
        async () => {
          const id = await entry("notes", "origin language");
          await recordVersionOrigin(site.suggestions(), {
            collection: "notes",
            entryId: id,
            // The result named the default language, as every result does;
            // the version it wrote holds no language's values.
            language: "en",
            via: "draft",
            attribution: {
              taskOwner: OWNER,
              taskName: "alt-draft",
              taskVersion: 2,
              provider: "stub",
              model: "small",
              personId: site.ids.editor ?? null,
              agentId: null,
              agentName: null,
              startedBy: "api",
              madeByKeyId: null,
              runId: null,
            },
            versions: [
              { versionNo: 7, locale: null },
              { versionNo: 8, locale: "fr" },
            ],
          });
          const origins = await aiOriginsOfEntry(
            site.suggestions().db,
            "notes",
            id,
            { page: 1, limit: 100 },
            [null, "fr"]
          );
          expect(
            origins.items
              .map(origin => [origin.versionNo, origin.language])
              .sort((a, b) => Number(a[0]) - Number(b[0]))
          ).toEqual([
            [7, null],
            [8, "fr"],
          ]);
        },
        SLOW
      );

      it(
        "keeps a French suggestion off every language until it's accepted, and its accept changes only French",
        async () => {
          const made = await site.t.nextly.create({
            collection: "brochures",
            overrideAccess: true,
            data: { title: "A heron", alt: "english alt", credit: "shared" },
          } as never);
          const id = String(
            (made as unknown as { item: { id: string | number } }).item.id
          );
          await site.t.nextly.update({
            collection: "brochures",
            id,
            locale: "fr",
            overrideAccess: true,
            data: { title: "Un héron", alt: "texte", _overwrite: true },
          } as never);
          /** The brochure as stored, in `locale`. */
          const storedIn = async (locale: string) =>
            (await site.t.nextly.findByID({
              collection: "brochures",
              id,
              locale,
              overrideAccess: true,
            } as never)) as unknown as Record<string, unknown>;
          const editor = { user: site.ids.editor ?? "" };

          // A French run for the field every language shares is refused
          // before a model is paid.
          const sent = site.models.requests.length;
          const shared = await run(
            "alt-suggestion",
            "brochures",
            id,
            editor,
            "credit",
            "fr"
          );
          expect(shared.status).toBe(400);
          expect(site.models.requests.length).toBe(sent);
          expect(await rowsOf(id)).toHaveLength(0);

          // A French suggestion changes nothing anywhere until it's accepted.
          await run("alt-suggestion", "brochures", id, editor, "alt", "fr");
          const french = await openOne("brochures", id);
          expect(french["language"]).toBe("fr");
          expect((await storedIn("fr"))["alt"]).toBe("texte");
          expect((await storedIn("en"))["alt"]).toBe("english alt");
          for (const locale of ["en", "fr"]) {
            expect((await storedIn(locale))["credit"]).toBe("shared");
          }

          // Accepted in French: French's value changes, and nothing else.
          const accepted = await route(
            "POST",
            `suggestions/${String(french["id"])}/accept`,
            { cookie: site.cookies.editor }
          );
          expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
          expect((await storedIn("fr"))["alt"]).toBe(ANSWER);
          expect((await storedIn("fr"))["title"]).toBe("Un héron");
          expect((await storedIn("en"))["alt"]).toBe("english alt");
          expect((await storedIn("en"))["title"]).toBe("A heron");
          for (const locale of ["en", "fr"]) {
            expect((await storedIn(locale))["credit"]).toBe("shared");
          }
        },
        SLOW
      );

      it(
        "discards a lapsed claim, not reopens it, once a newer suggestion holds its target",
        async () => {
          const db = site.suggestions().db;
          const table = db.table(suggestionsTable);
          const id = await entry("notes", "lapsed behind newer");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const claimed = await openOne("notes", id);
          const claimedRun = (claimed["attribution"] as { runId: string })
            .runId;
          await claimForAccept(db, String(claimed["id"]), {
            reviewerId: site.ids.editor ?? "",
            reviewedAt: new Date(),
          });
          // A live claim is not replaced: the next run's suggestion lands
          // beside it and takes the target.
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          expect(await rowsOf(id)).toHaveLength(2);
          await db
            .update(suggestionsTable, {
              reviewedAt: new Date(Date.now() - ACCEPT_CLAIM_LEASE_MS - 60_000),
            })
            .where(eq(table.id, String(claimed["id"])));

          const newer = await openOne("notes", id);
          expect(newer["id"]).not.toBe(claimed["id"]);
          expect((await rowsOf(id)).map(row => row.id)).toEqual([newer["id"]]);
          expect((await ledgerRow(claimedRun))?.result).toBe("discarded");
        },
        SLOW
      );

      it(
        "takes naming the default language and naming none as one target",
        async () => {
          const id = await entry("notes", "default");
          await run("alt-suggestion", "notes", id, {
            user: site.ids.editor ?? "",
          });
          const first = await openOne("notes", id);
          expect(first["language"]).toBe("en");
          await run(
            "alt-suggestion",
            "notes",
            id,
            { user: site.ids.editor ?? "" },
            "alt",
            "en"
          );
          const second = await openOne("notes", id);
          expect(second["id"]).not.toBe(first["id"]);
          expect(second["language"]).toBe("en");
          const runId = (first["attribution"] as { runId: string }).runId;
          expect((await ledgerRow(runId))?.result).toBe("discarded");
        },
        SLOW
      );

      it(
        "reviews the working draft: a pending edit to the field outdates the suggestion and must be seen before it is overwritten",
        async () => {
          const id = await entry("articles", "live alt");
          await run("alt-suggestion", "articles", id, {
            user: site.ids.editor ?? "",
          });
          const suggestion = await openOne("articles", id);
          const path = `suggestions/${String(suggestion["id"])}`;
          // A person's edit held as the published entry's working draft.
          await site.t.nextly.update({
            collection: "articles",
            id,
            overrideAccess: true,
            data: { alt: "a pending human edit", _overwrite: true },
          } as never);
          expect((await read("articles", id))["alt"]).toBe("live alt");

          const reviewed = await route("GET", path, {
            cookie: site.cookies.editor,
          });
          expect(reviewed.json).toMatchObject({
            state: "outdated",
            currentValue: "a pending human edit",
          });
          const unseen = await route("POST", `${path}/accept`, {
            cookie: site.cookies.editor,
          });
          expect(unseen.status).toBe(409);
          expect((await read("articles", id, true))["alt"]).toBe(
            "a pending human edit"
          );
          const seen = await route(
            "POST",
            `${path}/accept`,
            { cookie: site.cookies.editor },
            { seenHash: reviewed.json["currentHash"] }
          );
          expect(seen.status, JSON.stringify(seen.json)).toBe(200);
          expect((await read("articles", id, true))["alt"]).toBe(ANSWER);
        },
        SLOW
      );

      it(
        "restores a backup's open suggestion over the site's open one for the same target",
        async () => {
          const id = await entry("notes", "restored");
          const db = site.suggestions().db;
          const dialect = site.suggestions().dialect;
          const archived = await keepSuggestion(db, dialect, seedOf(id, "alt"));
          const kit = archiveTestKit(site.t);
          const backup = await kit.export({ kind: "backup" });
          const carried = JSON.parse(
            JSON.stringify(
              backup.parts.filter(
                part =>
                  part.plugin === AI_PLUGIN_NAME && part.name === "suggestions"
              )
            )
          ) as Parameters<typeof kit.importTables>[0];
          // The site moves on: its own open suggestion for the same target.
          const own = await keepSuggestion(db, dialect, seedOf(id, "alt"));
          await kit.importTables(carried, { sameSite: true });
          const open = (await rowsOf(id)).filter(
            row => row.state === "waiting"
          );
          expect(open.map(row => row.id)).toEqual([archived.kept.id]);
          expect((await rowsOf(id)).map(row => row.id)).not.toContain(
            own.kept.id
          );
        },
        SLOW
      );

      it(
        "removes open suggestions 30 days after they were made and accepted ones 13 months after they were accepted",
        async () => {
          const id = await entry("notes", "old");
          const db = site.suggestions().db;
          const now = new Date();
          const day = 24 * 60 * 60 * 1000;
          const seed = async (
            field: string,
            state: string,
            createdAt: Date,
            reviewedAt: Date | null = null
          ) => {
            const { kept } = await keepSuggestion(
              db,
              site.suggestions().dialect,
              {
                collection: "notes",
                entryId: id,
                field,
                language: null,
                proposedValue: { value: field },
                contentHash: hashOf("old"),
                taskOwner: OWNER,
                taskName: "alt-suggestion",
                taskVersion: 2,
                provider: "stub",
                model: "small",
                personId: null,
                agentId: null,
                agentName: null,
                startedBy: "api",
                madeByKeyId: null,
                runId: null,
              }
            );
            await db
              .update(suggestionsTable, {
                state,
                createdAt,
                reviewedAt,
              })
              .where(eq(db.table(suggestionsTable).id, kept.id));
          };
          const daysAgo = (days: number) =>
            new Date(now.getTime() - days * day);
          await seed("waiting29", "waiting", daysAgo(29));
          await seed("waiting31", "waiting", daysAgo(31));
          await seed("outdated29", "outdated", daysAgo(29));
          await seed("outdated31", "outdated", daysAgo(31));
          // Accepted about 12 months ago, and about 14.
          await seed("accepted12m", "accepted", daysAgo(380), daysAgo(365));
          await seed("accepted14m", "accepted", daysAgo(440), daysAgo(430));

          expect(
            await cleanUpSuggestions(
              site.suggestions(),
              now,
              new Date(Date.now() + 60_000),
              2
            )
          ).toBe("done");
          expect((await rowsOf(id)).map(row => row.field).sort()).toEqual([
            "accepted12m",
            "outdated29",
            "waiting29",
          ]);
        },
        SLOW
      );
    }
  );
}

/** A suggestion for `field` of the notes entry `entryId`, as the store keeps one. */
function seedOf(entryId: string, field: string) {
  return {
    collection: "notes",
    entryId,
    field,
    language: null,
    proposedValue: { value: field },
    contentHash: hashOf(null),
    taskOwner: OWNER,
    taskName: "alt-suggestion",
    taskVersion: 2,
    provider: "stub",
    model: "small",
    personId: null,
    agentId: null,
    agentName: null,
    startedBy: "api",
    madeByKeyId: null,
    runId: null,
  };
}

type Db = SuggestionSite["db"];

/**
 * `db`, with `between` run once just before its first delete (inside a
 * transaction, on the transaction): another request's write landing between
 * a read and the delete that follows it.
 */
function interleaved(
  db: Db,
  between: (tx: Pick<Db, "update" | "table">) => Promise<unknown>
): Db {
  let ran = false;
  const wrap = <T extends Pick<Db, "delete" | "update" | "table">>(
    handle: T
  ): T =>
    new Proxy(handle, {
      get(target, prop, receiver) {
        if (prop === "delete") {
          return (table: Parameters<Db["delete"]>[0]) => ({
            where: async (
              condition: Parameters<ReturnType<Db["delete"]>["where"]>[0]
            ) => {
              if (!ran) {
                ran = true;
                await between(target);
              }
              return target.delete(table).where(condition);
            },
          });
        }
        if (prop === "transaction") {
          return (work: (tx: unknown) => Promise<unknown>) =>
            db.transaction(tx => work(wrap(tx)));
        }
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return wrap(db);
}

/**
 * `db`, whose first select inside a transaction finds nothing: a writer that
 * read before another writer's row was committed.
 */
function staleOnce(db: Db): Db {
  let stale = true;
  const wrapTx = <T extends object>(tx: T): T =>
    new Proxy(tx, {
      get(target, prop, receiver) {
        if (prop === "select" && stale) {
          return () => ({
            where: () => ({
              all: () => {
                stale = false;
                return Promise.resolve([]);
              },
            }),
          });
        }
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === "transaction") {
        return (work: (tx: unknown) => Promise<unknown>) =>
          target.transaction(tx => work(wrapTx(tx)));
      }
      const value: unknown = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Each permission's id, by its slug. */
async function permissionIds(t: TestNextly, slugs: readonly string[]) {
  const all = (
    await t.nextly.permissions.find({ overrideAccess: true, limit: 1000 })
  ).items as { id: unknown; slug: string }[];
  return slugs.map(slug => {
    const found = all.find(permission => permission.slug === slug);
    if (found === undefined) throw new Error(`no permission ${slug}`);
    return String(found.id);
  });
}

/** A new role of exactly `slugs`, by its id. */
async function roleWith(t: TestNextly, slug: string, slugs: string[]) {
  const role = await t.nextly.roles.create({
    data: { name: slug, slug, permissionIds: await permissionIds(t, slugs) },
  } as never);
  return String((role as { item: { id: unknown } }).item.id);
}

/** A person holding the role `roleId`, by their id. */
async function personIn(
  t: TestNextly,
  name: string,
  email: string,
  roleId: string | null
) {
  const made = await t.nextly.users.create({
    email,
    password: "Password123!",
    data: { name, isActive: true },
  });
  const id = String((made.item as { id: string | number }).id);
  if (roleId !== null) {
    const assigned = await new ServiceContainer(
      t.adapter
    ).userRoles.assignRoleToUser(id, roleId);
    if (!assigned.success) throw new Error(assigned.message);
  }
  return id;
}

/** A session cookie for `userId`, as signing in makes one. */
async function sessionOf(
  userId: string,
  name: string,
  email: string,
  claims?: Record<string, unknown>
) {
  const token = await signAccessToken(
    buildClaims({
      userId,
      email,
      name,
      image: null,
      roleIds: [],
      sessionEpoch: 0,
      // Verified claims beside the identity, which a field's rule may read.
      ...(claims === undefined ? {} : { customFields: claims }),
    }),
    process.env.NEXTLY_SECRET ?? ""
  );
  return `nextly_session=${token}`;
}

/** The site, its model server, its people, their sessions and keys. */
async function startSite(dialect: TestDialect): Promise<Site> {
  vi.stubEnv("AI_STUB_KEY", "sk-stub-suggestions");
  const models = await startStubModelServer(ANSWER);
  let runtime: AIRuntime | undefined;
  const ai = aiPlugin(
    {
      providers: [
        {
          kind: "openai-compatible",
          id: "stub",
          baseURL: models.baseURL,
          apiKeyEnv: "AI_STUB_KEY",
        },
      ],
      roles: { fast: { provider: "stub", model: "small" } },
    },
    started => {
      runtime = started;
      return pipelineRunner(started, { site: pipelineSiteOf(started) });
    }
  );
  const t = await createTestNextly({
    ...(dialect === "sqlite" ? {} : { dialect }),
    localization: { locales: ["en", "fr"], defaultLocale: "en" },
    fieldGroups: [
      {
        // One of its fields no one may update.
        slug: "kit_ruled",
        fields: [
          { name: "label", type: "text" as const },
          {
            name: "code",
            type: "text" as const,
            access: { update: () => false },
          },
        ],
      },
      {
        // A group in it, one of whose fields no one may update.
        slug: "kit_nested",
        fields: [
          {
            name: "details",
            type: "group" as const,
            fields: [
              { name: "label", type: "text" as const },
              {
                name: "code",
                type: "text" as const,
                access: { update: () => false },
              },
            ],
          },
        ],
      },
      {
        // No rules of its own.
        slug: "kit_open",
        fields: [{ name: "label", type: "text" as const }],
      },
    ],
    collections: [
      {
        // Field groups whose parts have edit rules, and one whose parts don't.
        slug: "kits",
        fields: [
          { name: "title", type: "text" as const },
          { name: "alt", type: "text" as const },
          { name: "ruled", type: "component" as const, component: "kit_ruled" },
          {
            name: "nested",
            type: "component" as const,
            component: "kit_nested",
          },
          { name: "open", type: "component" as const, component: "kit_open" },
          {
            name: "pluginPart",
            type: "component" as const,
            component: "kit_plugin_ruled",
          },
        ],
      },
      {
        // Translated, and closed to a read in the default language.
        slug: "leaflets",
        localized: true,
        access: {
          read: ({ locale }: { locale?: string }) => locale !== "en",
        },
        fields: [
          { name: "title", type: "text" as const, localized: true },
          { name: "alt", type: "text" as const, localized: true },
        ],
      },
      {
        // Translated, with one value every language shares.
        slug: "brochures",
        localized: true,
        fields: [
          { name: "title", type: "text" as const, localized: true },
          { name: "alt", type: "text" as const, localized: true },
          { name: "credit", type: "text" as const, localized: false },
        ],
      },
      {
        // More fields than one page of a document's suggestions holds. Long
        // text, kept out of the row, so 105 of them fit MySQL's row size.
        slug: "wide",
        fields: Array.from({ length: 105 }, (_, index) => ({
          name: `f${String(index)}`,
          type: "textarea" as const,
        })),
      },
      {
        // Translated, read in every language and changed in French alone.
        slug: "folios",
        localized: true,
        access: {
          read: () => true,
          update: ({ locale }: { locale?: string }) => locale === "fr",
        },
        fields: [
          { name: "title", type: "text" as const, localized: true },
          { name: "alt", type: "text" as const, localized: true },
        ],
      },
      {
        // Translated, read and changed in French alone.
        slug: "dossiers",
        localized: true,
        access: {
          read: ({ locale }: { locale?: string }) => locale === "fr",
          update: ({ locale }: { locale?: string }) => locale === "fr",
        },
        fields: [
          { name: "title", type: "text" as const, localized: true },
          { name: "alt", type: "text" as const, localized: true },
        ],
      },
      {
        // Translated, and closed to a read in French.
        slug: "pages",
        localized: true,
        access: {
          read: ({ locale }: { locale?: string }) => locale !== "fr",
        },
        fields: [
          { name: "title", type: "text" as const, localized: true },
          { name: "alt", type: "text" as const, localized: true },
        ],
      },
      {
        slug: "articles",
        status: true,
        versions: { drafts: true },
        fields: [
          { name: "title", type: "text" as const },
          { name: "alt", type: "text" as const },
        ],
      },
      {
        // Drafts beside the published copy, and a read rule that answers a
        // row filter: its editors are shown the live row, never a draft.
        slug: "dispatches",
        status: true,
        versions: { drafts: true },
        access: {
          read: () => ({ title: { equals: "A heron" } }) as unknown as boolean,
        },
        fields: [
          { name: "title", type: "text" as const },
          { name: "alt", type: "text" as const },
        ],
      },
      {
        slug: "notes",
        hooks: {
          beforeChange: [
            async ({
              data,
              operation,
            }: {
              data?: Record<string, unknown>;
              operation?: string;
            }) => {
              if (operation === "update") {
                noteUpdates.count += 1;
                const during = noteSaving.during;
                noteSaving.during = undefined;
                if (during !== undefined) await during();
              }
              // Alt text is kept trimmed: a hook that changes the value a
              // save stores without refusing it.
              const alt = data?.["alt"];
              return typeof alt === "string"
                ? { ...data, alt: alt.trim() }
                : data;
            },
          ],
        },
        fields: [
          { name: "title", type: "text" as const },
          {
            name: "alt",
            type: "text" as const,
            access: {
              read: (args: { user?: unknown }) =>
                !altHiddenFrom.has(callerIdOf(args)),
              update: (args: { user?: unknown }) =>
                !altLockedFor.has(callerIdOf(args)),
            },
          },
          {
            // JSON, refused only for a value holding `blocked: true`.
            name: "settings",
            type: "json" as const,
            access: {
              update: ({ data }: { data?: Record<string, unknown> }) =>
                (data?.["settings"] as { blocked?: unknown } | undefined)
                  ?.blocked !== true,
            },
          },
          {
            // Refused only for the value "blocked", which a hook may write.
            name: "screened",
            type: "text" as const,
            access: {
              update: ({ data }: { data?: Record<string, unknown> }) =>
                data?.["screened"] !== "blocked",
            },
          },
          {
            name: "related",
            type: "relationship" as const,
            relationTo: "articles",
          },
          {
            // A list whose rows' secret is readable only on a public row.
            name: "rows",
            type: "repeater" as const,
            fields: [
              { name: "visibility", type: "text" as const },
              {
                name: "secret",
                type: "text" as const,
                access: {
                  read: ({ data }: { data?: Record<string, unknown> }) =>
                    data?.["visibility"] === "public",
                  update: (args: { user?: unknown }) =>
                    !rowSecretLockedFor.has(callerIdOf(args)),
                },
              },
            ],
          },
          {
            // A list whose rows hold a group, whose secret is readable only
            // where the group says it is public.
            name: "cards",
            type: "repeater" as const,
            fields: [
              {
                name: "meta",
                type: "group" as const,
                fields: [
                  { name: "visibility", type: "text" as const },
                  {
                    name: "secret",
                    type: "text" as const,
                    access: {
                      read: ({ data }: { data?: Record<string, unknown> }) =>
                        data?.["visibility"] === "public",
                    },
                  },
                ],
              },
            ],
          },
          {
            // A list whose rows hold a list of books, each book's secret
            // readable only where the book says it is public.
            name: "shelves",
            type: "repeater" as const,
            fields: [
              {
                name: "books",
                type: "repeater" as const,
                fields: [
                  { name: "visibility", type: "text" as const },
                  {
                    name: "secret",
                    type: "text" as const,
                    access: {
                      read: ({ data }: { data?: Record<string, unknown> }) =>
                        data?.["visibility"] === "public",
                    },
                  },
                ],
              },
            ],
          },
          {
            // JSON: one value, whatever properties it holds, read by whoever
            // may read the alt text.
            name: "data",
            type: "json" as const,
            access: {
              read: (args: { user?: unknown }) =>
                !altHiddenFrom.has(callerIdOf(args)),
            },
          },
          {
            name: "meta",
            type: "group" as const,
            fields: [
              { name: "caption", type: "text" as const },
              {
                name: "secret",
                type: "text" as const,
                access: {
                  read: (args: { user?: unknown }) =>
                    !secretHiddenFrom.has(callerIdOf(args)),
                  update: (args: { user?: unknown }) =>
                    !rowSecretLockedFor.has(callerIdOf(args)),
                },
              },
            ],
          },
          {
            // Read by every caller but one whose session's verified claims
            // say their plan is suspended.
            name: "memo",
            type: "text" as const,
            access: {
              read: (args: { req?: { user?: unknown } }) =>
                (args.req?.user as { plan?: unknown } | undefined)?.plan !==
                "suspended",
            },
          },
          {
            // Presentational only: no name, so its JSON field is stored
            // beside the entry's other fields.
            type: "group" as const,
            label: "Extras",
            fields: [{ name: "payload", type: "json" as const }],
          },
        ],
      },
    ],
    seedPublic: true,
    plugins: [
      definePlugin({
        name: OWNER,
        version: "1.0.0",
        nextly: ">=0.0.0",
        contributes: {
          // Contributed by the plugin alone, never in the site's own config:
          // one of its fields no one may update.
          fieldGroups: [
            {
              slug: "kit_plugin_ruled",
              fields: [
                { name: "label", type: "text" as const },
                {
                  name: "code",
                  type: "text" as const,
                  access: { update: () => false },
                },
              ],
            },
          ] as never,
          aiTasks: [
            task("alt-suggestion", "suggestion"),
            task("alt-draft", "draft"),
            // Reads nothing of the entry for its request.
            task("alt-blind", "suggestion", []),
          ],
        },
        init(ctx) {
          // Rewrites a note's `screened` field as "blocked" once armed, as a
          // save of it runs its `beforeUpdate` hooks: before its field rules.
          ctx.hooks.on("beforeUpdate", "notes", hook => {
            const data = (hook as { data?: Record<string, unknown> }).data;
            if (settingsRewrite.armed) {
              settingsRewrite.armed = false;
              const settings = data?.["settings"];
              return {
                ...data,
                settings: {
                  ...(typeof settings === "object" ? settings : {}),
                  blocked: true,
                },
              };
            }
            if (!screenRewrite.armed) return data;
            screenRewrite.armed = false;
            return { ...data, screened: "blocked" };
          });
        },
      }),
      ai,
    ],
  } as never);
  try {
    const ownerId = await personIn(t, "Owner", "owner@words.test", null);
    const editing = [
      "use-ai",
      "read-articles",
      "update-articles",
      "read-notes",
      "read-wide",
      "update-notes",
      "read-pages",
      "update-pages",
      "read-leaflets",
      "update-leaflets",
      "read-brochures",
      "update-brochures",
      "read-dispatches",
      "update-dispatches",
      "read-kits",
      "update-kits",
    ];
    const editorRole = await roleWith(t, "words_editor", editing);
    const fickleRole = await roleWith(t, "words_fickle", editing);
    const editorId = await personIn(
      t,
      "Edith Editor",
      "editor@words.test",
      editorRole
    );
    const fickleId = await personIn(
      t,
      "Fran Fickle",
      "fickle@words.test",
      fickleRole
    );
    const readerRole = await roleWith(t, "words_reader", ["read-notes"]);
    const readerId = await personIn(
      t,
      "Rita Reader",
      "reader@words.test",
      readerRole
    );
    // A translator: the French-only collection, whose rules let them read
    // and change it in French alone.
    const translatorRole = await roleWith(t, "words_translator", [
      "use-ai",
      "read-dossiers",
      "update-dossiers",
      "read-folios",
      "update-folios",
    ]);
    const translatorId = await personIn(
      t,
      "Tomas Translator",
      "translator@words.test",
      translatorRole
    );
    const keyOf = async (userId: string, name: string, roleId?: string) =>
      (
        await t.nextly.apiKeys.create({
          userId,
          name,
          ...(roleId === undefined
            ? { tokenType: "full-access" }
            : { tokenType: "role-based", roleId }),
          expiresIn: "unlimited",
        } as never)
      ).key;
    const keys = {
      owner: await keyOf(ownerId, "owner key"),
      editor: await keyOf(editorId, "editor key", editorRole),
      editorSecond: await keyOf(editorId, "editor key 2", editorRole),
    };
    const scopeOf = async (rawKey: string) => {
      const checked = await t.nextly.access.checkApiKey({ rawKey });
      if (!checked.valid || checked.actor === undefined) {
        throw new Error("the key did not check out");
      }
      return { actor: checked.actor, apiKeyId: String(checked.apiKeyId) };
    };
    return {
      t,
      models,
      runtime: () => {
        if (runtime === undefined) throw new Error("the plugin never started");
        return runtime;
      },
      suggestions: () => {
        const started =
          runtime === undefined ? undefined : suggestionsOf(runtime);
        if (started === undefined) throw new Error("the plugin never started");
        return started;
      },
      ids: {
        owner: ownerId,
        editor: editorId,
        fickle: fickleId,
        fickleRole,
        reader: readerId,
        translator: translatorId,
      },
      cookies: {
        owner: await sessionOf(ownerId, "Owner", "owner@words.test"),
        editor: await sessionOf(editorId, "Edith Editor", "editor@words.test"),
        fickle: await sessionOf(fickleId, "Fran Fickle", "fickle@words.test"),
        reader: await sessionOf(readerId, "Rita Reader", "reader@words.test"),
        readerSuspended: await sessionOf(
          readerId,
          "Rita Reader",
          "reader@words.test",
          { plan: "suspended" }
        ),
        translator: await sessionOf(
          translatorId,
          "Tomas Translator",
          "translator@words.test"
        ),
      },
      keys,
      scopes: { editor: await scopeOf(keys.editor) },
    };
  } catch (error) {
    await t.destroy().catch(() => undefined);
    await models.close();
    throw error;
  }
}

for (const dialect of ["sqlite", "postgresql", "mysql"] as const) {
  describeSuggestions(dialect);
}
