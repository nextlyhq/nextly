/**
 * The document soft lock against a REAL database.
 *
 * Only an integration test can establish any of this, because every question the
 * lock answers is answered by the database rather than by this code.
 *
 * First, that the table exists at all. It reaches a database through several
 * separate registries, and a miss in any one of them leaves every unit test
 * passing against a table no real installation has.
 *
 * Second, that expiry actually releases. A claim whose holder crashed is
 * takeable because a SQL comparison says so — on the database's clock, in the
 * dialect's own type. A unit test with a mocked transaction cannot tell a
 * working comparison from one that is `NULL` on one dialect and therefore never
 * true.
 *
 * Third, that the fences hold. A renewal or a release arriving from somebody who
 * no longer owns the row must change nothing, and that is a property of the
 * WHERE clause reaching a real row.
 *
 * Fourth, that a request to edit lapses. It is held on a lease of its own in a
 * nullable column, judged by a SQL comparison against a clock this code never
 * reads — and a comparison that is `NULL` rather than false on one dialect
 * would report somebody waiting on every document, forever, while every unit
 * test passed.
 *
 * Runs against whichever dialect the integration run configures; CI covers
 * SQLite, Postgres and MySQL.
 *
 * @module domains/document-lock/__tests__/document-lock-repository.integration.test
 */

import type {
  TransactionContext,
  TransactionOptions,
} from "@nextlyhq/adapter-drizzle/types";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../../config";
import { futureExpression } from "../../../database/lease-clock";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { DOCUMENT_LOCK_TABLE } from "../../../schemas/document-lock";
import {
  acquireDocumentLock,
  readDocumentLock,
  releaseDocumentLock,
  renewDocumentLock,
  sweepExpiredDocumentLocks,
  type DocumentLockClaimant,
} from "../document-lock-repository";
import { documentLockKey } from "../lock-key";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: "posts",
        status: true,
        fields: [text({ name: "title" })],
      }),
    ],
  });
  return current;
}

const DOC = {
  scopeKind: "collection",
  slug: "posts",
  entryId: "entry-1",
} as const;
const ADA: DocumentLockClaimant = {
  ownerId: "user-ada",
  ownerLabel: "Ada",
  actor: { type: "user", id: "user-ada" },
};
const GRACE: DocumentLockClaimant = {
  ownerId: "user-grace",
  ownerLabel: "Grace",
  actor: { type: "user", id: "user-grace" },
};
const LINUS: DocumentLockClaimant = {
  ownerId: "user-linus",
  ownerLabel: "Linus",
  actor: { type: "user", id: "user-linus" },
};

/**
 * The adapter, counting how often a transaction's work is run. A transaction
 * the database rolled back and that was run again counts each time, so a
 * conflict that a retry hides from the answers still shows here.
 */
function countingTries(adapter: TestNextly["adapter"]) {
  const count = { tries: 0 };
  const proxy = new Proxy(adapter, {
    get(target, prop) {
      if (prop === "transaction") {
        return <T>(
          work: (ctx: TransactionContext) => Promise<T>,
          options?: TransactionOptions
        ): Promise<T> =>
          target.transaction(ctx => {
            count.tries += 1;
            return work(ctx);
          }, options);
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { adapter: proxy, count };
}

/** Each call's answer, or the error it ended with, once all have ended. */
async function statusesOf(
  calls: ReadonlyArray<Promise<{ status: string }>>
): Promise<string[]> {
  const settled = await Promise.allSettled(calls);
  return settled.map(one =>
    one.status === "fulfilled" ? one.value.status : String(one.reason)
  );
}

/**
 * Push a claim's expiry into the past.
 *
 * Written with the SAME clock expression the repository writes expiries with,
 * given a negative offset, rather than a timestamp this test builds itself. A
 * hand-built instant would have to be correct in three dialects' types and time
 * zones, which is the exact problem the expression exists to solve — and a test
 * that solves it a second way can pass while the repository's version is broken.
 */
async function expireClaim(app: TestNextly): Promise<void> {
  const dialect = app.adapter.getCapabilities().dialect;
  const key = documentLockKey(DOC.scopeKind, DOC.slug, DOC.entryId);
  await app.adapter.transaction(async ctx => {
    await ctx.runStatement(
      sql`UPDATE ${sql.identifier(DOCUMENT_LOCK_TABLE)}
          SET ${sql.identifier("expires_at")} = ${futureExpression(dialect, -600)}
          WHERE ${sql.identifier("id")} = ${key}`
    );
  });
}

/**
 * Set a claim's remaining lease to a known number of seconds.
 *
 * The point is to make a RENEWAL observable. A claim taken a moment ago already
 * has nearly the full lease, so extending it changes the remaining span by an
 * amount too small to assert on — and a test that cannot see the extension
 * cannot tell a fenced heartbeat from an unfenced one.
 */
async function setRemaining(app: TestNextly, seconds: number): Promise<void> {
  const dialect = app.adapter.getCapabilities().dialect;
  const key = documentLockKey(DOC.scopeKind, DOC.slug, DOC.entryId);
  await app.adapter.transaction(async ctx => {
    await ctx.runStatement(
      sql`UPDATE ${sql.identifier(DOCUMENT_LOCK_TABLE)}
          SET ${sql.identifier("expires_at")} = ${futureExpression(dialect, seconds)}
          WHERE ${sql.identifier("id")} = ${key}`
    );
  });
}

/**
 * Push a standing request's own lease into the past.
 *
 * The requester going away is the case that matters and it cannot be staged any
 * other way: it is the ABSENCE of the beat that would have refreshed this, and a
 * test cannot wait 150 seconds for one not to arrive. Written with the same
 * clock expression the repository stamps it with, given a negative offset, for
 * the reason `expireClaim` gives.
 */
async function expireRequest(app: TestNextly): Promise<void> {
  const dialect = app.adapter.getCapabilities().dialect;
  const key = documentLockKey(DOC.scopeKind, DOC.slug, DOC.entryId);
  await app.adapter.transaction(async ctx => {
    await ctx.runStatement(
      sql`UPDATE ${sql.identifier(DOCUMENT_LOCK_TABLE)}
          SET ${sql.identifier("waiting_until")} = ${futureExpression(dialect, -600)}
          WHERE ${sql.identifier("id")} = ${key}`
    );
  });
}

describe.each(getConfiguredTestDialects())("document soft lock (%s)", d => {
  /** Acquire as `who`, failing loudly rather than returning an unusable token. */
  async function claim(
    app: TestNextly,
    who: typeof ADA
  ): Promise<{ token: string }> {
    const got = await acquireDocumentLock(app.adapter, DOC, who);
    if (got.status !== "acquired") {
      throw new Error(`expected to acquire, got ${got.status}`);
    }
    return { token: got.claimToken };
  }

  it("gives the first author the claim, and says how long it has", async () => {
    const app = await boot(d);
    const got = await acquireDocumentLock(app.adapter, DOC, ADA);

    expect(got.status).toBe("acquired");
    expect(got.holder.ownerId).toBe("user-ada");
    // A positive remaining span, computed by the database. Zero or negative
    // here would mean the expiry was written on a clock the comparison does not
    // read, which is the failure this whole design exists to prevent.
    expect(got.holder.expiresInSeconds).toBeGreaterThan(0);
    expect(got.holder.expiresInSeconds).toBeLessThanOrEqual(150);
  });

  it("refuses a second author and names who is editing", async () => {
    const app = await boot(d);
    await claim(app, ADA);

    const got = await acquireDocumentLock(app.adapter, DOC, GRACE);
    expect(got.status).toBe("held");
    // The label is what the interface renders. Returning only an id would make
    // the refusal unactionable for the person reading it.
    expect(got.holder.ownerLabel).toBe("Ada");
    expect(got.holder.ownerId).toBe("user-ada");
  });

  it("lets the SAME author re-acquire, so reopening a tab is not a conflict", async () => {
    const app = await boot(d);
    await claim(app, ADA);

    const again = await acquireDocumentLock(app.adapter, DOC, ADA);
    expect(again.status).toBe("acquired");
  });

  it("does not let one tab's release free the claim its own author holds in another", async () => {
    const app = await boot(d);
    const first = await claim(app, ADA);
    const second = await claim(app, ADA);
    expect(second.token).not.toBe(first.token);

    // The first tab closes. Fenced on OWNER alone this would delete the row the
    // second tab is editing under, leaving that tab believing it is protected
    // while anybody could take the document.
    await releaseDocumentLock(app.adapter, DOC, first.token);

    expect((await readDocumentLock(app.adapter, DOC))?.ownerId).toBe(
      "user-ada"
    );
    const beat = await renewDocumentLock(app.adapter, DOC, second.token);
    expect(beat.status).toBe("renewed");
  });

  it("ignores a heartbeat from a tab whose claim was replaced", async () => {
    const app = await boot(d);
    const first = await claim(app, ADA);
    await claim(app, ADA);

    const stale = await renewDocumentLock(app.adapter, DOC, first.token);
    expect(stale.status).toBe("lost");
  });

  it("hands an EXPIRED claim to the next author without asking for a takeover", async () => {
    const app = await boot(d);
    await claim(app, ADA);
    await expireClaim(app);

    // No takeover flag. A holder that crashed, closed the laptop or went
    // offline never releases, so expiry alone has to be enough — otherwise the
    // document stays locked by somebody who will never come back.
    const got = await acquireDocumentLock(app.adapter, DOC, GRACE);
    expect(got.status).toBe("acquired");
    expect(got.holder.ownerId).toBe("user-grace");
  });

  it("refuses to revive a claim whose lease already expired", async () => {
    const app = await boot(d);
    const ada = await claim(app, ADA);
    await expireClaim(app);

    // A delayed heartbeat arriving after expiry, before anyone else acquired.
    // Fenced on ownership alone this would extend the row by another full lease
    // and report success — resurrecting a claim that was already free, and
    // refusing the author who was about to take it.
    const beat = await renewDocumentLock(app.adapter, DOC, ada.token);
    expect(beat.status).toBe("lost");

    const next = await acquireDocumentLock(app.adapter, DOC, GRACE);
    expect(next.status).toBe("acquired");
  });

  it("reports nobody editing once a claim has expired", async () => {
    const app = await boot(d);
    await claim(app, ADA);
    expect(await readDocumentLock(app.adapter, DOC)).toBeDefined();

    await expireClaim(app);
    expect(await readDocumentLock(app.adapter, DOC)).toBeUndefined();
  });

  it("deletes lapsed claims when swept, so the table tracks documents open now", async () => {
    const app = await boot(d);
    await claim(app, ADA);
    await expireClaim(app);

    await sweepExpiredDocumentLocks(app.adapter);

    // Gone from the table, not merely hidden by the liveness test. Without the
    // sweep every document ever opened and abandoned would leave a row forever.
    const rows = await app.adapter.queryStatement<{ n: unknown }>(
      sql`SELECT COUNT(*) AS ${sql.identifier("n")}
          FROM ${sql.identifier(DOCUMENT_LOCK_TABLE)}`
    );
    expect(Number(rows[0]?.n)).toBe(0);
  });

  it("does not sweep a claim that is still live", async () => {
    const app = await boot(d);
    await claim(app, ADA);

    await sweepExpiredDocumentLocks(app.adapter);

    // The control for the case above: a sweep that deleted everything would
    // pass that test while destroying every active editing session.
    expect((await readDocumentLock(app.adapter, DOC))?.ownerId).toBe(
      "user-ada"
    );
  });

  it("takes a claim back with its own token, under a new one", async () => {
    const app = await boot(d);
    const lapsed = await claim(app, ADA);

    const got = await acquireDocumentLock(app.adapter, DOC, ADA, {
      reclaimToken: lapsed.token,
    });
    expect(got.status).toBe("acquired");
    if (got.status !== "acquired") return;
    // A new token, so a release still on its way with the old one deletes
    // nothing when it lands.
    expect(got.claimToken).not.toBe(lapsed.token);
    expect(
      (await renewDocumentLock(app.adapter, DOC, got.claimToken)).status
    ).toBe("renewed");
  });

  it("takes a document back with a reclaim when nobody holds it any more", async () => {
    const app = await boot(d);
    const lapsed = await claim(app, ADA);
    await expireClaim(app);

    const got = await acquireDocumentLock(app.adapter, DOC, ADA, {
      reclaimToken: lapsed.token,
    });
    expect(got.status).toBe("acquired");
  });

  it("refuses a reclaim while the same author's other tab holds the claim", async () => {
    const app = await boot(d);
    const lapsed = await claim(app, ADA);
    // The author opened the document in another tab meanwhile.
    const otherTab = await claim(app, ADA);

    const got = await acquireDocumentLock(app.adapter, DOC, ADA, {
      reclaimToken: lapsed.token,
    });
    // A plain claim of theirs would take it from that tab; a reclaim names
    // the claim it may replace, and that one is gone.
    expect(got.status).toBe("held");
    expect(got.holder.ownerId).toBe("user-ada");
    expect(
      (await renewDocumentLock(app.adapter, DOC, otherTab.token)).status
    ).toBe("renewed");
  });

  it("refuses a reclaim while a colleague holds the claim", async () => {
    const app = await boot(d);
    const lapsed = await claim(app, ADA);
    await expireClaim(app);
    await claim(app, GRACE);

    const got = await acquireDocumentLock(app.adapter, DOC, ADA, {
      reclaimToken: lapsed.token,
    });
    expect(got.status).toBe("held");
    expect(got.holder.ownerId).toBe("user-grace");
  });

  it("transfers the document on a deliberate takeover", async () => {
    const app = await boot(d);
    await claim(app, ADA);

    const stolen = await acquireDocumentLock(app.adapter, DOC, GRACE, {
      takeover: true,
    });
    expect(stolen.status).toBe("acquired");
    expect(stolen.holder.ownerId).toBe("user-grace");
    expect((await readDocumentLock(app.adapter, DOC))?.ownerLabel).toBe(
      "Grace"
    );
  });

  it("tells the ousted author it lost the claim, and to whom", async () => {
    const app = await boot(d);
    const ada = await claim(app, ADA);
    await acquireDocumentLock(app.adapter, DOC, GRACE, { takeover: true });

    const beat = await renewDocumentLock(app.adapter, DOC, ada.token);
    expect(beat.status).toBe("lost");
    // Naming the new holder is what lets the interface say "Grace took over"
    // rather than only that something happened.
    expect(beat.holder?.ownerId).toBe("user-grace");
  });

  it("reports a lapsed claim as lost with NOBODY holding it", async () => {
    const app = await boot(d);
    const ada = await claim(app, ADA);
    await releaseDocumentLock(app.adapter, DOC, ada.token);

    const beat = await renewDocumentLock(app.adapter, DOC, ada.token);
    expect(beat.status).toBe("lost");
    // Absent rather than present-and-empty. "Nobody has it" leads the editor to
    // offer resuming; "Grace has it" leads it to offer requesting access, and
    // collapsing the two makes one of those wrong.
    expect(beat.holder).toBeUndefined();
  });

  it("does not let a heartbeat from a non-owner extend the owner's claim", async () => {
    const app = await boot(d);
    await claim(app, ADA);
    // Wind the lease down first. Asserting on the OWNER after an unfenced
    // renewal proves nothing — an unfenced UPDATE sets `expires_at` and leaves
    // `owner_id` alone, so Ada still owns it either way and the defect is
    // invisible. What an unfenced renewal actually does is extend a lease
    // Grace does not hold, and only the remaining span shows that.
    await setRemaining(app, 30);

    const beat = await renewDocumentLock(app.adapter, DOC, "not-a-real-token");
    expect(beat.status).toBe("lost");

    const held = await readDocumentLock(app.adapter, DOC);
    expect(held?.ownerId).toBe("user-ada");
    // Still the wound-down lease. Unfenced, this would have jumped back to the
    // full 150 seconds on a heartbeat from somebody with no claim at all.
    expect(held?.expiresInSeconds).toBeLessThanOrEqual(30);
  });

  it("tells how long it is held, which a heartbeat doesn't start again", async () => {
    const app = await boot(d);
    const { token } = await claim(app, ADA);
    const read = async () =>
      (await readDocumentLock(app.adapter, DOC))?.heldForSeconds ?? -1;
    expect(await read()).toBeGreaterThanOrEqual(0);
    await new Promise(done => setTimeout(done, 2_100));
    await renewDocumentLock(app.adapter, DOC, token);
    expect(await read()).toBeGreaterThanOrEqual(1);
    expect(await read()).toBeLessThan(30);
  });

  it("does not let a non-owner release somebody else's claim", async () => {
    const app = await boot(d);
    await claim(app, ADA);

    await releaseDocumentLock(app.adapter, DOC, "not-a-real-token");
    expect((await readDocumentLock(app.adapter, DOC))?.ownerId).toBe(
      "user-ada"
    );
  });

  it("frees the document when its owner releases it", async () => {
    const app = await boot(d);
    const ada = await claim(app, ADA);
    await releaseDocumentLock(app.adapter, DOC, ada.token);

    expect(await readDocumentLock(app.adapter, DOC)).toBeUndefined();
    const next = await acquireDocumentLock(app.adapter, DOC, GRACE);
    expect(next.status).toBe("acquired");
  });

  it("tells the holder somebody is waiting, once somebody asks", async () => {
    const app = await boot(d);
    const ada = await claim(app, ADA);

    // The control, and the reason it is the first assertion: a column whose
    // comparison came back NULL rather than false would report a waiting
    // colleague here, on a document nobody has asked for.
    const quiet = await renewDocumentLock(app.adapter, DOC, ada.token);
    expect(quiet).toMatchObject({ status: "renewed", waiting: false });

    // A refused poll on its own is NOT an ask. Every locked-out editor sends one
    // every beat, so a stamp on this path would mean the holder is nudged by
    // anybody who merely opened the document to read it.
    await acquireDocumentLock(app.adapter, DOC, GRACE);
    const still = await renewDocumentLock(app.adapter, DOC, ada.token);
    expect(still).toMatchObject({ status: "renewed", waiting: false });

    const asked = await acquireDocumentLock(app.adapter, DOC, GRACE, {
      requestAccess: true,
    });
    // Held, still. The whole point is that asking moves nothing.
    expect(asked).toMatchObject({ status: "held", waiting: true });
    expect((await readDocumentLock(app.adapter, DOC))?.ownerId).toBe(
      "user-ada"
    );

    const beat = await renewDocumentLock(app.adapter, DOC, ada.token);
    expect(beat).toMatchObject({ status: "renewed", waiting: true });
  });

  it("stops telling the holder once the waiting editor has gone", async () => {
    const app = await boot(d);
    const ada = await claim(app, ADA);
    await acquireDocumentLock(app.adapter, DOC, GRACE, { requestAccess: true });

    // Grace closes the tab, so nothing refreshes the request. Without a lease of
    // its own the mark would outlive her by as long as Ada keeps working, and
    // Ada would be nudged indefinitely on behalf of somebody who left.
    await expireRequest(app);

    const beat = await renewDocumentLock(app.adapter, DOC, ada.token);
    expect(beat).toMatchObject({ status: "renewed", waiting: false });
  });

  it("carries a still-waiting editor forward rather than refusing the repeat", async () => {
    const app = await boot(d);
    const ada = await claim(app, ADA);
    await acquireDocumentLock(app.adapter, DOC, GRACE, { requestAccess: true });
    await expireRequest(app);

    // The same beat that would have kept it alive, arriving after it lapsed.
    // A second ask has to be accepted for the mark to be refreshable at all --
    // and "still waiting" is what every beat after the first one says.
    const again = await acquireDocumentLock(app.adapter, DOC, GRACE, {
      requestAccess: true,
    });
    expect(again).toMatchObject({ status: "held", waiting: true });

    const beat = await renewDocumentLock(app.adapter, DOC, ada.token);
    expect(beat).toMatchObject({ status: "renewed", waiting: true });
  });

  it("records no request against the editor that WINS the document", async () => {
    const app = await boot(d);

    // Nobody holds it, so this ask is answered by the document itself. Stamping
    // the row on the way past would leave a fresh claim carrying a request
    // against itself, and its holder told on the next beat that they are
    // waiting for a document they are editing.
    const got = await acquireDocumentLock(app.adapter, DOC, ADA, {
      requestAccess: true,
    });
    expect(got.status).toBe("acquired");
    if (got.status !== "acquired") throw new Error("unreachable");

    const beat = await renewDocumentLock(app.adapter, DOC, got.claimToken);
    expect(beat).toMatchObject({ status: "renewed", waiting: false });
  });

  it("clears a request when the document changes hands", async () => {
    const app = await boot(d);
    await claim(app, ADA);
    await acquireDocumentLock(app.adapter, DOC, GRACE, { requestAccess: true });

    // Grace stops waiting by taking it. A request is about the claim it was made
    // against, so it must not survive into the next one -- otherwise the new
    // holder is told on their first beat that somebody wants the document they
    // just took, naming a queue that does not exist.
    const stolen = await acquireDocumentLock(app.adapter, DOC, GRACE, {
      takeover: true,
    });
    expect(stolen.status).toBe("acquired");
    if (stolen.status !== "acquired") throw new Error("unreachable");

    const beat = await renewDocumentLock(app.adapter, DOC, stolen.claimToken);
    expect(beat).toMatchObject({ status: "renewed", waiting: false });
  });

  it("leaves no request behind on a document whose claim was swept", async () => {
    const app = await boot(d);
    await claim(app, ADA);
    await acquireDocumentLock(app.adapter, DOC, GRACE, { requestAccess: true });
    await expireClaim(app);
    await sweepExpiredDocumentLocks(app.adapter);

    // The row is gone, so the request went with it. Grace now takes the document
    // outright, and her own beat must not report her as somebody waiting for it.
    const got = await acquireDocumentLock(app.adapter, DOC, GRACE);
    expect(got.status).toBe("acquired");
    if (got.status !== "acquired") throw new Error("unreachable");
    const beat = await renewDocumentLock(app.adapter, DOC, got.claimToken);
    expect(beat).toMatchObject({ status: "renewed", waiting: false });
  });

  it("gives the document to exactly one of two simultaneous first claims", async () => {
    const app = await boot(d);

    // Both find no row and both insert. The loser must not raise: on PostgreSQL
    // a unique-violation aborts the whole transaction, so a caught constraint
    // error would leave the read that reports the winner failing with 25P02.
    const [first, second] = await Promise.all([
      acquireDocumentLock(app.adapter, DOC, ADA),
      acquireDocumentLock(app.adapter, DOC, GRACE),
    ]);

    const outcomes = [first.status, second.status].sort();
    expect(outcomes).toEqual(["acquired", "held"]);
  });

  it("tells everyone who asks at once for a held document that it is held, and renews its holder", async () => {
    const app = await boot(d);

    // Several documents, so one lucky order of arrival proves nothing.
    for (const entryId of ["entry-1", "entry-2", "entry-3", "entry-4"]) {
      const doc = { ...DOC, entryId };
      const ada = await acquireDocumentLock(app.adapter, doc, ADA);
      if (ada.status !== "acquired") throw new Error("Ada got no claim");

      const { adapter, count } = countingTries(app.adapter);
      const answers = await statusesOf([
        acquireDocumentLock(adapter, doc, GRACE),
        acquireDocumentLock(adapter, doc, GRACE),
        acquireDocumentLock(adapter, doc, LINUS, { requestAccess: true }),
        renewDocumentLock(adapter, doc, ada.claimToken),
      ]);

      expect(answers).toEqual(["held", "held", "held", "renewed"]);
      // Waiting in turn, not colliding and being run again: one try each.
      expect(count.tries).toBe(4);
    }
  });

  it("gives a lapsed claim to exactly one of two who ask at once", async () => {
    const app = await boot(d);
    await acquireDocumentLock(app.adapter, DOC, ADA);
    await expireClaim(app);

    const { adapter, count } = countingTries(app.adapter);
    const answers = await statusesOf([
      acquireDocumentLock(adapter, DOC, GRACE),
      acquireDocumentLock(adapter, DOC, LINUS),
    ]);

    expect(answers.sort()).toEqual(["acquired", "held"]);
    expect(count.tries).toBe(2);
  });
});
