/**
 * Every act kept for a person, asked through REST with an API key an admin
 * marked as an agent's, on every configured dialect: each is refused, as it
 * is to an unmarked key, and each goes through for the key's maker in their
 * own session.
 *
 * The site's AI access is at Full, as it must be for an agent's key to be
 * let in at all (`agent-marked-keys` shows it refused at Off), so every
 * refusal below is the act's own.
 *
 * The key is made through the key route by a super-admin, and the route's
 * answer must name it an agent's before anything else runs, so the suite
 * fails where no mark exists. A super-admin's full-access key holds every
 * permission, so no refusal below can be a missing grant: each is about what
 * kind of caller asked. Each act's control is the same request in the maker's
 * session, which must go through, so a refusal cannot come from a request
 * that never reached the act's own check. Where it is cheap, the target is
 * read after the key's attempt to show nothing changed.
 *
 * The acts, and how each refuses a key:
 * - approving in a workflow (an approve step) and requesting changes (a
 *   request-changes step), through `POST /api/workflows/steps`: forbidden,
 *   "Only a signed-in person can approve or request changes.";
 * - making a preview link, through `POST /api/preview-links`: forbidden,
 *   "Only a signed-in person can manage preview links.";
 * - accepting a suggested translation, through
 *   `POST /api/collections/{slug}/entries/{id}/suggestions/{id}/accept`:
 *   forbidden, "Only a signed-in person can accept a suggestion.";
 * - marking a version as seen, through
 *   `PUT /api/collections/{slug}/entries/{id}/versions/{n}/seen`: forbidden,
 *   "Only a signed-in person can mark a version as seen.";
 * - publishing without review, through
 *   `POST /api/collections/{slug}/entries/{id}/publish` naming a reason: the
 *   publish gate refuses it as a validation error, its issue coded
 *   `WITHOUT_REVIEW_REFUSED` with "An API key may not publish without
 *   review.", rather than through the person-only refusal the others share.
 *
 * Answering an approval request is kept for a person too, and has no REST
 * route to ask it through, so it is not exercised here.
 *
 * What separates a correct implementation from a plausible broken one: a mark
 * that changes the key's auth method or scope away from an API key's, or that
 * lifts a person-only refusal for an agent's key, lets one of these acts
 * through with the marked key.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  account,
  makeSuperAdmin,
  minute,
} from "../../../../cli/__tests__/helpers/local-people";
import { defineCollection, text } from "../../../../config";
import {
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../../plugins/test-nextly";
import { createDynamicHandlers } from "../../../../routeHandler";
import type { CollectionsHandler } from "../../../../services/collections-handler";
import { consoleLogger } from "../../../../shared/types";
import { forgetAILock, recordAILock } from "../../../ai/ai-switch";
import { sessionCookie } from "../../../audit/__tests__/security-rows-fixture";
import { AI_ACCESS_META_KEY } from "../../../command-door/ai-access-level";
import { valueFingerprint } from "../../../i18n/provenance/value-fingerprint";
import { submitSuggestion } from "../../../i18n/pipeline/suggestions";
import { fieldUnit } from "../../../i18n/pipeline/unit-address";
import { MetaService } from "../../../meta/services/meta-service";
import { workflowDefinitionHash } from "../../../workflows/hash";
import {
  bootSteps,
  entry,
  partOf,
  seedState,
  stateOf,
  versionOf,
} from "../../../workflows/__tests__/helpers/step-harness";
import { editorial } from "../../../workflows/__tests__/helpers/step-workflows";

const SITE = "http://localhost";

/** The step harness's Pages, on the editorial workflow; stored under this file's prefix. */
const PAGES = "pages";
const HASH = workflowDefinitionHash(editorial);

/** Previewable at a path of its own, so a link to one of its entries can land. */
const PREVIEWED = "amkp-previewed";
/** Translated into Spanish, so a suggestion can be accepted. */
const PHRASES = "amkp-phrases";
/** Keeps a history, so a version can be marked as seen. */
const LOGGED = "amkp-logged";

const COLLECTIONS = [
  defineCollection({
    slug: PREVIEWED,
    dbName: "amkp_previewed",
    status: true,
    versions: { drafts: true },
    fields: [text({ name: "slug" }), text({ name: "title" })],
    admin: { preview: { url: doc => `/previewed/${String(doc.slug)}` } },
  }),
  defineCollection({
    slug: PHRASES,
    dbName: "amkp_phrases",
    localized: true,
    fields: [text({ name: "title", localized: true })],
  }),
  defineCollection({
    slug: LOGGED,
    dbName: "amkp_logged",
    versions: { drafts: false, maxPerDoc: false },
    fields: [text({ name: "title" })],
  }),
];

type Doc = Record<string, unknown>;

/** Who a REST call is made as: the maker's session, or a key in its header. */
type Caller = { session: string } | { key: string };

interface Answer {
  status: number;
  json: Doc;
}

/** The error of an answer, or an empty one for an answer that is not an error. */
function errorOf(answer: Answer): { code?: string; message?: string } {
  return (answer.json.error as { code?: string; message?: string }) ?? {};
}

/** A refusal of an act kept for a person, as REST answers it. */
function expectKeptForPerson(answer: Answer, doing: string): void {
  expect(answer.status, JSON.stringify(answer.json)).toBe(403);
  expect(errorOf(answer)).toMatchObject({
    code: "FORBIDDEN",
    message: `Only a signed-in person can ${doing}.`,
  });
}

/** One REST call through the route handler, as an app's `/api` route makes it. */
async function rest(
  caller: Caller,
  method: "GET" | "POST" | "PUT",
  path: string[],
  body?: Doc
): Promise<Answer> {
  const handlers = createDynamicHandlers();
  const credentials: Record<string, string> =
    "key" in caller
      ? { authorization: `Bearer ${caller.key}` }
      : { cookie: await sessionCookie(caller.session) };
  const request = new Request(`${SITE}/api/${path.join("/")}`, {
    method,
    headers: {
      ...credentials,
      origin: SITE,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const context = { params: Promise.resolve({ params: path }) };
  const response = await handlers[method](request, context);
  const text = await response.text();
  return {
    status: response.status,
    json: text === "" ? {} : (JSON.parse(text) as Doc),
  };
}

for (const dialect of getConfiguredTestDialects()) {
  describe(`acts kept for a person, asked with an agent's key through REST — ${dialect}`, () => {
    let t: TestNextly;
    /** The marked key, made by Ada, a super-admin. */
    let agentKey: string;
    const ADA: Caller = { session: "ada" };
    const agent = (): Caller => ({ key: agentKey });

    const app = (): TestNextly => t;
    const handler = () =>
      t.getService("collectionsHandler") as CollectionsHandler;

    /**
     * The step input a caller who just read the Page's shared part sends, with
     * the comment a request for changes needs.
     */
    async function seenPage(id: string, step: string): Promise<Doc> {
      return {
        document: { collection: PAGES, id },
        step,
        ...(step === "bounce"
          ? { comment: "The second claim needs a source." }
          : {}),
        parts: [null],
        seen: [
          {
            part: null,
            revision: (await stateOf(t, partOf(PAGES, id, null)))?.revision,
            version: await versionOf(t, PAGES, id, null),
          },
        ],
      };
    }

    /** A Page waiting in Legal check, moved there by someone other than Ada. */
    async function pageInLegal(): Promise<string> {
      const id = await entry(app(), PAGES);
      await seedState(app(), partOf(PAGES, id, null), "legal", {
        definitionHash: HASH,
      });
      return id;
    }

    const stageOf = async (id: string) =>
      (await stateOf(t, partOf(PAGES, id, null)))?.stage;

    beforeAll(async () => {
      t = await bootSteps(dialect, undefined, {
        tablePrefix: "amkp_",
        collections: COLLECTIONS,
      });
      // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing about it.
      expect(t.adapter.dialect).toBe(dialect);
      // AI access at Full, with no lock: an agent's key is shut out at Off
      // before any act is asked, so each refusal below is the act's own.
      recordAILock({ environment: {} });
      await new MetaService(t.adapter, consoleLogger).upsert(
        AI_ACCESS_META_KEY,
        {
          changeId: "person-acts-full",
          level: "full",
          changedAt: new Date().toISOString(),
          changedBy: null,
          via: "settings",
        }
      );
      await account(t, "ada", "Ada", minute(1));
      await makeSuperAdmin(t, "ada");
      // A preview link is built under the site's address.
      const settings = t.getService("generalSettingsService") as unknown as {
        updateSettings: (data: Doc) => Promise<unknown>;
      };
      await settings.updateSettings({ siteUrl: "https://site.example" });

      const made = await rest(ADA, "POST", ["api-keys"], {
        name: "agent key",
        tokenType: "full-access",
        // An agent's key always ends.
        expiresIn: "30d",
        forAgent: true,
      });
      expect(made.status, JSON.stringify(made.json)).toBe(201);
      const { item } = made.json as {
        item: { key: string; doc: { id: string; forAgent?: boolean } };
      };
      // The key is an agent's: without the mark every case below would only
      // repeat what an ordinary key's refusals already show.
      expect(item.doc.forAgent).toBe(true);
      const listed = await rest(ADA, "GET", ["api-keys"]);
      expect(listed.status).toBe(200);
      expect(
        (listed.json.items as { id: string; forAgent?: boolean }[]).find(
          key => key.id === item.doc.id
        )?.forAgent
      ).toBe(true);
      agentKey = item.key;
    }, 180_000);

    afterAll(async () => {
      await t?.destroy();
      forgetAILock();
    });

    it("refuses an agent's key an approval in a workflow, and leaves the part where it was; its maker approves", async () => {
      const id = await pageInLegal();

      const refused = await rest(
        agent(),
        "POST",
        ["workflows", "steps"],
        await seenPage(id, "clear")
      );
      expectKeptForPerson(refused, "approve or request changes");
      expect(await stageOf(id)).toBe("legal");

      // The control: the same step in Ada's session reaches the step and moves the part.
      const taken = await rest(
        ADA,
        "POST",
        ["workflows", "steps"],
        await seenPage(id, "clear")
      );
      expect(taken.status, JSON.stringify(taken.json)).toBe(200);
      expect(await stageOf(id)).toBe("cleared");
    });

    it("refuses an agent's key a request for changes in a workflow, and leaves the part where it was; its maker sends it back", async () => {
      const id = await pageInLegal();

      const refused = await rest(
        agent(),
        "POST",
        ["workflows", "steps"],
        await seenPage(id, "bounce")
      );
      expectKeptForPerson(refused, "approve or request changes");
      expect(await stageOf(id)).toBe("legal");

      const taken = await rest(
        ADA,
        "POST",
        ["workflows", "steps"],
        await seenPage(id, "bounce")
      );
      expect(taken.status, JSON.stringify(taken.json)).toBe(200);
      expect(await stageOf(id)).toBe("writing");
    });

    it("refuses an agent's key a publish without review, and nothing goes live; its maker publishes", async () => {
      const id = await entry(app(), PAGES);
      const publish = {
        locales: "all",
        _overwrite: true,
        withoutReview: { reason: "Embargo lifted early" },
      };
      const statusOf = async () =>
        (
          (await t.nextly.findByID({
            collection: PAGES as never,
            id,
            overrideAccess: true,
            status: "all",
          } as never)) as Doc | null
        )?.status;

      const refused = await rest(
        agent(),
        "POST",
        ["collections", PAGES, "entries", id, "publish"],
        publish
      );
      // The publish gate's own refusal of a key: one issue per part held back.
      expect(refused.status, JSON.stringify(refused.json)).toBe(400);
      const issues = (
        (errorOf(refused) as { data?: { errors?: Doc[] } }).data?.errors ?? []
      ).map(issue => [issue.code, issue.message]);
      expect(issues).toEqual([
        [
          "WITHOUT_REVIEW_REFUSED",
          "An API key may not publish without review.",
        ],
      ]);
      expect(await statusOf()).not.toBe("published");

      const published = await rest(
        ADA,
        "POST",
        ["collections", PAGES, "entries", id, "publish"],
        publish
      );
      expect(published.status, JSON.stringify(published.json)).toBe(200);
      expect(await statusOf()).toBe("published");
    });

    it("refuses an agent's key a preview link, and records none; its maker makes one", async () => {
      const created = await t.nextly.create({
        collection: PREVIEWED,
        data: { slug: "first", title: "First" },
      });
      const body = { collection: PREVIEWED, entryId: String(created.item.id) };
      const links = async () =>
        (await t.adapter.select<{ id: string }>("nextly_preview_links")).length;
      const before = await links();

      const refused = await rest(agent(), "POST", ["preview-links"], body);
      expectKeptForPerson(refused, "manage preview links");
      expect(await links()).toBe(before);

      const minted = await rest(ADA, "POST", ["preview-links"], body);
      expect(minted.status, JSON.stringify(minted.json)).toBe(200);
      expect(await links()).toBe(before + 1);
    });

    it("refuses an agent's key the acceptance of a suggested translation, and leaves the language as it was; its maker accepts it", async () => {
      const created = await t.nextly.create({
        collection: PHRASES,
        locale: "en",
        data: { title: "Hi" },
      } as never);
      const entryId = String(
        (created as unknown as { item: { id: string } }).item.id
      );
      const suggestionId = await submitSuggestion(
        { kind: "collection", slug: PHRASES, id: entryId },
        { overrideAccess: true },
        {
          locale: "es",
          address: fieldUnit("title"),
          value: "Buenas",
          origin: "machine",
          engine: "e1",
          sourceLocale: "en",
          sourceFingerprint: valueFingerprint("Hi"),
        }
      );
      const path = [
        "collections",
        PHRASES,
        "entries",
        entryId,
        "suggestions",
        suggestionId,
        "accept",
      ];
      const spanishTitle = async () => {
        const read = await handler().getEntry({
          collectionName: PHRASES,
          entryId,
          overrideAccess: true,
          locale: "es",
          fallbackLocale: false,
        });
        return (read.data as Doc | undefined)?.title ?? null;
      };

      const refused = await rest(agent(), "POST", path, { locale: "es" });
      expectKeptForPerson(refused, "accept a suggestion");
      expect(await spanishTitle()).toBeNull();

      const accepted = await rest(ADA, "POST", path, { locale: "es" });
      expect(accepted.status, JSON.stringify(accepted.json)).toBe(200);
      expect(await spanishTitle()).toBe("Buenas");
    });

    it("refuses an agent's key a version's seen mark, and records no mark; its maker marks it", async () => {
      const created = await handler().createEntry(
        { collectionName: LOGGED, overrideAccess: true },
        { title: "Logged" }
      );
      const entryId = String((created.data as { id: string }).id);
      const versions = (
        await t.adapter.select<{ entryId: string; versionNo: number }>(
          "nextly_versions"
        )
      ).filter(row => row.entryId === entryId);
      expect(versions).toHaveLength(1);
      const path = [
        "collections",
        LOGGED,
        "entries",
        entryId,
        "versions",
        String(versions[0].versionNo),
        "seen",
      ];
      const marks = async () =>
        (
          await t.adapter.select<{ entryId: string; userId: string }>(
            "nextly_version_views"
          )
        )
          .filter(row => row.entryId === entryId)
          .map(row => row.userId);

      const refused = await rest(agent(), "PUT", path);
      expectKeptForPerson(refused, "mark a version as seen");
      expect(await marks()).toEqual([]);

      const marked = await rest(ADA, "PUT", path);
      expect(marked.status, JSON.stringify(marked.json)).toBe(200);
      expect(await marks()).toEqual(["ada"]);
    });
  });
}
