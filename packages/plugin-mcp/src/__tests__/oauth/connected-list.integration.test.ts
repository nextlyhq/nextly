/**
 * The AI apps people connected, on core's list "Connected apps and devices",
 * through its own routes on every configured dialect: whose connections each
 * person is shown and may revoke, what a row says, that a revoked one is over
 * whatever its app does at the same moment, and that what can't be ended keeps
 * nothing else standing.
 */
import type {
  PluginConnectionSource,
  PluginContext,
} from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import type { InferRow } from "@nextlyhq/plugin-sdk/schema";
import { getConfiguredTestDialects } from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { connectionRecorder } from "../../connections/recorder";
import { connectedAppsSource } from "../../connections/source";
import type { NewConnection } from "../../oauth/sign-in/parts";
import { connections } from "../../schema/tables";

import {
  addedByHand,
  allow,
  anotherPerson,
  appAnswer,
  begin,
  bootSignIn,
  CLIENT_ID,
  connected,
  type Credential,
  endInstall,
  exchange,
  HOST,
  ISSUER,
  LOOPBACK,
  READ_POSTS,
  refresh,
  RESOURCE,
  type SignInInstall,
  siteOpens,
  standing,
} from "./sign-in-install";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SOURCE = "@nextlyhq/plugin-mcp:ai-apps";

type Json = Record<string, unknown>;
type Row = InferRow<typeof connections>;

/** The recorder's context, as a route has it. */
const routeOf = (install: SignInInstall) =>
  install.ctx as Parameters<typeof connectionRecorder.record>[0];

/** One request to core's list, as `credential` in the admin makes it. */
async function connectedList(
  install: SignInInstall,
  method: "GET" | "POST" | "DELETE",
  path: readonly string[],
  init: { credential?: Credential; search?: string; body?: unknown } = {}
): Promise<{ status: number; json: Json }> {
  const parts = ["ai-access", "connected", ...path.map(encodeURIComponent)];
  const search = init.search === undefined ? "" : `?${init.search}`;
  const answer = await install.handlers[method](
    new Request(`${ISSUER}/admin/api/${parts.join("/")}${search}`, {
      method,
      headers: {
        host: HOST,
        "content-type": "application/json",
        ...(init.credential ?? install.owner),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    }),
    { params: Promise.resolve({ params: parts }) }
  );
  const text = await answer.text();
  return {
    status: answer.status,
    json: text === "" ? {} : (JSON.parse(text) as Json),
  };
}

/** What `credential` is shown of the connected apps. */
async function shown(
  install: SignInInstall,
  init: { credential?: Credential; search?: string } = {}
): Promise<{ items: Json[]; total: number }> {
  const { status, json } = await connectedList(install, "GET", [SOURCE], init);
  expect(status, JSON.stringify(json)).toBe(200);
  const { total } = json.meta as { total: number };
  return { items: json.items as Json[], total };
}

/** Revoke the connection `id` on the list. */
const revoke = (install: SignInInstall, id: string, credential?: Credential) =>
  connectedList(install, "DELETE", [SOURCE, id], { credential });

/** Every recorded connection, in the order they were recorded. */
async function rowsOf(install: SignInInstall): Promise<Row[]> {
  const rows = await install.ctx.db.select(connections).all();
  return rows.sort((a, b) => a.id - b.id);
}

/** A connection to record straight, with `changes` made. */
const connectionOf = (
  install: SignInInstall,
  connectionId: string,
  changes: Partial<NewConnection> = {}
): NewConnection => ({
  connectionId,
  userId: install.ownerId,
  app: {
    clientId: CLIENT_ID,
    name: "Chat Helper",
    host: "chat.example.net",
    detailsHash: "a".repeat(64),
  },
  ceiling: READ_POSTS,
  resource: RESOURCE,
  onThisComputer: false,
  ...changes,
});

/** Record a connection straight, picked up unless it says otherwise. */
async function record(
  install: SignInInstall,
  id: string,
  changes: Partial<NewConnection> = {},
  pickedUp = true
): Promise<void> {
  const ctx = routeOf(install);
  await connectionRecorder.record(ctx, connectionOf(install, id, changes));
  if (!pickedUp) return;
  const now = Date.now();
  await connectionRecorder.renewed(ctx, id, {
    passEndsAt: new Date(now + 90 * DAY),
    unusedEndsAt: new Date(now + 30 * DAY),
  });
}

/** The source itself, asked as core asks it. */
const sourceOf = (install: SignInInstall): PluginConnectionSource =>
  connectedAppsSource({
    parts: { recorder: install.recorder },
    allowedHosts: [HOST],
    address: () => null,
  } as unknown as Parameters<typeof connectedAppsSource>[0]);

const ids = (items: readonly Json[]) => items.map(item => item.id);

describe.each(getConfiguredTestDialects())(
  "the AI apps on the list of what is connected (%s)",
  dialect => {
    afterEach(async () => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      await endInstall();
    });

    it("says what each connection is: the app, its host, what it may do and since when", async () => {
      const install = await bootSignIn(dialect);
      const before = Date.now();
      const { refreshToken } = await connected(install, {
        level: "draft",
        collections: ["posts", "pages"],
      });
      const [made = ""] = install.recorder.connections.keys();
      const { items, total } = await shown(install);
      expect(total).toBe(1);
      expect(items).toEqual([
        {
          id: made,
          kind: "app",
          source: SOURCE,
          person: {
            id: install.ownerId,
            name: expect.toSatisfy(
              (name: unknown) => name === null || typeof name === "string"
            ),
            you: true,
          },
          name: "Chat Helper",
          address: "chat.example.net",
          may: { level: "draft", collections: ["posts", "pages"] },
          madeAt: expect.any(String),
          lastUsedAt: expect.any(String),
          endsAt: expect.any(String),
          canEnd: true,
        },
      ]);
      const [item] = items;
      const ends = Date.parse(String(item?.endsAt));
      expect(Math.abs(ends - before - 90 * DAY)).toBeLessThan(MINUTE);

      // Its last use is its last renewal.
      const start = Date.parse(String(item?.lastUsedAt));
      vi.useFakeTimers({ toFake: ["Date"], now: start + 5 * MINUTE });
      expect((await refresh(install, refreshToken)).status).toBe(200);
      const [renewed] = (await shown(install)).items;
      expect(Date.parse(String(renewed?.lastUsedAt))).toBe(start + 5 * MINUTE);
    });

    it("has no address for an app added by hand, whose name nobody published", async () => {
      const install = await bootSignIn(dialect);
      const { clientId } = await addedByHand(install);
      await record(install, "by-hand", {
        app: { clientId, name: "Desk", host: null, detailsHash: null },
      });
      expect((await shown(install)).items).toMatchObject([
        { name: "Desk", address: null },
      ]);
    });

    it("shows one allowed and not picked up yet until its code is over, and none that ended", async () => {
      const install = await bootSignIn(dialect);
      const ctx = routeOf(install);
      const start = Math.floor(Date.now() / 1000) * 1000;
      vi.useFakeTimers({ toFake: ["Date"], now: start });
      await record(install, "waiting", {}, false);
      await record(install, "stands");
      await record(install, "ended");
      await connectionRecorder.ended(ctx, "ended", "blocked");
      await connectionRecorder.record(ctx, connectionOf(install, "unused"));
      await connectionRecorder.renewed(ctx, "unused", {
        passEndsAt: new Date(start + 90 * DAY),
        unusedEndsAt: new Date(start + MINUTE),
      });
      const { items } = await shown(install);
      expect(ids(items)).toEqual(["unused", "stands", "waiting"]);
      expect(items[2]).toMatchObject({
        lastUsedAt: null,
        endsAt: new Date(start + 10 * MINUTE).toISOString(),
      });

      vi.setSystemTime(start + 11 * MINUTE);
      expect(ids((await shown(install)).items)).toEqual(["stands"]);
      expect((await revoke(install, "waiting")).status).toBe(404);
    });

    it("pages and counts them in the database, newest first", async () => {
      const install = await bootSignIn(dialect);
      for (const id of ["one", "two", "three"]) await record(install, id);
      const first = await shown(install, { search: "limit=2" });
      expect([ids(first.items), first.total]).toEqual([["three", "two"], 3]);
      const second = await shown(install, { search: "limit=2&page=2" });
      expect([ids(second.items), second.total]).toEqual([["one"], 3]);
    });

    it("shows no collection of a record that can't be read, rather than all of them", async () => {
      const install = await bootSignIn(dialect);
      await record(install, "one");
      for (const changes of [
        { collections: null },
        { collections: "posts" },
        { level: "publish" },
      ]) {
        const { db } = install.ctx;
        await db
          .update(connections, {
            level: "draft",
            collections: '["posts"]',
            ...changes,
          })
          .where(eq(db.table(connections).connectionId, "one"));
        const [item] = (await shown(install)).items;
        expect(item?.may, JSON.stringify(changes)).toEqual({
          level: "read",
          collections: [],
        });
      }
    });

    it("shows and ends for one person their own alone, and for who manages AI access everybody's", async () => {
      const install = await bootSignIn(dialect);
      const second = await anotherPerson(install);
      const { credential } = second;
      await record(install, "the-owners");
      await record(install, "theirs", { userId: second.id });

      expect(ids((await shown(install)).items)).toEqual([
        "theirs",
        "the-owners",
      ]);
      const own = await shown(install, { credential });
      expect([ids(own.items), own.total]).toEqual([["theirs"], 1]);

      // Told as an id that never was, so nobody learns whose it is.
      const others = await revoke(install, "the-owners", credential);
      const none = await revoke(install, "never-made", credential);
      expect([others.status, none.status]).toEqual([404, 404]);
      const said = ({ json }: { json: Json }) => {
        const { requestId: _own, ...error } = json.error as Json;
        return error;
      };
      expect(said(others)).toEqual(said(none));
      expect((await rowsOf(install)).map(row => row.endedAt)).toEqual([
        null,
        null,
      ]);

      expect((await revoke(install, "theirs", credential)).status).toBe(200);
      expect((await revoke(install, "the-owners")).status).toBe(200);
      expect(await rowsOf(install)).toMatchObject([
        { endedAt: expect.any(Date), endedBecause: "revoked" },
        { endedAt: expect.any(Date), endedBecause: "revoked" },
      ]);
    });

    it("ends the pass and every renewal of it at once", async () => {
      const install = await bootSignIn(dialect);
      const { accessToken, refreshToken } = await connected(install);
      const other = await connected(install);
      const [made = ""] = install.recorder.connections.keys();
      expect((await revoke(install, made)).status).toBe(200);
      expect(await standing(install, accessToken)).toBe("revoked");
      expect(await refresh(install, refreshToken)).toMatchObject({
        status: 400,
        json: { error: "invalid_grant" },
      });
      // The person's other connection to the same app stands.
      expect(await standing(install, other.accessToken)).toBe("stands");
      expect((await revoke(install, made)).status).toBe(404);
    });

    it("leaves the person's other apps, and other people's, at work", async () => {
      const install = await bootSignIn(dialect);
      const second = await anotherPerson(install);
      const revoked = await connected(install);
      const [made = ""] = install.recorder.connections.keys();
      const theirs = await connected(install, undefined, second.credential);
      // Another app of the same person's, which returns to their computer.
      const { clientId } = await addedByHand(install);
      const app = { client_id: clientId, redirect_uri: LOOPBACK };
      const { code = "" } = appAnswer(
        await allow(install, await begin(install, app))
      );
      const desk = await exchange(install, code, app);
      expect(desk.status, JSON.stringify(desk.json)).toBe(200);

      expect((await revoke(install, made)).status).toBe(200);

      expect(await standing(install, revoked.accessToken)).toBe("revoked");
      expect(await standing(install, theirs.accessToken)).toBe("stands");
      expect(await standing(install, String(desk.json.access_token))).toBe(
        "stands"
      );
      const goesOn = [
        await refresh(install, theirs.refreshToken),
        await refresh(install, String(desk.json.refresh_token), {
          client_id: clientId,
        }),
      ];
      for (const { status, json } of goesOn) {
        expect(status, JSON.stringify(json)).toBe(200);
        expect(await standing(install, String(json.access_token))).toBe(
          "stands"
        );
      }
      expect((await shown(install)).items.map(({ name }) => name)).toEqual([
        "Desk",
        "Chat Helper",
      ]);
    });

    it("can be revoked while AI access is Off, and stays out once it is on again", async () => {
      const install = await bootSignIn(dialect);
      const revoked = await connected(install);
      const kept = await connected(install);
      const [made = ""] = install.recorder.connections.keys();
      await siteOpens(install, "drafts", "off");

      // Nobody is let in, and what is connected is still listed.
      for (const { accessToken, refreshToken } of [revoked, kept]) {
        expect(await standing(install, accessToken)).toBe("ai-access-off");
        expect((await refresh(install, refreshToken)).json).not.toHaveProperty(
          "access_token"
        );
      }
      expect((await shown(install)).total).toBe(2);
      expect((await revoke(install, made)).status).toBe(200);
      expect((await shown(install)).total).toBe(1);

      await siteOpens(install, "off", "drafts");
      expect(await standing(install, revoked.accessToken)).toBe("revoked");
      expect((await refresh(install, revoked.refreshToken)).status).toBe(400);
      expect(await standing(install, kept.accessToken)).toBe("stands");
      expect((await refresh(install, kept.refreshToken)).status).toBe(200);
    });

    it("gives no tokens for a code of a connection revoked before it was picked up", async () => {
      const install = await bootSignIn(dialect);
      const { code } = appAnswer(await allow(install, await begin(install)));
      const [made = ""] = install.recorder.connections.keys();
      expect((await revoke(install, made)).status).toBe(200);
      const answer = await exchange(install, code ?? "");
      expect(answer.status).toBe(400);
      expect(answer.json).not.toHaveProperty("access_token");
    });

    it("wins over a renewal at the same moment, whichever is first", async () => {
      const install = await bootSignIn(dialect);
      const { accessToken, refreshToken } = await connected(install);
      const [made = ""] = install.recorder.connections.keys();
      // Core has renewed the pass, and the record isn't asked yet.
      const { renewed } = install.recorder;
      vi.spyOn(install.recorder, "renewed").mockImplementationOnce(
        async (ctx, connectionId, ends) => {
          expect((await revoke(install, made)).status).toBe(200);
          return renewed(ctx, connectionId, ends);
        }
      );
      const answer = await refresh(install, refreshToken);
      expect(answer).toMatchObject({
        status: 400,
        json: { error: "invalid_grant" },
      });
      expect(answer.json).not.toHaveProperty("access_token");
      expect(await standing(install, accessToken)).not.toBe("stands");

      // Renewed a moment before: what the app was just given is over too.
      const next = await connected(install);
      const given = await refresh(install, next.refreshToken);
      expect(given.status).toBe(200);
      const last = [...install.recorder.connections.keys()].at(-1) ?? "";
      expect((await revoke(install, last)).status).toBe(200);
      expect(await standing(install, String(given.json.access_token))).toBe(
        "revoked"
      );
      expect(
        (await refresh(install, String(given.json.refresh_token))).status
      ).toBe(400);
    });

    it("is over on the record though core can't end the pass, and its next renewal gets nothing", async () => {
      const install = await bootSignIn(dialect);
      const { accessToken, refreshToken } = await connected(install);
      const [made = ""] = install.recorder.connections.keys();
      const { aiAppPasses } = install.ctx.auth;
      install.ctx.auth.aiAppPasses = {
        ...install.passes,
        end: async () => {
          throw new Error("the database went away");
        },
      };
      expect((await revoke(install, made)).status).toBe(200);
      install.ctx.auth.aiAppPasses = aiAppPasses;
      expect(await standing(install, accessToken)).toBe("ended");
      expect((await refresh(install, refreshToken)).status).toBe(400);
    });

    it("lets one of two ends at the same moment answer for a connection", async () => {
      const install = await bootSignIn(dialect);
      await record(install, "one");
      const ask = {
        ids: ["one"],
        by: { userId: install.ownerId },
        signal: new AbortController().signal,
      };
      const source = sourceOf(install);
      const answers = await Promise.all([
        source.end(install.ctx, ask),
        source.end(install.ctx, ask),
      ]);
      expect(answers.flatMap(({ ended }) => ended)).toEqual(["one"]);
    });

    it("ends the others when one can't be marked, and marks no more once nobody waits", async () => {
      const install = await bootSignIn(dialect);
      for (const id of ["one", "two", "three"]) await record(install, id);
      const waiting = new AbortController();
      const ask = {
        ids: ["one", "two", "three"],
        by: { userId: install.ownerId },
        signal: waiting.signal,
      };
      const source = sourceOf(install);
      const ended = vi.spyOn(install.recorder, "ended");
      ended.mockRejectedValueOnce(new Error("the database went away"));
      ended.mockImplementationOnce(async (ctx: PluginContext, id, because) => {
        waiting.abort();
        return connectionRecorder.ended(ctx, id, because);
      });
      expect(await source.end(install.ctx, ask)).toEqual({ ended: ["two"] });
      expect((await rowsOf(install)).map(row => row.endedBecause)).toEqual([
        null,
        "revoked",
        null,
      ]);
    });

    it("answers which of the ids asked for stand, exactly as they are spelled", async () => {
      const install = await bootSignIn(dialect);
      const second = await anotherPerson(install);
      await record(install, "one");
      await record(install, "two", { userId: second.id });
      const { signal } = new AbortController();
      const source = sourceOf(install);
      const ask = (person: string | null, asked?: string[]) =>
        source.standing(install.ctx, {
          person,
          ...(asked === undefined ? {} : { ids: asked }),
          limit: 10,
          signal,
        });
      const [one, two] = [
        { id: "one", person: install.ownerId, kind: "app" },
        { id: "two", person: second.id, kind: "app" },
      ];
      expect(await ask(null)).toEqual({ rows: [two, one], total: 2 });
      expect(await ask(second.id)).toEqual({ rows: [two], total: 1 });
      expect(await ask(second.id, ["one", "two"])).toEqual({
        rows: [two],
        total: 1,
      });
      expect(await ask(null, ["ONE", "two"])).toEqual({
        rows: [two],
        total: 1,
      });
      expect(await ask(null, [])).toEqual({ rows: [], total: 0 });
    });

    it("goes with 'revoke all', which says how many AI apps it ends", async () => {
      const install = await bootSignIn(dialect);
      const second = await anotherPerson(install);
      const { accessToken } = await connected(install);
      const theirs = await connected(install, undefined, second.credential);
      const asked = await connectedList(install, "GET", ["ending"]);
      expect(asked.status, JSON.stringify(asked.json)).toBe(200);
      expect(asked.json).toMatchObject({
        of: "everybody",
        ends: [{ source: SOURCE, kind: "app", count: 2 }],
        people: 2,
      });
      const done = await connectedList(install, "POST", ["end-all"], {
        body: { of: "everybody", version: asked.json.version },
      });
      expect(done.status, JSON.stringify(done.json)).toBe(200);
      expect(String(done.json.message)).toContain("Revoked: 2 AI apps.");
      expect(await standing(install, accessToken)).toBe("revoked");
      expect(await standing(install, theirs.accessToken)).toBe("revoked");
      expect((await shown(install)).total).toBe(0);
    });
  }
);
