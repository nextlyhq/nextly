/**
 * The record of connections, on every configured dialect: what a sign-in and a
 * renewal write, that each consent is a connection of its own up to the most
 * one person may have, that one ended on record is over whatever core holds,
 * and what ends with an app and with a person's account.
 */
import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";
import type { InferRow } from "@nextlyhq/plugin-sdk/schema";
import { getConfiguredTestDialects } from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { connectionRecorder, MOST_PER_APP } from "../../connections/recorder";
import type { NewConnection } from "../../oauth/sign-in/parts";
import { connections } from "../../schema/tables";

import {
  addedByHand,
  allow,
  anotherPerson,
  appAnswer,
  auditRows,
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
  READ_POSTS,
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
  changes: { userId?: string; clientId?: string; resource?: string } = {}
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
    ceiling: READ_POSTS,
    resource: changes.resource ?? RESOURCE,
    onThisComputer: false,
  };
}

/** When core would end the pass of tokens given now. */
const endsFrom = (now: number) => ({
  passEndsAt: new Date(now + 90 * DAY),
  unusedEndsAt: new Date(now + 30 * DAY),
});

const REPLACED = "nextlyhq-plugin-mcp.ai-app.connection-replaced";

/** Record connections straight, one after the other. */
async function record(
  install: SignInInstall,
  ...made: NewConnection[]
): Promise<void> {
  for (const connection of made) {
    await connectionRecorder.record(routeOf(install), connection);
  }
}

/** What an update of the record sets. */
type Changes = Partial<Row>;

/**
 * Have `instead` stand in, once, for the next update of the record that
 * `which` picks. It is given that update, to carry out or not.
 */
function onUpdateOf(
  install: SignInInstall,
  which: (changes: Changes) => boolean,
  instead: (carryOut: () => Promise<number>) => Promise<number>
): void {
  const { db } = install.ctx;
  const update = db.update.bind(db);
  let met = false;
  vi.spyOn(db, "update").mockImplementation(((definition, changes) => {
    const own = update(definition, changes);
    if (met || (definition as unknown) !== connections) return own;
    if (!which(changes as Changes)) return own;
    met = true;
    return {
      where: (condition: Parameters<typeof own.where>[0]) =>
        instead(async () => own.where(condition)),
    };
  }) as typeof db.update);
}

const isRenewal = (changes: Changes) => changes.renewedAt !== undefined;

/**
 * Two connections more than a person may have, but for the last one's pick-up:
 * the code to pick it up with, and the ids whose passes are ended at core from
 * now on. The two longest unused are `own 0` and `own 1`.
 */
async function twoOverTheMost(
  install: SignInInstall
): Promise<{ code: string; passesEnded: string[] }> {
  const ctx = routeOf(install);
  for (let i = 0; i <= MOST_PER_APP; i += 1) {
    await record(install, connectionOf(install, `own ${i}`));
    await connectionRecorder.renewed(ctx, `own ${i}`, endsFrom(Date.now()));
  }
  const { code } = appAnswer(await allow(install, await begin(install)));
  const passesEnded: string[] = [];
  install.ctx.auth.aiAppPasses = {
    ...install.passes,
    end: async which => {
      if ("connectionId" in which) passesEnded.push(which.connectionId);
      return install.passes.end(which);
    },
  };
  return { code: code ?? "", passesEnded };
}

/** The ids of the connections ended on record, in the order they were made. */
const endedIds = async (install: SignInInstall) =>
  (await rowsOf(install))
    .filter(row => row.endedAt !== null)
    .map(row => row.connectionId);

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
        onThisComputer: false,
        pickedUpAt: null,
        renewedAt: null,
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
      const unused = picked?.unusedEndsAt?.getTime() ?? 0;
      expect(Math.abs(unused - before - 30 * DAY)).toBeLessThan(60_000);
      expect(picked?.renewedAt).toEqual(picked?.pickedUpAt);
    });

    it("says whether the app returned to the person's own computer", async () => {
      const install = await bootSignIn(dialect);
      await allow(install, await begin(install, { redirect_uri: LOOPBACK }));
      await allow(install, await begin(install));
      expect((await rowsOf(install)).map(row => row.onThisComputer)).toEqual([
        true,
        false,
      ]);
    });

    it("gives the app its tokens when the pick-up can't be noted, and notes it at the next renewal", async () => {
      const install = await bootSignIn(dialect);
      vi.spyOn(install.recorder, "renewed").mockRejectedValueOnce(
        new Error("the database went away")
      );
      const { refreshToken } = await connected(install);
      expect(await rowsOf(install)).toMatchObject([{ pickedUpAt: null }]);

      expect((await refresh(install, refreshToken)).status).toBe(200);
      const [noted] = await rowsOf(install);
      expect(noted?.pickedUpAt).toBeInstanceOf(Date);
      expect(noted?.endsAt).toBeInstanceOf(Date);
    });

    it("keeps when a connection was first picked up, and moves its last renewal", async () => {
      const install = await bootSignIn(dialect);
      await record(install, connectionOf(install, "one"));
      const ctx = routeOf(install);
      const start = Date.now();
      vi.useFakeTimers({ toFake: ["Date"], now: start });
      const first = await connectionRecorder.renewed(
        ctx,
        "one",
        endsFrom(start)
      );
      const [picked] = await rowsOf(install);
      vi.setSystemTime(start + DAY);
      const again = await connectionRecorder.renewed(
        ctx,
        "one",
        endsFrom(start + DAY)
      );
      expect([first, again]).toEqual(["first", "again"]);
      const [renewed] = await rowsOf(install);
      expect(renewed?.pickedUpAt).toEqual(picked?.pickedUpAt);
      expect(renewed?.renewedAt?.getTime()).toBe(
        (picked?.renewedAt?.getTime() ?? 0) + DAY
      );
    });

    it("keeps every connection a person makes with one app, as on two computers", async () => {
      const install = await bootSignIn(dialect);
      const second = await anotherPerson(install);
      const made = [
        await connected(install),
        await connected(install, undefined, second.credential),
        await connected(install),
      ];
      expect(await rowsOf(install)).toMatchObject([
        { userId: install.ownerId, endedAt: null },
        { userId: second.id, endedAt: null },
        { userId: install.ownerId, endedAt: null },
      ]);
      for (const { accessToken, refreshToken } of made) {
        expect(await standing(install, accessToken)).toBe("stands");
        expect((await refresh(install, refreshToken)).status).toBe(200);
      }
    });

    it("lets both of two sign-ins at the same moment stand", async () => {
      const install = await bootSignIn(dialect);
      const handles = [await begin(install), await begin(install)];
      // The site knows the app already: who is first to ask about a new one
      // is no part of this.
      expect((await look(install, await begin(install))).status).toBe(200);
      const answers = await Promise.all(
        handles.map(handle => allow(install, handle))
      );
      for (const answer of answers) {
        const { code } = appAnswer(answer);
        expect((await exchange(install, code ?? "")).status).toBe(200);
      }
    });

    it("ends the longest unused of more than 10, once the new one is picked up, and says so on the audit log", async () => {
      const install = await bootSignIn(dialect);
      const second = await anotherPerson(install);
      const start = Date.now();
      vi.useFakeTimers({ toFake: ["Date"], now: start });
      const ctx = routeOf(install);
      const minute = 60_000;
      // Made one a minute. The first renewed since, so the second is the one
      // longest unused; the last was made a moment ago and never renewed.
      const names = Array.from({ length: MOST_PER_APP }, (_, i) => `own ${i}`);
      for (const [index, id] of names.entries()) {
        vi.setSystemTime(start + index * minute);
        await record(install, connectionOf(install, id));
        await connectionRecorder.renewed(ctx, id, endsFrom(Date.now()));
      }
      const others = [
        connectionOf(install, "another person's", { userId: second.id }),
        connectionOf(install, "another app's", { clientId: `${CLIENT_ID}x` }),
        // Allowed and never picked up: it takes nobody's place.
        connectionOf(install, "never picked up"),
      ];
      await record(install, ...others);
      vi.setSystemTime(start + names.length * minute);
      await connectionRecorder.renewed(ctx, "own 0", endsFrom(Date.now()));

      const { code } = appAnswer(await allow(install, await begin(install)));
      const endedOnes = async () =>
        (await rowsOf(install))
          .filter(row => row.endedAt !== null)
          .map(row => [row.connectionId, row.endedBecause]);
      // Not at consent: an app that never comes for its code replaces nothing.
      expect(await endedOnes()).toEqual([]);
      const tokens = await exchange(install, code ?? "");
      expect(tokens.status).toBe(200);
      expect(await endedOnes()).toEqual([["own 1", "replaced"]]);
      expect(await standing(install, String(tokens.json.access_token))).toBe(
        "stands"
      );
      expect(await auditRows(install, REPLACED)).toEqual([
        {
          appId: expect.any(String),
          appName: "Chat Helper",
          appNameSha256: expect.any(String),
          mostPerApp: MOST_PER_APP,
        },
      ]);
    });

    it("decides over core: tokens of a connection ended on record are never handed on", async () => {
      const install = await bootSignIn(dialect);
      const { accessToken, refreshToken } = await connected(install);
      const [made] = install.recorder.connections.keys();
      // As blocking the app at another address of the site leaves it: core
      // ends only passes that address issued.
      await connectionRecorder.ended(routeOf(install), made ?? "", "blocked");
      expect(
        (
          await install.passes.check(accessToken, {
            audience: RESOURCE,
          })
        ).ok
      ).toBe(true);
      expect(await standing(install, accessToken)).toBe("ended");
      const answer = await refresh(install, refreshToken);
      expect(answer).toMatchObject({
        status: 400,
        json: { error: "invalid_grant" },
      });
      expect(answer.json).not.toHaveProperty("access_token");
      // And core's pass is ended now that it was met.
      expect(await standing(install, accessToken)).toBe("revoked");
    });

    it.each(["ended", "discard"] as const)(
      "hands on no tokens of a connection over since the record was read: %s before the renewal was noted",
      async over => {
        const install = await bootSignIn(dialect);
        const { accessToken, refreshToken } = await connected(install);
        const [made = ""] = install.recorder.connections.keys();
        const ctx = routeOf(install);
        onUpdateOf(install, isRenewal, async carryOut => {
          await (over === "discard"
            ? connectionRecorder.discard(ctx, made)
            : connectionRecorder.ended(ctx, made, "removed"));
          return carryOut();
        });
        const answer = await refresh(install, refreshToken);
        expect(answer).toMatchObject({
          status: 400,
          json: { error: "invalid_grant" },
        });
        expect(answer.json).not.toHaveProperty("access_token");
        expect(await standing(install, accessToken)).toBe("revoked");
      }
    );

    it("takes a connection that stands for renewed, though its database counts no row that kept its values", async () => {
      const install = await bootSignIn(dialect);
      await record(install, connectionOf(install, "one"));
      const ctx = routeOf(install);
      const ends = endsFrom(Date.now());
      await connectionRecorder.renewed(ctx, "one", ends);
      onUpdateOf(install, isRenewal, async carryOut => {
        await carryOut();
        return 0;
      });
      expect(await connectionRecorder.renewed(ctx, "one", ends)).toBe("again");
    });

    it("ends every connection over the most, and its pass, though the first can't be put on the audit log", async () => {
      const install = await bootSignIn(dialect);
      const { code, passesEnded } = await twoOverTheMost(install);
      const { audit } = install.ctx;
      if (audit === undefined) throw new Error("the plugin has no audit log");
      vi.spyOn(audit, "write").mockRejectedValueOnce(
        new Error("the database went away")
      );
      expect((await exchange(install, code)).status).toBe(200);
      expect(await endedIds(install)).toEqual(["own 0", "own 1"]);
      expect(passesEnded).toEqual(["own 0", "own 1"]);
      // The second's.
      expect(await auditRows(install, REPLACED)).toHaveLength(1);
    });

    it("ends the others over the most when one can't be marked, and that one at the next pick-up", async () => {
      const install = await bootSignIn(dialect);
      const { code, passesEnded } = await twoOverTheMost(install);
      onUpdateOf(
        install,
        changes => changes.endedBecause === "replaced",
        async () => {
          throw new Error("the database went away");
        }
      );
      expect((await exchange(install, code)).status).toBe(200);
      expect(await endedIds(install)).toEqual(["own 1"]);
      expect(passesEnded).toEqual(["own 1"]);
      expect(await auditRows(install, REPLACED)).toHaveLength(1);

      await connected(install);
      expect(await endedIds(install)).toContain("own 0");
    });

    it("ends the connections of every address of the site, letter for letter the app's", async () => {
      const install = await bootSignIn(dialect);
      const { id: userId } = await anotherPerson(install);
      const clientId = CLIENT_ID.replace("client.json", "Client.json");
      await record(
        install,
        connectionOf(install, "own"),
        connectionOf(install, "another person's", { userId }),
        connectionOf(install, "at a preview site", {
          resource: "https://preview.example.com/admin/api/mcp",
        }),
        connectionOf(install, "another app's", { clientId })
      );
      await connectionRecorder.endAll(routeOf(install), {
        clientId: CLIENT_ID,
      });
      expect(
        (await rowsOf(install)).map(row => [row.connectionId, row.endedBecause])
      ).toEqual([
        ["own", "removed"],
        ["another person's", "removed"],
        ["at a preview site", "removed"],
        ["another app's", null],
      ]);
    });

    it("keeps why a connection was ended first", async () => {
      const install = await bootSignIn(dialect);
      await record(install, connectionOf(install, "one"));
      const ctx = routeOf(install);
      expect(await connectionRecorder.ended(ctx, "one", "replaced")).toBe(true);
      expect(await connectionRecorder.ended(ctx, "one", "removed")).toBe(false);
      await connectionRecorder.endAll(ctx, { clientId: CLIENT_ID });
      expect(await rowsOf(install)).toMatchObject([
        { endedBecause: "replaced" },
      ]);
      expect(
        await connectionRecorder.renewed(ctx, "one", endsFrom(Date.now()))
      ).toBe("ended");
      expect(await rowsOf(install)).toMatchObject([{ renewedAt: null }]);
    });

    it("notes a connection core ended as over, once its app comes back", async () => {
      const install = await bootSignIn(dialect);
      const { refreshToken } = await connected(install);
      const [made] = install.recorder.connections.keys();
      await install.passes.end({ connectionId: made ?? "" });
      expect((await refresh(install, refreshToken)).status).toBe(400);
      expect(await rowsOf(install)).toMatchObject([
        { endedBecause: "pass-over" },
      ]);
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
            const ctx = routeOf(install);
            await (over === "discard"
              ? connectionRecorder.discard(ctx, input.connectionId)
              : connectionRecorder.ended(ctx, input.connectionId, "removed"));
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
      const item = await addedByHand(install);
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
