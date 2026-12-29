/**
 * Blocking an AI app, on every configured dialect: who may, what ends at once,
 * where a blocked app is stopped (also at the same moment as an answer), what
 * the block outlives, and what unblocking brings back.
 */
import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import { getConfiguredTestDialects } from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { connectionRecorder } from "../../connections/recorder";
import { clientKeyOf } from "../../oauth/registry";
import { apps, blockedApps, connections } from "../../schema/tables";
import { bearer, keyGranting } from "../helpers";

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
  ISSUER,
  look,
  LOOPBACK,
  refresh,
  standing,
  type Answer,
  type Credential,
  type SignInInstall,
  READ_POSTS,
} from "./sign-in-install";

const BLOCKED = "nextlyhq-plugin-mcp.ai-app.blocked";
const UNBLOCKED = "nextlyhq-plugin-mcp.ai-app.unblocked";

/** One call to the routes of blocked apps. */
async function blocks(
  install: SignInInstall,
  method: "GET" | "POST" | "DELETE",
  init: { credential?: Credential; id?: string; body?: unknown } = {}
): Promise<Answer> {
  const response = await call(
    install,
    method,
    `/blocked-apps${init.id === undefined ? "" : `/${init.id}`}`,
    {
      credential: init.credential ?? install.owner,
      ...(init.body === undefined
        ? {}
        : { type: "application/json", body: JSON.stringify(init.body) }),
    }
  );
  return {
    status: response.status,
    headers: response.headers,
    json: (await response.json()) as Record<string, unknown>,
  };
}

/** Block the app with `clientId`; its block as answered. */
async function block(
  install: SignInInstall,
  clientId = CLIENT_ID
): Promise<{ status: number; item: Record<string, unknown> }> {
  const { status, json } = await blocks(install, "POST", {
    body: { clientId },
  });
  return { status, item: (json.item ?? {}) as Record<string, unknown> };
}

/** The blocks, as the list answers them. */
async function listed(
  install: SignInInstall
): Promise<Record<string, unknown>[]> {
  const { json } = await blocks(install, "GET");
  return json.items as Record<string, unknown>[];
}

/** Have core fail to end a pass while `failing` says so of its connection. */
function endingFails(
  install: SignInInstall,
  failing: (connectionId: string) => boolean
): () => void {
  const { auth } = install.ctx;
  auth.aiAppPasses = {
    ...install.passes,
    end: async input => {
      if (failing(input.connectionId))
        throw new Error("the database went away");
      await install.passes.end(input);
    },
  };
  return () => {
    auth.aiAppPasses = install.passes;
  };
}

/** Have the table of blocked apps answer no read, until undone. */
function blocksUnread(install: SignInInstall): () => void {
  const { db } = install.ctx;
  const select = db.select.bind(db);
  const spy = vi.spyOn(db, "select").mockImplementation((definition =>
    (definition as unknown) === blockedApps
      ? (() => {
          throw new Error("the database went away");
        })()
      : select(definition)) as typeof db.select);
  return () => spy.mockRestore();
}

describe.each(getConfiguredTestDialects())("a blocked app (%s)", dialect => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await endInstall();
  });

  it("is blocked, listed and unblocked by a signed-in person who manages AI access, and by nobody else", async () => {
    const install = await bootSignIn(dialect);
    await connected(install);
    const manager = await anotherPerson(install, "manager", [
      "manage-ai-access",
    ]);
    const editor = await anotherPerson(install);
    const { key } = await keyGranting(install.handle, "ai", [
      "manage-ai-access",
    ]);
    const body = { clientId: CLIENT_ID };
    const { "x-csrf-token": _token, ...withoutToken } = install.owner;
    const refused: [string, number, Credential][] = [
      ["signed out", 401, { origin: ISSUER }],
      ["without the permission", 403, editor.credential],
      ["an API key that holds it", 403, bearer(key)],
    ];
    for (const [who, status, credential] of refused) {
      const asked = { credential };
      expect((await blocks(install, "GET", asked)).status, who).toBe(status);
      expect(
        (await blocks(install, "POST", { ...asked, body })).status,
        who
      ).toBe(status);
    }
    const forged: Credential[] = [
      withoutToken,
      { ...install.owner, origin: "https://other.example.org" },
    ];
    for (const credential of forged) {
      expect((await blocks(install, "POST", { credential, body })).status).toBe(
        403
      );
    }
    expect(await listed(install)).toEqual([]);

    const made = await blocks(install, "POST", {
      credential: manager.credential,
      body,
    });
    expect(made.status).toBe(201);
    const id = String((made.json.item as { id: unknown }).id);
    for (const credential of [
      ...refused.map(([, , credential]) => credential),
      ...forged,
    ]) {
      expect(
        (await blocks(install, "DELETE", { credential, id })).status
      ).toBeGreaterThanOrEqual(401);
    }
    expect(await listed(install)).toMatchObject([
      {
        id,
        clientId: CLIENT_ID,
        name: "Chat Helper",
        host: "chat.example.net",
        blockedBy: manager.id,
        peopleDisconnected: 1,
      },
    ]);
    expect(
      (await blocks(install, "DELETE", { credential: manager.credential, id }))
        .status
    ).toBe(200);
    expect(await listed(install)).toEqual([]);
  });

  it("loses everyone's connection at once, and another app keeps its own", async () => {
    const install = await bootSignIn(dialect);
    const second = await anotherPerson(install);
    const own = await connected(install);
    const theirs = await connected(install, undefined, second.credential);
    const desk = await addedByHand(install);
    const app = { client_id: desk.clientId, redirect_uri: LOOPBACK };
    const { code } = appAnswer(await allow(install, await begin(install, app)));
    const other = await exchange(install, code ?? "", app);

    expect(await block(install)).toMatchObject({
      status: 201,
      item: { peopleDisconnected: 2, connectionsLeft: 0 },
    });
    for (const { accessToken, refreshToken } of [own, theirs]) {
      expect(await standing(install, accessToken)).toBe("revoked");
      expect(await refresh(install, refreshToken)).toMatchObject({
        status: 400,
        json: { error: "invalid_grant" },
      });
    }
    expect(await standing(install, String(other.json.access_token))).toBe(
      "stands"
    );
    const rows = await install.ctx.db.select(connections).all();
    expect(
      rows.filter(row => row.endedAt === null).map(row => row.clientId)
    ).toEqual([desk.clientId]);
  });

  it("can't be connected: the person is told its name, nothing is fetched, and the app is sent nothing", async () => {
    const install = await bootSignIn(dialect);
    await connected(install);
    const waiting = await begin(install);
    const { details } = (await look(install, waiting)).json;
    await block(install);
    install.fetchDocument.mockClear();
    // Its details would be fetched again, were it not blocked.
    const table = install.ctx.db.table(apps);
    await install.ctx.db
      .update(apps, { metadataExpiresAt: new Date(Date.now() - 60 * 60_000) })
      .where(eq(table.clientKey, clientKeyOf(CLIENT_ID)));

    const shown = await look(install, waiting);
    expect(shown.status).toBe(403);
    expect(shown.json.error).toMatchObject({
      code: "MCP_SIGN_IN_APP_BLOCKED",
      data: { name: "Chat Helper" },
    });
    expect(JSON.stringify(shown.json)).not.toContain("redirectTo");
    for (const answer of [
      { decision: "allow", ceiling: READ_POSTS, details },
      { decision: "deny" },
    ]) {
      const answered = await call(install, "POST", "/oauth/grant", {
        credential: install.owner,
        type: "application/json",
        body: JSON.stringify({ request: waiting, ...answer }),
      });
      expect(answered.status).toBe(403);
    }
    expect(install.fetchDocument).not.toHaveBeenCalled();
    expect(await install.ctx.db.select(connections).count()).toBe(1);
  });

  it("blocked while its pass is being made gets no code, and one not yet used is worth nothing", async () => {
    const install = await bootSignIn(dialect);
    const unused = appAnswer(await allow(install, await begin(install))).code;
    const { auth } = install.ctx;
    let code = "";
    auth.aiAppPasses = {
      ...install.passes,
      beginConsent: async (request, input) => {
        expect((await block(install)).status).toBe(201);
        const consent = await install.passes.beginConsent(request, input);
        if (consent.ok) code = consent.grantCode;
        return consent;
      },
    };
    const answer = await allow(install, await begin(install));
    expect(codeOf(answer)).toBe("MCP_SIGN_IN_APP_BLOCKED");
    expect(code).not.toBe("");
    // Unblocked, so that only what ended them keeps them out.
    const [held] = await listed(install);
    await blocks(install, "DELETE", { id: String(held?.id) });
    for (const over of [code, unused ?? ""]) {
      expect((await exchange(install, over)).status).toBe(400);
    }
  });

  it("whose connections can't all be ended is blocked all the same, and blocking it again ends the rest", async () => {
    const install = await bootSignIn(dialect);
    const second = await anotherPerson(install);
    const own = await connected(install);
    const theirs = await connected(install, undefined, second.credential);
    const [first] = install.recorder.connections.keys();
    const endsAgain = endingFails(install, id => id === first);

    const halfway = await block(install);
    expect(halfway).toMatchObject({
      status: 201,
      item: { peopleDisconnected: 1, connectionsLeft: 1 },
    });
    expect(await standing(install, own.accessToken)).toBe("stands");
    expect(await standing(install, theirs.accessToken)).toBe("revoked");
    // It would work again without the block, so the block stays.
    const id = String(halfway.item.id);
    expect((await blocks(install, "DELETE", { id })).status).toBe(409);
    expect(await listed(install)).toHaveLength(1);

    endsAgain();
    expect(await block(install)).toMatchObject({
      status: 200,
      item: { id, peopleDisconnected: 2, connectionsLeft: 0 },
    });
    expect(await standing(install, own.accessToken)).toBe("revoked");
    expect(await listed(install)).toMatchObject([{ peopleDisconnected: 2 }]);
    expect(await auditRows(install, BLOCKED)).toHaveLength(1);
  });

  it("ends what blocking couldn't, everyone's, once its app asks for new tokens, and counts each person once", async () => {
    const install = await bootSignIn(dialect);
    const second = await anotherPerson(install);
    const own = await connected(install);
    const theirs = await connected(install, undefined, second.credential);
    const endsAgain = endingFails(install, () => true);
    expect(await block(install)).toMatchObject({
      status: 201,
      item: { peopleDisconnected: 0, connectionsLeft: 2 },
    });
    endsAgain();
    expect(await standing(install, own.accessToken)).toBe("stands");
    expect(await refresh(install, own.refreshToken)).toMatchObject({
      status: 400,
      json: { error: "invalid_grant" },
    });
    for (const { accessToken } of [own, theirs]) {
      expect(await standing(install, accessToken)).toBe("revoked");
    }
    const [held] = await listed(install);
    expect(held).toMatchObject({ peopleDisconnected: 2 });
    const rows = await install.ctx.db.select(connections).all();
    expect(rows.map(row => row.endedByBlock)).toEqual([held?.id, held?.id]);
    // Asked again, by the app or by a person, it ends and counts nobody more.
    expect((await refresh(install, theirs.refreshToken)).status).toBe(400);
    expect(await block(install)).toMatchObject({
      status: 200,
      item: { peopleDisconnected: 2, connectionsLeft: 0 },
    });
  });

  it("answers its app the same while nothing can be ended or read, and still ends the token's own pass", async () => {
    const install = await bootSignIn(dialect);
    const first = await connected(install);
    const endsAgain = endingFails(install, () => true);
    await block(install);
    const refused = { status: 400, json: { error: "invalid_grant" } };
    expect(await refresh(install, first.refreshToken)).toMatchObject(refused);
    expect(await standing(install, first.accessToken)).toBe("revoked");
    endsAgain();
    vi.spyOn(install.recorder, "connectionsUnder").mockRejectedValueOnce(
      new Error("the database went away")
    );
    expect(await refresh(install, first.refreshToken)).toMatchObject(refused);
  });

  it.each([
    ["a second block of it", 200],
    ["its app's request for tokens", 400],
    ["a second unblocking", 404],
  ])(
    "unblocked and connected again while %s is under way keeps the new connection",
    async (under, status) => {
      const install = await bootSignIn(dialect);
      const old = await connected(install);
      const id = String((await block(install)).item.id);
      // Whoever is under way has read the block, and then waits.
      let fresh = "";
      const { recorder } = install;
      const read = recorder.connectionsUnder;
      vi.spyOn(recorder, "connectionsUnder").mockImplementationOnce(
        async (ctx, blockId) => {
          expect((await blocks(install, "DELETE", { id })).status).toBe(200);
          fresh = (await connected(install)).accessToken;
          return read(ctx, blockId);
        }
      );
      const answer = await (under.startsWith("a second block")
        ? block(install)
        : under.startsWith("its app")
          ? refresh(install, old.refreshToken)
          : blocks(install, "DELETE", { id }));
      expect(answer.status).toBe(status);
      expect(await standing(install, fresh)).toBe("stands");
      const rows = await install.ctx.db.select(connections).all();
      rows.sort((a, b) => a.id - b.id);
      expect(rows.map(row => row.endedByBlock)).toEqual([id, null]);
    }
  );

  it("has nothing ended for it by another app's request for tokens", async () => {
    const install = await bootSignIn(dialect);
    const blocked = await connected(install);
    const desk = await addedByHand(install);
    const app = { client_id: desk.clientId, redirect_uri: LOOPBACK };
    const { code } = appAnswer(await allow(install, await begin(install, app)));
    const other = await exchange(install, code ?? "", app);
    const endsAgain = endingFails(install, () => true);
    await block(install);
    endsAgain();
    const renewed = await refresh(install, String(other.json.refresh_token), {
      client_id: desk.clientId,
    });
    expect(renewed.status).toBe(200);
    expect(await standing(install, String(renewed.json.access_token))).toBe(
      "stands"
    );
    expect(await standing(install, blocked.accessToken)).toBe("stands");
    expect(await listed(install)).toMatchObject([{ peopleDisconnected: 0 }]);
  });

  it("stays blocked, by its name, when its own row is deleted", async () => {
    const install = await bootSignIn(dialect);
    await connected(install);
    await block(install);
    const waiting = await begin(install);
    const table = install.ctx.db.table(apps);
    await install.ctx.db
      .delete(apps)
      .where(eq(table.clientKey, clientKeyOf(CLIENT_ID)));
    install.fetchDocument.mockClear();
    expect((await look(install, waiting)).json.error).toMatchObject({
      code: "MCP_SIGN_IN_APP_BLOCKED",
      data: { name: "Chat Helper" },
    });
    expect(install.fetchDocument).not.toHaveBeenCalled();
    expect(await listed(install)).toMatchObject([{ name: "Chat Helper" }]);
  });

  it("can be blocked with its own row gone, by the name people connected it under", async () => {
    const install = await bootSignIn(dialect);
    const { accessToken } = await connected(install);
    const table = install.ctx.db.table(apps);
    await install.ctx.db
      .delete(apps)
      .where(eq(table.clientKey, clientKeyOf(CLIENT_ID)));
    expect(await block(install)).toMatchObject({
      status: 201,
      item: {
        name: "Chat Helper",
        host: "chat.example.net",
        peopleDisconnected: 1,
      },
    });
    expect(await standing(install, accessToken)).toBe("revoked");
  });

  it("is one app: the one added by hand, not the same one at another address", async () => {
    const install = await bootSignIn(dialect);
    const desk = await addedByHand(install);
    const again = CLIENT_ID.replace("client.json", "Client.json");
    await connected(install);
    await block(install);
    install.fetchDocument.mockResolvedValue({
      outcome: "answered",
      status: 200,
      contentType: "application/json",
      cacheControl: null,
      body: JSON.stringify({
        client_id: again,
        client_name: "Chat Helper",
        redirect_uris: [LOOPBACK],
      }),
    });
    const back = { redirect_uri: LOOPBACK };
    for (const clientId of [again, desk.clientId]) {
      const handle = await begin(install, { ...back, client_id: clientId });
      expect((await look(install, handle)).status, clientId).toBe(200);
    }

    expect(await block(install, desk.clientId)).toMatchObject({
      status: 201,
      item: { name: "Desk", host: null, peopleDisconnected: 0 },
    });
    const handle = await begin(install, { ...back, client_id: desk.clientId });
    expect(codeOf(await look(install, handle))).toBe("MCP_SIGN_IN_APP_BLOCKED");
  });

  it("unblocked can be connected again, and its old connections stay ended", async () => {
    const install = await bootSignIn(dialect);
    const old = await connected(install);
    const { item } = await block(install);
    const lifted = await blocks(install, "DELETE", { id: String(item.id) });
    expect(lifted.status).toBe(200);
    expect(await standing(install, old.accessToken)).toBe("revoked");
    expect((await refresh(install, old.refreshToken)).status).toBe(400);
    const { accessToken } = await connected(install);
    expect(await standing(install, accessToken)).toBe("stands");
    // Lifted already.
    expect(
      (await blocks(install, "DELETE", { id: String(item.id) })).status
    ).toBe(404);
  });

  it("whose block can't be read connects nobody and gets no token for now, and nothing ends", async () => {
    const install = await bootSignIn(dialect);
    const { refreshToken } = await connected(install);
    const waiting = await begin(install);
    const { details } = (await look(install, waiting)).json;
    let readable = blocksUnread(install);
    expect(await look(install, waiting)).toMatchObject({
      status: 503,
      json: { error: { code: "MCP_SIGN_IN_TRY_AGAIN" } },
    });
    const waits = await refresh(install, refreshToken);
    expect(waits).toMatchObject({
      status: 503,
      json: { error: "temporarily_unavailable" },
    });
    expect(waits.headers.get("retry-after")).toBe("60");
    readable();

    // Unread only once the pass is made: the pass is taken back.
    const { auth } = install.ctx;
    auth.aiAppPasses = {
      ...install.passes,
      beginConsent: async (request, input) => {
        const consent = await install.passes.beginConsent(request, input);
        readable = blocksUnread(install);
        return consent;
      },
    };
    const answer = await call(install, "POST", "/oauth/grant", {
      credential: install.owner,
      type: "application/json",
      body: JSON.stringify({
        request: waiting,
        decision: "allow",
        ceiling: READ_POSTS,
        details,
      }),
    });
    expect(answer.status).toBe(503);
    expect(install.recorder.discarded).toHaveLength(1);
    readable();
    // What was presented is unspent, and the connection stands.
    expect((await refresh(install, refreshToken)).status).toBe(200);
  });

  it("is on the audit log when it is blocked and unblocked, with who did it", async () => {
    const install = await bootSignIn(dialect);
    const desk = await addedByHand(install);
    const facts = {
      clientId: desk.clientId,
      appName: "Desk",
      appNameSha256: expect.stringMatching(/^sha256 [0-9a-f]{64}, 4 /),
    };
    const { item } = await block(install, desk.clientId);
    // Blocked already: nothing new happened.
    expect((await block(install, desk.clientId)).status).toBe(200);
    expect(await auditRows(install, BLOCKED)).toEqual([facts]);
    expect(await auditRows(install, UNBLOCKED)).toEqual([]);
    await blocks(install, "DELETE", { id: String(item.id) });
    expect(await auditRows(install, UNBLOCKED)).toEqual([facts]);
    const rows = await install.handle.adapter.select<{ actorUserId: string }>(
      "audit_log",
      {
        where: {
          and: [{ column: "kind", op: "IN", value: [BLOCKED, UNBLOCKED] }],
        },
      }
    );
    expect(rows.map(row => row.actorUserId)).toEqual([
      install.ownerId,
      install.ownerId,
    ]);
  });

  it("stays blocked when the account of whoever blocked it is deleted", async () => {
    const install = await bootSignIn(dialect);
    await connected(install);
    const manager = await anotherPerson(install, "manager", [
      "manage-ai-access",
    ]);
    await blocks(install, "POST", {
      credential: manager.credential,
      body: { clientId: CLIENT_ID },
    });
    await install.ctx.services.users.delete(manager.id, { as: "system" });
    expect(await listed(install)).toMatchObject([
      { clientId: CLIENT_ID, blockedBy: null },
    ]);
  });

  it("blocked twice at the same moment is one block, recorded once", async () => {
    const install = await bootSignIn(dialect);
    await connected(install);
    const { db } = install.ctx;
    // Neither writes before both have looked for a block and found none.
    let bothLooked = () => {};
    const both = new Promise<void>(resolve => (bothLooked = resolve));
    let writing = 0;
    const insert = db.insertReturning.bind(db);
    vi.spyOn(db, "insertReturning").mockImplementation((async (
      definition: Parameters<typeof insert>[0],
      values: Parameters<typeof insert>[1]
    ) => {
      if ((definition as unknown) === blockedApps) {
        writing += 1;
        if (writing === 2) bothLooked();
        await both;
      }
      return insert(definition, values);
    }) as typeof db.insertReturning);
    const made = await Promise.all([block(install), block(install)]);
    expect(made.map(({ status }) => status).sort()).toEqual([200, 201]);
    expect(await listed(install)).toMatchObject([{ peopleDisconnected: 1 }]);
    expect(await auditRows(install, BLOCKED)).toHaveLength(1);
  });

  it("blocked twice at the same moment counts a person who lost a connection once", async () => {
    const install = await bootSignIn(dialect);
    const { accessToken } = await connected(install);
    // Neither ends a connection before both have read which ones stand.
    let bothRead = () => {};
    const both = new Promise<void>(resolve => (bothRead = resolve));
    let reading = 0;
    const { recorder } = install;
    const read = recorder.connectionsUnder;
    vi.spyOn(recorder, "connectionsUnder").mockImplementation(
      async (ctx, blockId) => {
        const held = await read(ctx, blockId);
        reading += 1;
        if (reading === 2) bothRead();
        await both;
        expect(held).toHaveLength(1);
        return held;
      }
    );
    const made = await Promise.all([block(install), block(install)]);
    for (const { item } of made) {
      expect(item).toMatchObject({ peopleDisconnected: 1, connectionsLeft: 0 });
    }
    expect(await listed(install)).toMatchObject([{ peopleDisconnected: 1 }]);
    expect(await standing(install, accessToken)).toBe("revoked");
  });

  it("counts a person with two connections once", async () => {
    const install = await bootSignIn(dialect);
    await connected(install);
    const [held] = install.recorder.connections.values();
    if (held === undefined) throw new Error("nothing was recorded");
    // As one that couldn't be ended when the person connected the app again.
    await connectionRecorder.record(install.ctx as PluginRouteContext, {
      ...held,
      connectionId: "left over",
    });
    expect((await block(install)).item).toMatchObject({
      peopleDisconnected: 1,
      connectionsLeft: 0,
    });
  });

  it("counts nobody whose connection something else ended, also at the same moment", async () => {
    const install = await bootSignIn(dialect);
    const second = await anotherPerson(install);
    await connected(install);
    // Connecting again ends the first one.
    await connected(install);
    await connected(install, undefined, second.credential);
    const theirs = [...install.recorder.connections.values()].find(
      held => held.userId === second.id
    );
    const { recorder } = install;
    const read = recorder.connectionsUnder;
    vi.spyOn(recorder, "connectionsUnder").mockImplementationOnce(
      async (ctx, blockId) => {
        const held = await read(ctx, blockId);
        expect(held).toHaveLength(2);
        // Ended by its person, once the block has read that it stands.
        await connectionRecorder.ended(ctx, theirs?.connectionId ?? "");
        return held;
      }
    );
    expect((await block(install)).item).toMatchObject({
      peopleDisconnected: 1,
      connectionsLeft: 0,
    });
  });

  it("is listed with its own number of people, who leave it with their account", async () => {
    const install = await bootSignIn(dialect);
    const second = await anotherPerson(install);
    const desk = await addedByHand(install);
    const never = (
      (await (
        await call(install, "POST", "/apps", {
          credential: install.owner,
          type: "application/json",
          body: JSON.stringify({ name: "Never", redirectUris: [LOOPBACK] }),
        })
      ).json()) as { item: { clientId: string } }
    ).item;
    await connected(install);
    await connected(install, undefined, second.credential);
    const app = { client_id: desk.clientId, redirect_uri: LOOPBACK };
    await allow(install, await begin(install, app));
    for (const clientId of [CLIENT_ID, desk.clientId, never.clientId]) {
      expect((await block(install, clientId)).status).toBe(201);
    }
    const numbers = async () =>
      Object.fromEntries(
        (await listed(install)).map(app => [app.name, app.peopleDisconnected])
      );
    expect(await numbers()).toEqual({ "Chat Helper": 2, Desk: 1, Never: 0 });
    await install.ctx.services.users.delete(second.id, { as: "system" });
    expect(await numbers()).toEqual({ "Chat Helper": 1, Desk: 1, Never: 0 });
  });

  it("unblocked and blocked again counts from nobody", async () => {
    const install = await bootSignIn(dialect);
    await connected(install);
    const { item } = await block(install);
    expect(item.peopleDisconnected).toBe(1);
    await blocks(install, "DELETE", { id: String(item.id) });
    expect((await block(install)).item.peopleDisconnected).toBe(0);
    expect(await listed(install)).toMatchObject([{ peopleDisconnected: 0 }]);
  });

  it("must be one the site has met, named by its client ID alone", async () => {
    const install = await bootSignIn(dialect);
    expect((await block(install)).status).toBe(404);
    for (const body of [{}, { clientId: "" }, { clientId: CLIENT_ID, by: 1 }]) {
      expect(codeOf(await blocks(install, "POST", { body }))).toBe(
        "VALIDATION_ERROR"
      );
    }
    expect(await listed(install)).toEqual([]);
  });
});
