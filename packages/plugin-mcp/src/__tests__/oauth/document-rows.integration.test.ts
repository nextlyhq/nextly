/**
 * Forgetting apps nobody uses, on every configured dialect: which rows go and
 * which stay, what stands without its row, and what sets it off.
 */
import type { JobDefinition } from "@nextlyhq/plugin-sdk";
import { eq } from "@nextlyhq/plugin-sdk/db";
import { getConfiguredTestDialects } from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { addAppByHand, removeAppByHand } from "../../oauth/apps-by-hand";
import {
  forgetJob,
  forgetUnusedApps,
  KEEP_DAYS,
  MAX_DOCUMENTS,
} from "../../oauth/document-rows";
import { clientKeyOf } from "../../oauth/registry";
import { apps, connections } from "../../schema/tables";

import {
  allow,
  appAnswer,
  begin,
  bootSignIn,
  call,
  CLIENT_ID,
  codeOf,
  connected,
  endInstall,
  exchange,
  look,
  refresh,
  standing,
  type SignInInstall,
} from "./sign-in-install";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const ago = (ms: number) => new Date(Date.now() - ms);

/** A document app's client ID, by a number of its own. */
const clientOf = (n: number | string) => `https://app-${n}.example.org/c.json`;

/** Rows for document apps, each fetched at `fetchedAt`, oldest id first. */
async function known(
  install: SignInInstall,
  clientIds: readonly string[],
  fetchedAt: Date | null,
  createdAt: Date = fetchedAt ?? new Date()
): Promise<void> {
  const rows = clientIds.map(clientId => ({
    kind: "metadata-document",
    clientId,
    clientKey: clientKeyOf(clientId),
    name: "Some App",
    host: new URL(clientId).hostname,
    redirectUris: "[]",
    metadataFetchedAt: fetchedAt,
    createdAt,
  }));
  for (let at = 0; at < rows.length; at += 200) {
    await install.ctx.db.insert(apps, rows.slice(at, at + 200));
  }
}

/** The client IDs of the rows left. */
async function left(install: SignInInstall): Promise<string[]> {
  const rows = await install.ctx.db.select(apps).all();
  return rows.map(row => row.clientId).sort();
}

const soon = () => new Date(Date.now() + MINUTE);

const forget = (install: SignInInstall, deadline = soon()) =>
  forgetUnusedApps(install.ctx, new Date(), deadline);

/** Let the app's row look last fetched, and first met, `days` ago. */
async function fetchedDaysAgo(
  install: SignInInstall,
  days: number
): Promise<void> {
  const at = ago(days * DAY);
  await install.ctx.db
    .update(apps, {
      metadataFetchedAt: at,
      metadataExpiresAt: at,
      createdAt: at,
    })
    .where(eq(install.ctx.db.table(apps).clientKey, clientKeyOf(CLIENT_ID)));
}

describe.each(getConfiguredTestDialects())("apps nobody uses (%s)", dialect => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await endInstall();
  });

  it(`are forgotten ${KEEP_DAYS} days after their details were fetched, or since they were met if none are kept`, async () => {
    const install = await bootSignIn(dialect);
    await known(install, [clientOf("old")], ago((KEEP_DAYS + 1) * DAY));
    await known(install, [clientOf("newer")], ago((KEEP_DAYS - 1) * DAY));
    await known(
      install,
      [clientOf("old-refused")],
      null,
      ago((KEEP_DAYS + 1) * DAY)
    );
    await known(
      install,
      [clientOf("new-refused")],
      null,
      ago((KEEP_DAYS - 1) * DAY)
    );
    expect(await forget(install)).toBeNull();
    expect(await left(install)).toEqual([
      clientOf("new-refused"),
      clientOf("newer"),
    ]);
  });

  it("never include one added by hand, removed or not", async () => {
    const install = await bootSignIn(dialect);
    const added = { redirectUris: ["http://127.0.0.1/cb"], createdBy: "x" };
    const now = ago(400 * DAY);
    await addAppByHand(install.ctx, { ...added, name: "Desk", now });
    const { app } = await addAppByHand(install.ctx, {
      ...added,
      name: "Gone",
      now,
    });
    await removeAppByHand(install.ctx.db, app.id, now);
    await forget(install);
    expect(await left(install)).toHaveLength(2);
  });

  it("leave a standing connection alone: its app still renews", async () => {
    const install = await bootSignIn(dialect);
    const { refreshToken } = await connected(install);
    await fetchedDaysAgo(install, 80);
    const remove = vi.spyOn(install.ctx.db, "delete");
    await forget(install);
    // Not even for a moment, in which its app would be refused.
    expect(remove).not.toHaveBeenCalled();
    expect(await left(install)).toEqual([CLIENT_ID]);
    expect((await refresh(install, refreshToken)).status).toBe(200);
  });

  it("stay while a connection may stand, and go once none can", async () => {
    const install = await bootSignIn(dialect);
    const { db } = install.ctx;
    const row = db.table(connections);
    const { code } = appAnswer(await allow(install, await begin(install)));
    await fetchedDaysAgo(install, 80);
    /** Whether the app stays with its one connection changed so. */
    const stays = async (
      change: Partial<Record<"createdAt" | "endsAt" | "endedAt", Date | null>>
    ) => {
      await db
        .update(connections, change)
        .where(eq(row.clientKey, clientKeyOf(CLIENT_ID)));
      await forget(install);
      return (await left(install)).length === 1;
    };
    // Not noted as picked up, it may have been.
    expect(await stays({ createdAt: ago(89 * DAY) })).toBe(true);
    expect((await exchange(install, code ?? "")).status).toBe(200);
    expect(await stays({ createdAt: ago(89 * DAY) })).toBe(true);
    expect(await stays({ endsAt: ago(MINUTE) })).toBe(false);

    for (const over of [
      { endsAt: null, createdAt: ago(91 * DAY) },
      { endsAt: soon(), endedAt: ago(MINUTE) },
    ]) {
      await known(install, [CLIENT_ID], ago(80 * DAY));
      expect(await stays(over)).toBe(false);
    }
  });

  it("leave a block and its name standing", async () => {
    const install = await bootSignIn(dialect);
    const { accessToken } = await connected(install);
    const waiting = await begin(install);
    const blocked = await call(install, "POST", "/blocked-apps", {
      credential: install.owner,
      type: "application/json",
      body: JSON.stringify({ clientId: CLIENT_ID }),
    });
    expect(blocked.status).toBe(201);
    await fetchedDaysAgo(install, 80);
    await forget(install);
    expect(await left(install)).toEqual([]);

    install.fetchDocument.mockClear();
    const shown = await look(install, waiting);
    expect(codeOf(shown)).toBe("MCP_SIGN_IN_APP_BLOCKED");
    expect(shown.json.error).toMatchObject({ data: { name: "Chat Helper" } });
    expect(install.fetchDocument).not.toHaveBeenCalled();
    expect(await standing(install, accessToken)).toBe("revoked");
    const list = await call(install, "GET", "/blocked-apps", {
      credential: install.owner,
    });
    expect(await list.json()).toMatchObject({
      items: [{ clientId: CLIENT_ID }],
    });
  });

  it(`above ${MAX_DOCUMENTS} make room, the ones known longest first, and never one in use or just fetched`, async () => {
    const install = await bootSignIn(dialect);
    await connected(install);
    // The oldest of all, and in use.
    await fetchedDaysAgo(install, 2);
    const older = Array.from({ length: MAX_DOCUMENTS }, (_, n) => clientOf(n));
    await known(install, older, ago(DAY));
    await known(install, [clientOf("x"), clientOf("y")], ago(MINUTE));

    // 1,003 in all: the three known longest that may go.
    expect(await forget(install)).toBeNull();
    const rest = await left(install);
    expect(rest).toHaveLength(MAX_DOCUMENTS);
    expect(older.filter(id => !rest.includes(id))).toEqual(older.slice(0, 3));

    // Everything just fetched: over the limit for now, and nothing goes.
    await known(install, [clientOf("z")], ago(MINUTE));
    await install.ctx.db
      .update(apps, { metadataFetchedAt: ago(MINUTE) })
      .where(eq(install.ctx.db.table(apps).kind, "metadata-document"));
    await forget(install);
    expect(await left(install)).toHaveLength(MAX_DOCUMENTS + 1);
  });

  it("look past a whole page still in use, and stop at the deadline with more to do", async () => {
    const install = await bootSignIn(dialect);
    const old = ago((KEEP_DAYS + 1) * DAY);
    const used = Array.from({ length: 100 }, (_, n) => clientOf(`used-${n}`));
    await known(install, used, old);
    await known(install, [clientOf("unused")], old);
    await install.ctx.db.insert(
      connections,
      used.map((clientId, n) => ({
        connectionId: `connection-${n}`,
        userId: install.ownerId,
        clientId,
        clientKey: clientKeyOf(clientId),
        appName: "Some App",
        level: "read",
        resource: "https://cms.example.com",
        createdAt: new Date(),
      }))
    );
    const stopped = await forget(install, ago(MINUTE));
    expect(stopped).not.toBeNull();
    expect(await left(install)).toHaveLength(101);
    expect(await forget(install)).toBeNull();
    expect(await left(install)).toEqual([...used].sort());
  });

  it("are forgotten when a sign-in fetches an app, which goes on whatever comes of it", async () => {
    const install = await bootSignIn(dialect);
    await known(install, [clientOf("old")], ago((KEEP_DAYS + 1) * DAY));
    expect((await look(install, await begin(install))).status).toBe(200);
    expect(await left(install)).toEqual([CLIENT_ID]);

    // Fetched again, while nothing can be forgotten.
    await fetchedDaysAgo(install, 2);
    const { limits } = install.ctx;
    if (limits === undefined) throw new Error("the plugin has no limits");
    vi.spyOn(limits, "reserve").mockResolvedValue({
      status: "admitted",
    } as Awaited<ReturnType<typeof limits.reserve>>);
    const waiting = await begin(install);
    const { db } = install.ctx;
    vi.spyOn(db, "delete").mockImplementation(() => {
      throw new Error("the database went away");
    });
    await known(install, [clientOf("old")], ago((KEEP_DAYS + 1) * DAY));
    install.fetchDocument.mockClear();
    expect((await look(install, waiting)).status).toBe(200);
    expect(install.fetchDocument).toHaveBeenCalledTimes(1);
  });

  it("forgotten while its details are being fetched is met again", async () => {
    const install = await bootSignIn(dialect);
    expect((await look(install, await begin(install))).status).toBe(200);
    await fetchedDaysAgo(install, KEEP_DAYS + 1);
    const { limits } = install.ctx;
    if (limits === undefined) throw new Error("the plugin has no limits");
    vi.spyOn(limits, "reserve").mockResolvedValue({
      status: "admitted",
    } as Awaited<ReturnType<typeof limits.reserve>>);
    const fetched = install.fetchDocument.getMockImplementation();
    install.fetchDocument.mockImplementationOnce(async (...asked) => {
      await forget(install);
      expect(await left(install)).toEqual([]);
      if (fetched === undefined) throw new Error("the fetcher answers nothing");
      return fetched(...asked);
    });
    expect((await look(install, await begin(install))).status).toBe(200);
    expect(await left(install)).toEqual([CLIENT_ID]);
  });

  it("connected in the moment they are forgotten are known again, and the connection works", async () => {
    const install = await bootSignIn(dialect);
    expect((await look(install, await begin(install))).status).toBe(200);
    const waiting = await begin(install);
    await fetchedDaysAgo(install, KEEP_DAYS + 1);
    const table = install.ctx.db.table(apps);
    // Its copy is still good, so allowing it fetches nothing.
    await install.ctx.db
      .update(apps, { metadataExpiresAt: soon() })
      .where(eq(table.clientKey, clientKeyOf(CLIENT_ID)));
    const [before] = await install.ctx.db.select(apps).all();
    const { db } = install.ctx;
    const remove = db.delete.bind(db);
    let code = "";
    vi.spyOn(db, "delete").mockImplementationOnce(definition => ({
      where: async condition => {
        code = appAnswer(await allow(install, waiting)).code ?? "";
        return remove(definition).where(condition);
      },
    }));
    expect(await forget(install)).toBeNull();
    expect(await db.select(apps).all()).toEqual([before]);
    expect((await exchange(install, code)).status).toBe(200);
  });

  it("are forgotten by the nightly job, and what it has no time for by the next, from where it stopped", async () => {
    const install = await bootSignIn(dialect);
    const many = Array.from({ length: 101 }, (_, n) => clientOf(n));
    await known(install, many, ago((KEEP_DAYS + 1) * DAY));
    const run = (job: JobDefinition, input: object, deadline: Date) =>
      job.handler(
        input as Parameters<JobDefinition["handler"]>[0],
        { now: new Date(), deadline } as Parameters<JobDefinition["handler"]>[1]
      );
    const job = forgetJob(() => install.ctx);
    /** What the runs queued so far go on from. */
    const queued = async () => {
      const rows = await install.handle.adapter.select<{ input: unknown }>(
        "nextly_jobs",
        { where: { and: [{ column: "slug", op: "=", value: job.slug }] } }
      );
      return rows.map(({ input }) =>
        typeof input === "string" ? (JSON.parse(input) as unknown) : input
      );
    };
    const rows = await install.ctx.db.select(apps).all();
    const ids = rows.map(row => row.id).sort();
    await run(job, {}, ago(MINUTE));
    expect(await left(install)).toHaveLength(1);
    expect(await queued()).toEqual([{ from: ids[99] }]);

    // One from the last id on finds nothing, wherever the rest are.
    await run(job, { from: ids[100] }, soon());
    expect(await left(install)).toHaveLength(1);
    await run(job, { from: ids[99] }, soon());
    expect(await left(install)).toEqual([]);
    expect(await queued()).toHaveLength(1);

    // Before the plugin has started, a run fails and is tried again.
    await expect(
      run(
        forgetJob(() => null),
        {},
        soon()
      )
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });
});
