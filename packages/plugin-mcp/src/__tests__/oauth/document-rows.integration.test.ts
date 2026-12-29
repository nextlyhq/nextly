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

const forget = (install: SignInInstall, deadline = soon()) =>
  forgetUnusedApps(install.ctx.db, new Date(), deadline);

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
    expect(await forget(install)).toBe(true);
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
    const stays = async (change: {
      createdAt?: Date;
      endsAt?: Date | null;
      endedAt?: Date;
    }) => {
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

  it(`are kept while they are among the ${MAX_DOCUMENTS} met last; older ones go, but none in use`, async () => {
    const install = await bootSignIn(dialect);
    await connected(install);
    // Met before all the others, and in use.
    await fetchedDaysAgo(install, 2);
    const others = Array.from({ length: MAX_DOCUMENTS }, (_, n) => clientOf(n));
    await known(install, others, ago(DAY));
    expect(await forget(install)).toBe(true);
    expect(await left(install)).toHaveLength(MAX_DOCUMENTS + 1);

    await known(install, [clientOf("x"), clientOf("y")], ago(DAY));
    expect(await forget(install)).toBe(true);
    const rest = await left(install);
    expect(rest).toHaveLength(MAX_DOCUMENTS + 1);
    expect(rest).toContain(CLIENT_ID);
    expect(others.filter(id => !rest.includes(id))).toEqual(others.slice(0, 2));

    // Older than the newest ones, but a sign-in may be under way for each.
    await install.ctx.db
      .update(apps, { metadataFetchedAt: ago(MINUTE) })
      .where(eq(install.ctx.db.table(apps).kind, "metadata-document"));
    await known(install, [clientOf("z")], ago(MINUTE));
    await forget(install);
    expect(await left(install)).toHaveLength(MAX_DOCUMENTS + 2);
  });

  it("older than those met last wait an hour after they were met, also with no copy kept", async () => {
    const install = await bootSignIn(dialect);
    await known(install, [clientOf("refused")], null, ago(MINUTE));
    const others = Array.from({ length: MAX_DOCUMENTS }, (_, n) => clientOf(n));
    await known(install, others, ago(DAY));
    await forget(install);
    expect(await left(install)).toHaveLength(MAX_DOCUMENTS + 1);
  });

  it("count among those met last with no copy kept of their details", async () => {
    const install = await bootSignIn(dialect);
    const others = Array.from({ length: MAX_DOCUMENTS }, (_, n) => clientOf(n));
    await known(install, others, ago(DAY));
    await known(install, [clientOf("refused")], null, ago(DAY));
    await forget(install);
    const rest = await left(install);
    expect(rest).toHaveLength(MAX_DOCUMENTS);
    expect(rest).not.toContain(clientOf(0));
  });

  it.each([MAX_DOCUMENTS - 1, MAX_DOCUMENTS])(
    "are none for their number while there are %i",
    async count => {
      const install = await bootSignIn(dialect);
      await known(
        install,
        Array.from({ length: count }, (_, n) => clientOf(n)),
        ago(DAY)
      );
      expect(await forget(install)).toBe(true);
      expect(await left(install)).toHaveLength(count);
    }
  );

  it("that are due take no place among those met last, so no other goes for them", async () => {
    const install = await bootSignIn(dialect);
    const others = Array.from({ length: MAX_DOCUMENTS }, (_, n) => clientOf(n));
    await known(install, others, ago(DAY));
    const due = Array.from({ length: 100 }, (_, n) => clientOf(`due-${n}`));
    await known(install, due, ago((KEEP_DAYS + 1) * DAY));
    expect(await forget(install)).toBe(true);
    expect(await left(install)).toEqual([...others].sort());
  });

  it("are the same ones for two runs at once", async () => {
    const install = await bootSignIn(dialect);
    const all = Array.from({ length: MAX_DOCUMENTS + 200 }, (_, n) =>
      clientOf(n)
    );
    await known(install, all, ago(DAY));
    // Neither deletes before both have read what to delete.
    let bothRead = () => {};
    const both = new Promise<void>(resolve => (bothRead = resolve));
    let reading = 0;
    const { db } = install.ctx;
    const remove = db.delete.bind(db);
    vi.spyOn(db, "delete").mockImplementation(definition => ({
      where: async condition => {
        reading += 1;
        if (reading === 2) bothRead();
        await both;
        return remove(definition).where(condition);
      },
    }));
    await Promise.all([forget(install), forget(install)]);
    expect(reading).toBeGreaterThanOrEqual(2);
    expect(await left(install)).toEqual(all.slice(200).sort());
  });

  it("are reached past any number in use, a page before the deadline is asked", async () => {
    const install = await bootSignIn(dialect);
    const old = ago((KEEP_DAYS + 1) * DAY);
    const used = Array.from({ length: 150 }, (_, n) => clientOf(`used-${n}`));
    await known(install, used, old);
    await known(
      install,
      Array.from({ length: 120 }, (_, n) => clientOf(n)),
      old
    );
    await connectedTo(install, used);
    expect(await forget(install, ago(MINUTE))).toBe(false);
    expect(await left(install)).toHaveLength(150 + 20);
    expect(await forget(install, ago(MINUTE))).toBe(true);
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
    expect(await forget(install)).toBe(true);
    expect(deletes()).toBe(1);
    expect(await left(install)).toEqual([CLIENT_ID]);
    // Written on the row itself, for a delete that began before the connection
    // was recorded and can't see it.
    const [app] = await install.ctx.db.select(apps).all();
    const connectedAt = app?.lastConnectedAt?.getTime() ?? 0;
    expect(Date.now() - connectedAt).toBeLessThan(MINUTE);
    expect((await exchange(install, code)).status).toBe(200);
  });

  it("deleted just before the connection is recorded take it back, and the app gets no code", async () => {
    const install = await bootSignIn(dialect);
    const waiting = await unusedButLooked(install);
    // The run finds the row unused, then waits to delete it until a sign-in
    // has checked the app; the sign-in goes on once the row is gone.
    let checked = () => {};
    const wasChecked = new Promise<void>(resolve => (checked = resolve));
    let found = () => {};
    const wasFound = new Promise<void>(resolve => (found = resolve));
    beforeDelete(install, async () => {
      found();
      await wasChecked;
    });
    const run = forget(install);
    await wasFound;
    const { recorder } = install;
    const record = recorder.record.bind(recorder);
    vi.spyOn(recorder, "record").mockImplementation(async (ctx, connection) => {
      checked();
      await run;
      expect(await left(install)).toEqual([]);
      await record(ctx, connection);
    });
    let code = "";
    const { auth } = install.ctx;
    auth.aiAppPasses = {
      ...install.passes,
      beginConsent: async (request, input) => {
        const consent = await install.passes.beginConsent(request, input);
        if (consent.ok) code = consent.grantCode;
        return consent;
      },
    };
    const answer = await allow(install, waiting);
    expect(codeOf(answer)).toBe("MCP_SIGN_IN_APP_UNKNOWN");
    expect(recorder.discarded).toHaveLength(1);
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
    expect(await forget(install)).toBe(true);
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

  it("are forgotten by the nightly job, and what it has no time for by the next", async () => {
    const install = await bootSignIn(dialect);
    const many = Array.from({ length: 101 }, (_, n) => clientOf(n));
    await known(install, many, ago((KEEP_DAYS + 1) * DAY));
    const run = (job: JobDefinition, deadline: Date) =>
      job.handler({}, { now: new Date(), deadline } as Parameters<
        JobDefinition["handler"]
      >[1]);
    const job = forgetJob(() => install.ctx);
    const queued = async () =>
      (
        await install.handle.adapter.select("nextly_jobs", {
          where: { and: [{ column: "slug", op: "=", value: job.slug }] },
        })
      ).length;
    await run(job, ago(MINUTE));
    expect(await left(install)).toHaveLength(1);
    expect(await queued()).toBe(1);
    await run(job, ago(MINUTE));
    expect(await left(install)).toEqual([]);
    expect(await queued()).toBe(1);

    // Before the plugin has started, a run fails and is tried again.
    await expect(
      run(
        forgetJob(() => null),
        soon()
      )
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });
});
