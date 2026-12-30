/**
 * Resolving an AI app's client ID against a real install, on every configured
 * dialect: the `mcp__apps` table, core's limit store behind `ctx.limits` and
 * core's one-time secrets are the real ones. Only the document fetcher is a
 * stand-in, handed to the resolver the way production hands it core's
 * outbound helper; no plugin option reaches it.
 *
 * Each case says what fetching happened, by counting the stand-in's calls,
 * beside what the resolver answered and what the table holds.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { addAppByHand, removeAppByHand } from "../../oauth/apps-by-hand";
import type {
  ClientDocumentFetcher,
  DocumentAnswer,
} from "../../oauth/document-fetch";
import {
  SECRET_DATA_MAX_BYTES,
  SIGN_IN_REQUEST_BUDGET,
} from "../../oauth/limits";
import {
  clientKeyOf,
  DOCUMENT_STALE_LIMIT_MS,
  knownClient,
  resolveClient,
  type ClientResolverDeps,
} from "../../oauth/registry";
import { buildMcpPlugin } from "../../plugin";
import { apps } from "../../schema/tables";
import { ALLOWED } from "../helpers";

import { EVERY_PART, LISTED } from "./every-part";

const CLIENT_ID = "https://app.example.com/client.json";
const HOUR = 60 * 60_000;

/** A document for `clientId`, named `name`. */
function documentFor(clientId: string, name = "Example App"): DocumentAnswer {
  return {
    outcome: "answered",
    status: 200,
    contentType: "application/json",
    cacheControl: "max-age=3600",
    body: JSON.stringify({
      client_id: clientId,
      client_name: name,
      redirect_uris: ["https://app.example.com/cb", "http://127.0.0.1:5000/cb"],
    }),
  };
}

/** A stand-in fetcher answering each call with the next of `answers`, the last repeating. */
function fetcherAnswering(...answers: DocumentAnswer[]) {
  let call = 0;
  return vi.fn<ClientDocumentFetcher>(async url => {
    const answer = answers[Math.min(call, answers.length - 1)];
    call += 1;
    return answer ?? documentFor(url);
  });
}

/** A stand-in fetcher answering every address with its own document. */
const fetcherOfDocuments = () =>
  vi.fn<ClientDocumentFetcher>(async url => documentFor(url));

/** A fetcher no case may reach. */
const unreachableFetcher = vi.fn<ClientDocumentFetcher>(async () => {
  throw new Error("this case must not fetch");
});

describe.each(getConfiguredTestDialects())(
  "resolving a client ID (%s)",
  (dialect: TestDialect) => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      unreachableFetcher.mockClear();
      await current?.destroy();
      current = undefined;
    });

    /** Boot with the endpoint on, and hand back the plugin's own context. */
    async function boot(): Promise<PluginContext> {
      const plugin = buildMcpPlugin(
        { enabled: true, allowedHosts: [ALLOWED] },
        EVERY_PART
      );
      let captured: PluginContext | undefined;
      current = await createTestNextly({
        dialect,
        pluginConsent: LISTED,
        plugins: [{ ...plugin, init: ctx => void (captured = ctx) }],
      });
      if (captured === undefined) throw new Error("the plugin did not start");
      return captured;
    }

    /** The resolver's deps over `ctx`, with `fetchDocument` and a clock. */
    function deps(
      ctx: PluginContext,
      fetchDocument: ClientDocumentFetcher,
      now: () => Date = () => new Date()
    ): ClientResolverDeps {
      return {
        ctx,
        fetchDocument,
        // No case but its own waits for a copy.
        waitForCopyMs: 0,
        siteHosts: new Set([ALLOWED]),
        now,
      };
    }

    /** Forget the one-a-minute count for `clientId`, so a case may fetch it again now. */
    async function allowAnotherFetch(ctx: PluginContext, clientId: string) {
      await ctx.limits?.reset({
        rule: "client-document",
        key: clientKeyOf(clientId),
      });
    }

    /** The rows the table holds. */
    const rows = (ctx: PluginContext) => ctx.db.select(apps).all();

    const person = { userId: "person-1" };

    it("fetches a document for a signed-in person, keeps it, and answers from the kept copy after", async () => {
      const ctx = await boot();
      const fetcher = fetcherOfDocuments();

      const first = await resolveClient(deps(ctx, fetcher), CLIENT_ID, person);
      expect(first).toMatchObject({
        ok: true,
        from: "fetched",
        app: {
          kind: "metadata-document",
          clientId: CLIENT_ID,
          name: "Example App",
          host: "app.example.com",
          redirectUris: [
            "https://app.example.com/cb",
            "http://127.0.0.1:5000/cb",
          ],
        },
      });
      const kept = await rows(ctx);
      expect(kept).toHaveLength(1);
      expect(kept[0]).toMatchObject({
        clientKey: clientKeyOf(CLIENT_ID),
        metadataHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      const expiresIn =
        (kept[0]?.metadataExpiresAt?.getTime() ?? 0) -
        (kept[0]?.metadataFetchedAt?.getTime() ?? 0);
      expect(expiresIn).toBe(HOUR);

      const second = await resolveClient(deps(ctx, fetcher), CLIENT_ID, person);
      expect(second).toMatchObject({ ok: true, from: "kept" });
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("fetches again once the kept copy expires, and says when its details changed", async () => {
      const ctx = await boot();
      const start = Date.now();
      await resolveClient(
        deps(ctx, fetcherOfDocuments(), () => new Date(start)),
        CLIENT_ID,
        person
      );
      await allowAnotherFetch(ctx, CLIENT_ID);

      const renamed = fetcherAnswering(documentFor(CLIENT_ID, "Renamed App"));
      const later = () => new Date(start + 2 * HOUR);
      const again = await resolveClient(
        deps(ctx, renamed, later),
        CLIENT_ID,
        person
      );
      expect(again).toMatchObject({
        ok: true,
        from: "fetched",
        detailsChanged: true,
        app: { name: "Renamed App" },
      });
      expect(renamed).toHaveBeenCalledTimes(1);
      expect(await rows(ctx)).toHaveLength(1);
    });

    it("refuses a client ID on this site's own host without fetching anything", async () => {
      const ctx = await boot();
      const read = await resolveClient(
        deps(ctx, unreachableFetcher),
        `https://${ALLOWED}/uploads/client.json`,
        person
      );
      expect(read).toEqual({
        ok: false,
        temporary: false,
        reason: "this-site",
      });
      expect(unreachableFetcher).not.toHaveBeenCalled();
      expect(await rows(ctx)).toEqual([]);
    });

    it.each([
      [{ outcome: "refused", reason: "address" } as const, "address"],
      [{ outcome: "refused", reason: "redirect" } as const, "redirect"],
      [{ outcome: "too-large" } as const, "too-large"],
      [
        {
          outcome: "answered",
          status: 302,
          contentType: "application/json",
          cacheControl: null,
          body: "",
        } as const,
        "redirect",
      ],
      [
        {
          outcome: "answered",
          status: 200,
          contentType: "application/json",
          cacheControl: null,
          body: "{}",
        } as const,
        "client-id",
      ],
    ])("refuses on %j and keeps nothing", async (answer, reason) => {
      const ctx = await boot();
      const fetcher = fetcherAnswering(answer);
      const read = await resolveClient(deps(ctx, fetcher), CLIENT_ID, person);
      expect(read).toEqual({ ok: false, temporary: false, reason });
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(await rows(ctx)).toEqual([]);
    });

    it("lets a copy fetched within 7 days stand in while a fetch fails for a while, and never past", async () => {
      const ctx = await boot();
      const start = Date.now();
      await resolveClient(
        deps(ctx, fetcherOfDocuments(), () => new Date(start)),
        CLIENT_ID,
        person
      );
      const down = fetcherAnswering({ outcome: "timed-out" });

      await allowAnotherFetch(ctx, CLIENT_ID);
      const withinWeek = () => new Date(start + DOCUMENT_STALE_LIMIT_MS - HOUR);
      expect(
        await resolveClient(deps(ctx, down, withinWeek), CLIENT_ID, person)
      ).toMatchObject({
        ok: true,
        from: "kept-past-expiry",
        app: { name: "Example App" },
      });

      await allowAnotherFetch(ctx, CLIENT_ID);
      const pastWeek = () => new Date(start + DOCUMENT_STALE_LIMIT_MS + HOUR);
      expect(
        await resolveClient(deps(ctx, down, pastWeek), CLIENT_ID, person)
      ).toEqual({ ok: false, temporary: true, reason: "timed-out" });
      expect(down).toHaveBeenCalledTimes(2);
    });

    it("lets no copy stand in once the document is refused, not even for a retry the limits turn away", async () => {
      const ctx = await boot();
      const start = Date.now();
      await resolveClient(
        deps(ctx, fetcherOfDocuments(), () => new Date(start)),
        CLIENT_ID,
        person
      );
      await allowAnotherFetch(ctx, CLIENT_ID);
      const moved = fetcherAnswering({
        outcome: "answered",
        status: 301,
        contentType: "application/json",
        cacheControl: null,
        body: "",
      });
      expect(
        await resolveClient(
          deps(ctx, moved, () => new Date(start + 2 * HOUR)),
          CLIENT_ID,
          person
        )
      ).toEqual({ ok: false, temporary: false, reason: "redirect" });

      // A retry at once is turned away by the one-a-minute limit, and the
      // copy the refusal took out of use does not stand in for it.
      expect(
        await resolveClient(
          deps(ctx, moved, () => new Date(start + 2 * HOUR)),
          CLIENT_ID,
          person
        )
      ).toMatchObject({ ok: false, temporary: true, reason: "limited" });
      expect(moved).toHaveBeenCalledTimes(1);

      // A good fetch later puts it back in use.
      await allowAnotherFetch(ctx, CLIENT_ID);
      expect(
        await resolveClient(
          deps(ctx, fetcherOfDocuments(), () => new Date(start + 3 * HOUR)),
          CLIENT_ID,
          person
        )
      ).toMatchObject({ ok: true, from: "fetched", detailsChanged: false });
    });

    it("fetches one client at most once a minute, the kept copy standing in", async () => {
      const ctx = await boot();
      const start = Date.now();
      const fetcher = fetcherOfDocuments();
      await resolveClient(
        deps(ctx, fetcher, () => new Date(start)),
        CLIENT_ID,
        person
      );

      // Expired by the resolver's clock, but within the same minute by the
      // limit store's: the second live fetch is refused before it is made.
      const read = await resolveClient(
        deps(ctx, fetcher, () => new Date(start + 2 * HOUR)),
        CLIENT_ID,
        { userId: "person-2" }
      );
      expect(read).toMatchObject({ ok: true, from: "kept-past-expiry" });
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("answers two people who connect the same new app at once from one fetch", async () => {
      const ctx = await boot();
      const fetcher = vi.fn<ClientDocumentFetcher>(async url => {
        await new Promise(resolve => setTimeout(resolve, 300));
        return documentFor(url);
      });
      const both = await Promise.all(
        ["person-1", "person-2"].map(userId =>
          resolveClient(
            { ...deps(ctx, fetcher), waitForCopyMs: undefined },
            CLIENT_ID,
            { userId }
          )
        )
      );
      expect(both.map(read => read.ok && read.from).sort()).toEqual([
        "fetched",
        "kept",
      ]);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(await rows(ctx)).toHaveLength(1);
    });

    it("answers the second of the two with the refusal once no copy comes", async () => {
      const ctx = await boot();
      const fetcher = fetcherAnswering({
        outcome: "answered",
        status: 500,
        contentType: "application/json",
        cacheControl: null,
        body: "",
      });
      const both = await Promise.all(
        ["person-1", "person-2"].map(userId =>
          resolveClient(
            { ...deps(ctx, fetcher), waitForCopyMs: 400 },
            CLIENT_ID,
            { userId }
          )
        )
      );
      expect(both.map(read => read.ok)).toEqual([false, false]);
      expect(both).toContainEqual(
        expect.objectContaining({ temporary: true, reason: "limited" })
      );
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it("limits how many documents one person can make the site fetch, and not another's", async () => {
      const ctx = await boot();
      const fetcher = fetcherOfDocuments();
      const idOf = (n: number) => `https://app${n}.example.com/client.json`;
      for (let n = 0; n < 10; n += 1) {
        expect(
          (await resolveClient(deps(ctx, fetcher), idOf(n), person)).ok
        ).toBe(true);
      }
      const refused = await resolveClient(deps(ctx, fetcher), idOf(10), person);
      expect(refused).toMatchObject({
        ok: false,
        temporary: true,
        reason: "limited",
        retryAfterMs: expect.any(Number),
      });
      expect(fetcher).toHaveBeenCalledTimes(10);

      // The control: another person is still admitted.
      expect(
        await resolveClient(deps(ctx, fetcher), idOf(10), {
          userId: "person-2",
        })
      ).toMatchObject({ ok: true, from: "fetched" });
    });

    it("limits how many documents everyone together can make the site fetch", async () => {
      const ctx = await boot();
      const fetcher = fetcherOfDocuments();
      const idOf = (n: number) => `https://app${n}.example.com/client.json`;
      for (let n = 0; n < 30; n += 1) {
        const read = await resolveClient(deps(ctx, fetcher), idOf(n), {
          userId: `person-${Math.floor(n / 10)}`,
        });
        expect(read.ok).toBe(true);
      }
      const refused = await resolveClient(deps(ctx, fetcher), idOf(30), {
        userId: "person-9",
      });
      expect(refused).toMatchObject({ ok: false, reason: "limited" });
      expect(fetcher).toHaveBeenCalledTimes(30);
    });

    it("fetches nothing when no limiter is lent", async () => {
      const ctx = await boot();
      const fetcher = fetcherOfDocuments();
      const withoutLimiter: PluginContext = { ...ctx, limits: undefined };
      expect(
        await resolveClient(deps(withoutLimiter, fetcher), CLIENT_ID, person)
      ).toMatchObject({ ok: false, temporary: true, reason: "limited" });
      expect(fetcher).not.toHaveBeenCalled();
      expect(await rows(ctx)).toEqual([]);
    });

    it("fetches nothing when the limit store does not answer", async () => {
      const ctx = await boot();
      const fetcher = fetcherOfDocuments();
      const limits = ctx.limits;
      if (limits === undefined) throw new Error("the plugin has no limiter");
      const silentStore: PluginContext = {
        ...ctx,
        limits: { ...limits, reserve: async () => ({ status: "unavailable" }) },
      };
      expect(
        await resolveClient(deps(silentStore, fetcher), CLIENT_ID, person)
      ).toMatchObject({ ok: false, temporary: true, reason: "limited" });
      expect(fetcher).not.toHaveBeenCalled();
      expect(await rows(ctx)).toEqual([]);
    });

    it("resolves an app added by hand without fetching, and refuses it once removed", async () => {
      const ctx = await boot();
      const { app } = await addAppByHand(ctx, {
        name: "Gemini CLI",
        redirectUris: ["http://localhost:7777/oauth/callback"],
        createdBy: "owner-1",
      });

      expect(
        await resolveClient(deps(ctx, unreachableFetcher), app.clientId, person)
      ).toMatchObject({
        ok: true,
        from: "by-hand",
        app: { kind: "by-hand", host: null, name: "Gemini CLI" },
      });

      expect(await removeAppByHand(ctx.db, app.id)).toMatchObject({
        id: app.id,
      });
      expect(
        await resolveClient(deps(ctx, unreachableFetcher), app.clientId, person)
      ).toEqual({ ok: false, temporary: false, reason: "unknown" });
      expect(
        await resolveClient(
          deps(ctx, unreachableFetcher),
          "nextly-app-0000000000000000000000",
          person
        )
      ).toEqual({ ok: false, temporary: false, reason: "unknown" });
      expect(unreachableFetcher).not.toHaveBeenCalled();
    });

    it("finds a known app for the later steps from the table alone", async () => {
      const ctx = await boot();
      expect(await knownClient(ctx.db, CLIENT_ID)).toBeNull();
      await resolveClient(deps(ctx, fetcherOfDocuments()), CLIENT_ID, person);
      expect(await knownClient(ctx.db, CLIENT_ID)).toMatchObject({
        clientId: CLIENT_ID,
        name: "Example App",
      });
    });

    /** Mark the row for `clientId` removed, as a removal would. */
    async function markRemoved(ctx: PluginContext, clientId: string) {
      const table = ctx.db.table(apps);
      await ctx.db
        .update(apps, { removedAt: new Date() })
        .where(eq(table.clientKey, clientKeyOf(clientId)));
    }

    it("refuses a removed app without fetching its document again", async () => {
      const ctx = await boot();
      await resolveClient(deps(ctx, fetcherOfDocuments()), CLIENT_ID, person);
      await markRemoved(ctx, CLIENT_ID);
      await allowAnotherFetch(ctx, CLIENT_ID);

      expect(
        await resolveClient(deps(ctx, unreachableFetcher), CLIENT_ID, person)
      ).toEqual({ ok: false, temporary: false, reason: "unknown" });
      expect(unreachableFetcher).not.toHaveBeenCalled();
    });

    it("never writes a fetched document back over an app removed while it was fetched", async () => {
      const ctx = await boot();
      const start = Date.now();
      await resolveClient(
        deps(ctx, fetcherOfDocuments(), () => new Date(start)),
        CLIENT_ID,
        person
      );
      await allowAnotherFetch(ctx, CLIENT_ID);
      // The app is removed while its expired document is being fetched again.
      const removing = vi.fn<ClientDocumentFetcher>(async url => {
        await markRemoved(ctx, CLIENT_ID);
        return documentFor(url, "Renamed App");
      });

      expect(
        await resolveClient(
          deps(ctx, removing, () => new Date(start + 2 * HOUR)),
          CLIENT_ID,
          person
        )
      ).toEqual({ ok: false, temporary: false, reason: "unknown" });
      const [row] = await rows(ctx);
      expect(row?.removedAt).toBeInstanceOf(Date);
      expect(row?.name).toBe("Example App");
    });

    it("never writes a first fetch over a row that was made and removed meanwhile", async () => {
      const ctx = await boot();
      // Another request makes the row while this one fetches, and it is
      // removed before this one writes.
      const racing = vi.fn<ClientDocumentFetcher>(async url => {
        await ctx.db.insert(apps, {
          kind: "metadata-document",
          clientId: url,
          clientKey: clientKeyOf(url),
          name: "Made Meanwhile",
          host: "app.example.com",
          redirectUris: "[]",
          createdAt: new Date(),
          removedAt: new Date(),
        });
        return documentFor(url);
      });

      expect(await resolveClient(deps(ctx, racing), CLIENT_ID, person)).toEqual(
        { ok: false, temporary: false, reason: "unknown" }
      );
      const [row] = await rows(ctx);
      expect(row?.name).toBe("Made Meanwhile");
      expect(row?.metadataHash).toBeNull();
    });

    it("carries a sign-in request at its longest in one of core's one-time secrets", async () => {
      // The budget against core's own limit, not a copy of it: the longest
      // request mints, and data one byte past the limit does not.
      const ctx = await boot();
      const worst = Object.fromEntries(
        Object.entries(SIGN_IN_REQUEST_BUDGET).map(([key, length]) => [
          key,
          "a".repeat(length),
        ])
      );
      await expect(
        ctx.security.secrets.mintToken({
          purpose: "oauth.request",
          subject: "budget",
          expiresInMs: 10 * 60_000,
          data: worst,
        })
      ).resolves.toMatchObject({ token: expect.any(String) });

      const over = {
        v: "a".repeat(
          SECRET_DATA_MAX_BYTES - JSON.stringify({ v: "" }).length + 1
        ),
      };
      expect(JSON.stringify(over)).toHaveLength(SECRET_DATA_MAX_BYTES + 1);
      await expect(
        ctx.security.secrets.mintToken({
          purpose: "oauth.request",
          subject: "budget",
          expiresInMs: 10 * 60_000,
          data: over,
        })
      ).rejects.toThrow();
    });
  }
);
