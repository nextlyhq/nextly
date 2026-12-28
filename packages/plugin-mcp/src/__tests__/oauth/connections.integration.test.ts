/**
 * The record of connections, on every configured dialect: what a sign-in
 * writes, which connections it counts as standing, the one order they have,
 * and what ends with an app, with a person's account and with a new sign-in.
 */
import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";
import type { InferRow } from "@nextlyhq/plugin-sdk/schema";
import { getConfiguredTestDialects } from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { connectionRecorder } from "../../connections/recorder";
import type { NewConnection } from "../../oauth/sign-in/parts";
import { connections } from "../../schema/tables";

import {
  allow,
  anotherPerson,
  appAnswer,
  begin,
  bootSignIn,
  call,
  CLIENT_ID,
  codeOf,
  connected,
  endInstall,
  exchange,
  LOOPBACK,
  look,
  refresh,
  RESOURCE,
  standing,
  type SignInInstall,
} from "./sign-in-install";

const DAY = 24 * 60 * 60_000;

/** A connection's row in `mcp__connections`. */
type Row = InferRow<typeof connections>;

/** Every recorded connection, in the order they were recorded. */
async function rowsOf(install: SignInInstall): Promise<Row[]> {
  const rows = await install.ctx.db.select(connections).all();
  return rows.sort((a, b) => a.id - b.id);
}

/** The recorder's own context, as a route has it. */
const routeOf = (install: SignInInstall) => install.ctx as PluginRouteContext;

/** A connection to record straight, with `changes` made. */
function connectionOf(
  install: SignInInstall,
  connectionId: string,
  changes: { userId?: string; clientId?: string } = {}
): NewConnection {
  return {
    connectionId,
    userId: changes.userId ?? install.ownerId,
    app: {
      clientId: changes.clientId ?? CLIENT_ID,
      name: "Chat Helper",
      host: "chat.example.net",
      detailsHash: "a".repeat(64),
    },
    ceiling: { level: "read" },
    resource: RESOURCE,
  };
}

/** Record connections straight, one after the other. */
async function record(
  install: SignInInstall,
  ...made: NewConnection[]
): Promise<void> {
  for (const connection of made) {
    await connectionRecorder.record(routeOf(install), connection);
  }
}

describe.each(getConfiguredTestDialects())(
  "the record of connections (%s)",
  dialect => {
    afterEach(async () => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      await endInstall();
    });

    it("holds what the person was shown and chose, and when the app picked it up", async () => {
      const install = await bootSignIn(dialect);
      const handle = await begin(install);
      const { details } = (await look(install, handle)).json;
      const { code } = appAnswer(
        await allow(install, handle, {
          level: "draft",
          collections: ["posts", "pages"],
        })
      );
      const [allowed] = await rowsOf(install);
      expect(allowed).toMatchObject({
        userId: install.ownerId,
        clientId: CLIENT_ID,
        appName: "Chat Helper",
        appHost: "chat.example.net",
        detailsHash: details,
        level: "draft",
        collections: '["posts","pages"]',
        resource: RESOURCE,
        pickedUpAt: null,
        endsAt: null,
        endedAt: null,
      });

      const before = Date.now();
      const tokens = await exchange(install, code ?? "");
      expect(tokens.status).toBe(200);
      const [picked] = await rowsOf(install);
      expect(picked?.pickedUpAt).toBeInstanceOf(Date);
      // Core's own end of the pass, 90 days on; a second for the rounding.
      const end = picked?.endsAt?.getTime() ?? 0;
      expect(Math.abs(end - before - 90 * DAY)).toBeLessThan(60_000);
    });

    it("says null for everything the person can read", async () => {
      const install = await bootSignIn(dialect);
      await connected(install, { level: "read" });
      expect(await rowsOf(install)).toMatchObject([
        { level: "read", collections: null },
      ]);
    });

    it("gives the app its tokens when the pick-up can't be noted, and notes it at the next renewal", async () => {
      const install = await bootSignIn(dialect);
      vi.spyOn(install.recorder, "pickedUp").mockRejectedValueOnce(
        new Error("the database went away")
      );
      const { refreshToken } = await connected(install);
      expect(await rowsOf(install)).toMatchObject([{ pickedUpAt: null }]);

      expect((await refresh(install, refreshToken)).status).toBe(200);
      const [noted] = await rowsOf(install);
      expect(noted?.pickedUpAt).toBeInstanceOf(Date);
      expect(noted?.endsAt).toBeInstanceOf(Date);
    });

    it("keeps when a connection was first picked up", async () => {
      const install = await bootSignIn(dialect);
      await record(install, connectionOf(install, "one"));
      const ctx = routeOf(install);
      const start = Date.now();
      vi.useFakeTimers({ toFake: ["Date"], now: start });
      await connectionRecorder.pickedUp(ctx, "one", new Date(start + DAY));
      const [first] = await rowsOf(install);
      vi.setSystemTime(start + 10_000);
      await connectionRecorder.pickedUp(ctx, "one", new Date(start + DAY));
      expect(await rowsOf(install)).toEqual([first]);
    });

    it("connecting again marks the connection it replaces as ended, and nobody else's", async () => {
      const install = await bootSignIn(dialect);
      const second = await anotherPerson(install);
      await connected(install);
      const theirs = await connected(install, undefined, second.credential);
      await connected(install);
      expect(
        (await rowsOf(install)).map(row => [row.userId, row.endedAt !== null])
      ).toEqual([
        [install.ownerId, true],
        [second.id, false],
        [install.ownerId, false],
      ]);
      expect(await standing(install, theirs.accessToken)).toBe("stands");
    });

    it("leaves a connection standing whose pass couldn't be ended", async () => {
      const install = await bootSignIn(dialect);
      await connected(install);
      const { auth } = install.ctx;
      auth.aiAppPasses = {
        ...install.passes,
        end: async () => {
          throw new Error("the database went away");
        },
      };
      expect((await allow(install, await begin(install))).status).toBe(500);
      // The first still stands, and so does the new one, which couldn't be
      // taken back either: whoever lists connections sees both.
      expect(await rowsOf(install)).toMatchObject([
        { endedAt: null },
        { endedAt: null },
      ]);
    });

    it("has one order for connections recorded in one second, whoever asks", async () => {
      const install = await bootSignIn(dialect);
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      // Neither their ids nor their times tell which came first.
      await record(
        install,
        connectionOf(install, "c"),
        connectionOf(install, "a"),
        connectionOf(install, "b")
      );
      const ctx = routeOf(install);
      expect(await connectionRecorder.othersOf(ctx, "c")).toEqual({
        earlier: [],
        later: true,
      });
      expect(await connectionRecorder.othersOf(ctx, "a")).toEqual({
        earlier: ["c"],
        later: true,
      });
      const last = await connectionRecorder.othersOf(ctx, "b");
      expect([...(last?.earlier ?? [])].sort()).toEqual(["a", "c"]);
      expect(last?.later).toBe(false);
    });

    it("counts only the same person's connections to the same app, letter for letter", async () => {
      const install = await bootSignIn(dialect);
      const { id: userId } = await anotherPerson(install);
      const clientId = CLIENT_ID.replace("client.json", "Client.json");
      await record(
        install,
        connectionOf(install, "another person's", { userId }),
        connectionOf(install, "another app's", { clientId }),
        connectionOf(install, "own")
      );
      const ctx = routeOf(install);
      expect(await connectionRecorder.othersOf(ctx, "own")).toEqual({
        earlier: [],
        later: false,
      });
      expect(
        [...(await connectionRecorder.connectionsOf(ctx, CLIENT_ID))].sort()
      ).toEqual(["another person's", "own"]);
      expect(await connectionRecorder.connectionsOf(ctx, clientId)).toEqual([
        "another app's",
      ]);
    });

    it("counts no connection that was ended, or whose time is over", async () => {
      const install = await bootSignIn(dialect);
      await record(
        install,
        connectionOf(install, "ended"),
        connectionOf(install, "over"),
        connectionOf(install, "standing"),
        connectionOf(install, "own")
      );
      const ctx = routeOf(install);
      const now = Date.now();
      await connectionRecorder.ended(ctx, "ended");
      await connectionRecorder.pickedUp(ctx, "over", new Date(now - DAY));
      await connectionRecorder.pickedUp(ctx, "standing", new Date(now + DAY));
      expect(await connectionRecorder.othersOf(ctx, "own")).toEqual({
        earlier: ["standing"],
        later: false,
      });
      expect(
        [...(await connectionRecorder.connectionsOf(ctx, CLIENT_ID))].sort()
      ).toEqual(["own", "standing"]);
    });

    it("lets one of two sign-ins at the same moment stand: the one recorded last", async () => {
      const install = await bootSignIn(dialect);
      const handles = [await begin(install), await begin(install)];
      await look(install, handles[0] ?? "");
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
      // Neither looks at the other connections before both passes are made.
      let bothLook = () => {};
      const both = new Promise<void>(resolve => (bothLook = resolve));
      let looking = 0;
      vi.spyOn(install.recorder, "othersOf").mockImplementation(
        async (ctx, connectionId) => {
          looking += 1;
          if (looking === 2) bothLook();
          await both;
          return connectionRecorder.othersOf(ctx, connectionId);
        }
      );
      const answers = await Promise.all(
        handles.map(handle => allow(install, handle))
      );
      const recorded = [...install.recorder.connections.keys()];
      expect(answers.map(answer => answer.status).sort()).toEqual([200, 410]);
      expect(install.recorder.discarded).toHaveLength(1);
      expect(await rowsOf(install)).toMatchObject([
        { connectionId: recorded[0], endedAt: null },
      ]);
      const [given] = answers.filter(answer => answer.status === 200);
      const { code } = appAnswer(given ?? answers[0]!);
      expect((await exchange(install, code ?? "")).status).toBe(200);
    });

    it("goes with the person's account, and everyone else's stays", async () => {
      const install = await bootSignIn(dialect);
      const second = await anotherPerson(install);
      const own = await connected(install);
      const theirs = await connected(install, undefined, second.credential);
      expect(await rowsOf(install)).toHaveLength(2);

      await install.ctx.services.users.delete(second.id, { as: "system" });
      expect(await rowsOf(install)).toMatchObject([
        { userId: install.ownerId },
      ]);
      expect(await standing(install, theirs.accessToken)).not.toBe("stands");
      expect(await standing(install, own.accessToken)).toBe("stands");
    });

    it.each(["ended", "discard"] as const)(
      "gives the app no code for a connection no longer on record as standing: %s while its pass was made",
      async over => {
        const install = await bootSignIn(dialect);
        const { auth } = install.ctx;
        let code = "";
        auth.aiAppPasses = {
          ...install.passes,
          beginConsent: async (request, input) => {
            // Whoever ends it now finds no pass to end.
            await install.passes.end({ connectionId: input.connectionId });
            await connectionRecorder[over](
              routeOf(install),
              input.connectionId
            );
            const consent = await install.passes.beginConsent(request, input);
            if (consent.ok) code = consent.grantCode;
            return consent;
          },
        };
        const answer = await allow(install, await begin(install));
        expect(answer.status).toBe(410);
        expect(codeOf(answer)).toBe("MCP_SIGN_IN_EXPIRED");
        expect(code).not.toBe("");
        expect((await exchange(install, code)).status).toBe(400);
      }
    );

    it("ends with an app removed by hand, for everyone who connected it", async () => {
      const install = await bootSignIn(dialect);
      const second = await anotherPerson(install);
      const added = await call(install, "POST", "/apps", {
        credential: install.owner,
        type: "application/json",
        body: JSON.stringify({ name: "Desk", redirectUris: [LOOPBACK] }),
      });
      const { item } = (await added.json()) as {
        item: { id: string; clientId: string };
      };
      const app = { client_id: item.clientId, redirect_uri: LOOPBACK };
      const tokens: string[] = [];
      for (const credential of [install.owner, second.credential]) {
        const { code } = appAnswer(
          await allow(
            install,
            await begin(install, app, credential),
            undefined,
            credential
          )
        );
        const given = await exchange(install, code ?? "", app);
        tokens.push(String(given.json.access_token));
      }
      const other = await connected(install);

      const removed = await call(install, "DELETE", `/apps/${item.id}`, {
        credential: install.owner,
      });
      expect(removed.status).toBe(200);
      for (const token of tokens) {
        expect(await standing(install, token)).toBe("revoked");
      }
      expect(await standing(install, other.accessToken)).toBe("stands");
      expect(
        (await rowsOf(install)).map(row => [row.clientId, row.endedAt !== null])
      ).toEqual([
        [item.clientId, true],
        [item.clientId, true],
        [CLIENT_ID, false],
      ]);
    });
  }
);
