/**
 * Forgetting apps nobody uses, on every configured dialect: which rows go and
 * which stay, what stands without its row, and what sets it off.
 */
import type { JobDefinition } from "@nextlyhq/plugin-sdk";
import { eq, gte } from "@nextlyhq/plugin-sdk/db";
import { getConfiguredTestDialects } from "@nextlyhq/plugin-sdk/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { addAppByHand, removeAppByHand } from "../../oauth/apps-by-hand";
import {
  forgetJob,
  forgetUnusedApps,
  KEEP_DAYS,
  MAX_DOCUMENTS,
  type Place,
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
  REDIRECT,
  refresh,
  standing,
  type SignInInstall,
  VERIFIER,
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

/**
 * Run `first` before the next delete of apps is carried out. Answers how many
 * deletes of apps have been asked for.
 */
function beforeDelete(
  install: SignInInstall,
  first: () => Promise<void>
): () => number {
  const { db } = install.ctx;
  const remove = db.delete.bind(db);
  let asked = 0;
  vi.spyOn(db, "delete").mockImplementation(definition => ({
    where: async condition => {
      if ((definition as unknown) === apps) {
        asked += 1;
        if (asked === 1) await first();
      }
      return remove(definition).where(condition);
    },
  }));
  return () => asked;
}

/**
 * A request to connect an app the clean-up would forget, whose copy is still
 * good, so that allowing it fetches nothing.
 */
async function unusedButLooked(install: SignInInstall): Promise<string> {
  const waiting = await begin(install);
  expect((await look(install, waiting)).status).toBe(200);
  await fetchedDaysAgo(install, KEEP_DAYS + 1);
  await install.ctx.db
    .update(apps, { metadataExpiresAt: soon() })
    .where(eq(install.ctx.db.table(apps).clientKey, clientKeyOf(CLIENT_ID)));
  return waiting;
}

const forget = (install: SignInInstall, deadline = soon(), from?: Place) =>
  forgetUnusedApps(install.ctx.db, new Date(), deadline, from);

/** A connection of the owner's to each of these apps, which may stand. */
async function connectedTo(
  install: SignInInstall,
  clientIds: readonly string[]
): Promise<void> {
  await install.ctx.db.insert(
    connections,
    clientIds.map((clientId, n) => ({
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
}

/** The ids of the rows, in the order a run looks at them. */
async function idsInOrder(install: SignInInstall): Promise<string[]> {
  const rows = await install.ctx.db.select(apps).all();
  return rows.map(row => row.id).sort();
}

/** Let the app's row look last fetched, connected and first met `days` ago. */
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
      lastConnectedAt: at,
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
    // Just met, though no copy of its details is kept.
    await known(install, [clientOf("refused")], null, ago(MINUTE));
    await forget(install);
    expect(await left(install)).toHaveLength(MAX_DOCUMENTS + 2);
  });

  it("that are due count towards what is over the limit", async () => {
    const install = await bootSignIn(dialect);
    const due = [clientOf("due-1"), clientOf("due-2")];
    await known(install, due, ago((KEEP_DAYS + 1) * DAY));
    const others = Array.from({ length: MAX_DOCUMENTS + 1 }, (_, n) =>
      clientOf(n)
    );
    await known(install, others, ago(DAY));
    // Three over: the two that are due, and one more.
    await forget(install);
    const rest = await left(install);
    expect(rest).toHaveLength(MAX_DOCUMENTS);
    expect([...due, ...others].filter(id => !rest.includes(id))).toEqual([
      ...due,
      clientOf(0),
    ]);
  });

  it("that are due go first, and the others only if there are too many without them", async () => {
    const install = await bootSignIn(dialect);
    // Known longest, and not due.
    const others = Array.from({ length: MAX_DOCUMENTS }, (_, n) => clientOf(n));
    await known(install, others, ago(DAY));
    const due = Array.from({ length: 100 }, (_, n) => clientOf(`due-${n}`));
    await known(install, due, ago((KEEP_DAYS + 1) * DAY));
    expect(await forget(install)).toBeNull();
    expect(await left(install)).toEqual([...others].sort());
  });

  it("above the limit go on from where a run stopped, counted again", async () => {
    const install = await bootSignIn(dialect);
    const { db } = install.ctx;
    const others = Array.from({ length: MAX_DOCUMENTS + 150 }, (_, n) =>
      clientOf(n)
    );
    await known(install, others, ago(DAY));
    const ids = await idsInOrder(install);
    const stopAtOnce = ago(MINUTE);

    // Nothing is due: it stops between the two passes.
    const between = await forget(install, stopAtOnce);
    expect(between).toEqual({ pass: "surplus", after: "" });
    expect(await left(install)).toHaveLength(others.length);
    const within = await forget(install, stopAtOnce, between ?? undefined);
    expect(within).toEqual({ pass: "surplus", after: ids[99] });
    expect(await idsInOrder(install)).toEqual(ids.slice(100));

    // 50 are over still. 30 go otherwise, and so only 20 more.
    await db
      .delete(apps)
      .where(gte(db.table(apps).id, ids[others.length - 30] ?? ""));
    expect(await forget(install, soon(), within ?? undefined)).toBeNull();
    expect(await idsInOrder(install)).toEqual(
      ids.slice(120, others.length - 30)
    );
  });

  it("above the limit are the ones known longest that nobody uses", async () => {
    const install = await bootSignIn(dialect);
    const others = Array.from({ length: MAX_DOCUMENTS + 60 }, (_, n) =>
      clientOf(n)
    );
    await known(install, others, ago(DAY));
    // More than a page of the oldest are in use, and one is not.
    const [free, ...used] = others.slice(0, 121);
    await connectedTo(install, used);
    expect(await forget(install)).toBeNull();
    const rest = new Set(await left(install));
    expect(others.filter(id => !rest.has(id))).toEqual([
      free,
      ...others.slice(121, 180),
    ]);
  });

  it("look past a whole page still in use, and stop at the deadline with more to do", async () => {
    const install = await bootSignIn(dialect);
    const old = ago((KEEP_DAYS + 1) * DAY);
    const used = Array.from({ length: 100 }, (_, n) => clientOf(`used-${n}`));
    await known(install, used, old);
    await known(install, [clientOf("unused")], old);
    await connectedTo(install, used);
    const ids = await idsInOrder(install);
    const stopped = await forget(install, ago(MINUTE));
    expect(stopped).toEqual({ pass: "due", after: ids[99] });
    expect(await left(install)).toHaveLength(101);
    expect(await forget(install, soon(), stopped ?? undefined)).toBeNull();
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

  it("connected between being read as unused and deleted stay, and the connection works", async () => {
    const install = await bootSignIn(dialect);
    const waiting = await unusedButLooked(install);
    let code = "";
    const deletes = beforeDelete(install, async () => {
      code = appAnswer(await allow(install, waiting)).code ?? "";
    });
    expect(await forget(install)).toBeNull();
    expect(deletes()).toBe(1);
    expect(await left(install)).toEqual([CLIENT_ID]);
    expect((await exchange(install, code)).status).toBe(200);
  });

  it("deleted while an app's pass is being made take the connection back, and the app gets no code", async () => {
    const install = await bootSignIn(dialect);
    const waiting = await unusedButLooked(install);
    // The run reads the row as unused, then waits to delete it until the pass
    // is made; the sign-in goes on once the row is gone.
    let passMade = () => {};
    const made = new Promise<void>(resolve => (passMade = resolve));
    let read = () => {};
    const wasRead = new Promise<void>(resolve => (read = resolve));
    beforeDelete(install, async () => {
      read();
      await made;
    });
    const run = forget(install);
    await wasRead;
    const { auth } = install.ctx;
    let code = "";
    auth.aiAppPasses = {
      ...install.passes,
      beginConsent: async (request, input) => {
        const consent = await install.passes.beginConsent(request, input);
        if (consent.ok) code = consent.grantCode;
        passMade();
        await run;
        return consent;
      },
    };
    const answer = await allow(install, waiting);
    expect(codeOf(answer)).toBe("MCP_SIGN_IN_APP_UNKNOWN");
    expect(await left(install)).toEqual([]);
    expect(install.recorder.discarded).toHaveLength(1);
    expect(code).not.toBe("");
    const pass = await install.passes.issue(code, {
      clientId: CLIENT_ID,
      redirectUri: REDIRECT,
      codeVerifier: VERIFIER,
    });
    expect(pass.ok).toBe(false);
  });

  it("lose no app in use when a delete fails, also after it was carried out", async () => {
    const install = await bootSignIn(dialect);
    const { refreshToken } = await connected(install);
    await fetchedDaysAgo(install, 80);
    const { db } = install.ctx;
    const remove = db.delete.bind(db);
    for (const carriedOut of [false, true]) {
      await known(
        install,
        [clientOf(`old-${String(carriedOut)}`)],
        ago((KEEP_DAYS + 1) * DAY)
      );
      vi.spyOn(db, "delete").mockImplementationOnce(definition => ({
        where: async condition => {
          if (carriedOut) await remove(definition).where(condition);
          throw new Error("the database went away");
        },
      }));
      await expect(forget(install)).rejects.toThrow("went away");
      expect(await left(install)).toContain(CLIENT_ID);
    }
    expect((await refresh(install, refreshToken)).status).toBe(200);
  });

  it("take one delete for a page, however many are in it", async () => {
    const install = await bootSignIn(dialect);
    const old = Array.from({ length: 150 }, (_, n) => clientOf(n));
    await known(install, old, ago((KEEP_DAYS + 1) * DAY));
    const deletes = beforeDelete(install, async () => {});
    expect(await forget(install)).toBeNull();
    expect(await left(install)).toEqual([]);
    expect(deletes()).toBe(2);
  });

  it("stay for an hour after they were connected, though the connection has ended", async () => {
    const install = await bootSignIn(dialect);
    await known(install, [clientOf("ended")], ago((KEEP_DAYS + 1) * DAY));
    const connectedAt = async (lastConnectedAt: Date) => {
      await install.ctx.db
        .update(apps, { lastConnectedAt })
        .where(eq(install.ctx.db.table(apps).kind, "metadata-document"));
      await forget(install);
      return (await left(install)).length;
    };
    expect(await connectedAt(ago(50 * MINUTE))).toBe(1);
    expect(await connectedAt(ago(70 * MINUTE))).toBe(0);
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
    const ids = await idsInOrder(install);
    await run(job, {}, ago(MINUTE));
    expect(await left(install)).toHaveLength(1);
    expect(await queued()).toEqual([{ pass: "due", after: ids[99] }]);

    // One from the last id on finds nothing, wherever the rest are.
    await run(job, { pass: "due", after: ids[100] }, soon());
    expect(await left(install)).toHaveLength(1);
    await run(job, { pass: "due", after: ids[99] }, soon());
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
