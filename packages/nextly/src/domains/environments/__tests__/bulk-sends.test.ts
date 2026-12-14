/**
 * Bulk and scheduled sends a feature declares (a newsletter, a campaign),
 * with the site's `nextly_meta` stood in by a fake:
 *
 * - declared on a production site that is not held, the answer is to send it
 *   now, and nothing is held;
 * - declared anywhere else, or on a held site, it is held once, however
 *   often it is declared, under one of the site's own keys;
 * - a declaration with no release declared for its kind, or a malformed one,
 *   is refused;
 * - a release while the site is held is refused and changes nothing; one
 *   that is allowed takes it off the list, hands it to its declarer's release
 *   and records who released it; a release that fails puts it back;
 * - a discard takes it off the list in one transaction with its activity
 *   row, and tells its declarer;
 * - what waits counts the held sends by their declarers' words, and each
 *   kind of side effect a plugin holds, leaving out one whose count fails.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors";
import { isSiteOwnMetaKey } from "../../meta";
import { fakeMeta } from "../../usage-data/__tests__/fake-meta";

const recorded = vi.hoisted(() => ({
  rows: [] as Array<{ outcome: string; title: string; tx: unknown }>,
}));

vi.mock("../settings/activity", () => ({
  recordHeldSendOutcome: async (
    input: { outcome: string; send: { title: string } },
    tx?: unknown
  ) => {
    recorded.rows.push({
      outcome: input.outcome,
      title: input.send.title,
      tx,
    });
  },
}));

import { discardHeldSend, releaseHeldSend } from "../bulk-sends/decide";
import { declareBulkSend, sendsNowIn } from "../bulk-sends/declare";
import {
  registerBulkSendKind,
  registerHeldKind,
  type BulkSendHandlers,
  type HeldSendForDeclarer,
} from "../bulk-sends/registry";
import {
  claimHeldSend,
  HELD_SEND_PREFIX,
  listHeldSends,
} from "../bulk-sends/store";
import { declaredWaiting } from "../bulk-sends/waiting";

const OWNER = "newsletters";
const ACTOR = { type: "user" as const, id: "user-sara" };
const NOW = new Date("2026-12-14T10:00:00.000Z");
const DECEMBER = {
  kind: "newsletter",
  ref: "issue-2026-12",
  title: "December newsletter",
  recipients: 2140,
  dueAt: new Date("2026-12-06T09:00:00.000Z"),
};

/** The fake `nextly_meta`, with the prefix read the list needs. */
function heldMeta() {
  const meta = fakeMeta();
  return Object.assign(meta, {
    entriesWithPrefix: vi.fn(async (prefix: string) =>
      [...meta.rows]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, raw]) => ({ key, value: JSON.parse(raw) as unknown }))
    ),
  });
}

/** A release and a discard that keep what they were handed. */
function newsletterKind(): BulkSendHandlers & {
  released: HeldSendForDeclarer[];
  discarded: HeldSendForDeclarer[];
} {
  const released: HeldSendForDeclarer[] = [];
  const discarded: HeldSendForDeclarer[] = [];
  return {
    released,
    discarded,
    words: { one: "newsletter", other: "newsletters" },
    release: async send => {
      released.push(send);
    },
    discard: async send => {
      discarded.push(send);
    },
  };
}

let undo: Array<() => void> = [];

beforeEach(() => {
  for (const each of undo) each();
  undo = [];
  recorded.rows = [];
});

/** Declare `declaration` on a site that sends now or holds. */
function declareOn(
  meta: ReturnType<typeof heldMeta>,
  sendsNow: boolean,
  declaration: Parameters<typeof declareBulkSend>[2] = DECEMBER
) {
  return declareBulkSend(
    { meta, sendsNow: async () => sendsNow, now: () => NOW },
    OWNER,
    declaration
  );
}

/** What releasing and discarding read, on a site held or not. */
function decideDeps(meta: ReturnType<typeof heldMeta>, held: boolean) {
  return {
    meta,
    held: async () => held,
    transaction: async <T>(work: (tx: unknown) => Promise<T>) =>
      work("the-transaction"),
    logger: { warn: vi.fn() },
  };
}

describe("whether a site sends a declared send now", () => {
  it("only on production, and only while it is not held", () => {
    expect(sendsNowIn({ environment: "production" }, { held: false })).toBe(
      true
    );
    expect(sendsNowIn({ environment: "production" }, { held: true })).toBe(
      false
    );
    for (const environment of ["local", "staging"] as const) {
      expect(sendsNowIn({ environment }, { held: false })).toBe(false);
      expect(sendsNowIn({ environment }, { held: true })).toBe(false);
    }
  });
});

describe("declaring a bulk or scheduled send", () => {
  it("is answered to send it now on a production site that is not held, holding nothing", async () => {
    undo.push(registerBulkSendKind(OWNER, "newsletter", newsletterKind()));
    const meta = heldMeta();

    expect(await declareOn(meta, true)).toEqual({ held: false });
    expect(meta.rows.size).toBe(0);
  });

  it("is held once anywhere else, however often it is declared, under one of the site's own keys", async () => {
    undo.push(registerBulkSendKind(OWNER, "newsletter", newsletterKind()));
    const meta = heldMeta();

    const first = await declareOn(meta, false);
    const again = await declareOn(meta, false);

    expect(first).toEqual({ held: true, id: expect.any(String) });
    expect(again).toEqual(first);
    expect([...meta.rows.keys()]).toHaveLength(1);
    const [key] = meta.rows.keys();
    expect(key.startsWith(HELD_SEND_PREFIX)).toBe(true);
    expect(isSiteOwnMetaKey(key)).toBe(true);
    expect(await listHeldSends(meta)).toEqual([
      {
        id: first.held ? first.id : "",
        owner: OWNER,
        kind: "newsletter",
        ref: "issue-2026-12",
        title: "December newsletter",
        recipients: 2140,
        dueAt: DECEMBER.dueAt,
        heldAt: NOW,
      },
    ]);
  });

  it("stays held on a site that sends now, where the same send already waits for a person", async () => {
    undo.push(registerBulkSendKind(OWNER, "newsletter", newsletterKind()));
    const meta = heldMeta();
    // Held while the site was held, or before it was production.
    const held = await declareOn(meta, false);

    // Declared again once the site sends normally: still the person's to
    // release or discard, never sent behind their back.
    expect(await declareOn(meta, true)).toEqual(held);
    expect(await listHeldSends(meta)).toHaveLength(1);
    // Another send is sent now, as before.
    expect(
      await declareOn(meta, true, { ...DECEMBER, ref: "issue-2027-01" })
    ).toEqual({ held: false });
  });

  it("holds two sends apart whatever their kind and reference hold, a separator included", async () => {
    // Two kinds of one plugin, and two references that would read alike were
    // the three only joined by a separator either may hold.
    undo.push(registerBulkSendKind(OWNER, "a", newsletterKind()));
    undo.push(registerBulkSendKind(OWNER, "a\u0000b", newsletterKind()));
    const meta = heldMeta();

    const first = await declareOn(meta, false, {
      ...DECEMBER,
      kind: "a",
      ref: "b\u0000c",
    });
    const second = await declareOn(meta, false, {
      ...DECEMBER,
      kind: "a\u0000b",
      ref: "c",
    });

    expect(second).not.toEqual(first);
    expect(await listHeldSends(meta)).toHaveLength(2);
  });

  it("is refused where its kind has no release declared, and where it is malformed", async () => {
    const meta = heldMeta();
    await expect(declareOn(meta, false)).rejects.toThrow(
      /No release is declared for bulk sends of kind "newsletter"/
    );
    undo.push(registerBulkSendKind(OWNER, "newsletter", newsletterKind()));
    await expect(
      declareOn(meta, false, { ...DECEMBER, title: " ", recipients: -1 })
    ).rejects.toBeInstanceOf(NextlyError);
    expect(meta.rows.size).toBe(0);
  });
});

describe("releasing and discarding a held send", () => {
  it("refuses a release while the site is held, and leaves the send held", async () => {
    const kind = newsletterKind();
    undo.push(registerBulkSendKind(OWNER, "newsletter", kind));
    const meta = heldMeta();
    const held = await declareOn(meta, false);
    if (!held.held) throw new Error("expected it held");

    await expect(
      releaseHeldSend(decideDeps(meta, true), held.id, ACTOR)
    ).rejects.toThrow("Nothing can be released while the site is held.");
    expect(kind.released).toEqual([]);
    expect(await listHeldSends(meta)).toHaveLength(1);
    expect(recorded.rows).toEqual([]);
  });

  it("hands a release to its declarer, takes it off the list and records who released it", async () => {
    const kind = newsletterKind();
    undo.push(registerBulkSendKind(OWNER, "newsletter", kind));
    const meta = heldMeta();
    const held = await declareOn(meta, false);
    if (!held.held) throw new Error("expected it held");

    await releaseHeldSend(decideDeps(meta, false), held.id, ACTOR);

    expect(kind.released).toEqual([
      {
        ref: "issue-2026-12",
        kind: "newsletter",
        title: "December newsletter",
        recipients: 2140,
        dueAt: DECEMBER.dueAt,
      },
    ]);
    expect(await listHeldSends(meta)).toEqual([]);
    expect(recorded.rows).toEqual([
      {
        outcome: "held-send-released",
        title: "December newsletter",
        tx: undefined,
      },
    ]);
    // Released once: a second release finds nothing held.
    await expect(
      releaseHeldSend(decideDeps(meta, false), held.id, ACTOR)
    ).rejects.toThrow("That send isn't held any more.");
    expect(kind.released).toHaveLength(1);
  });

  it("keeps a send claimed while its release runs: declared again meanwhile, it is not held twice, and a second release finds nothing", async () => {
    const meta = heldMeta();
    let held: Awaited<ReturnType<typeof declareOn>> | undefined;
    const during: Array<{ declared: unknown; listed: number; again: unknown }> =
      [];
    const kind = newsletterKind();
    undo.push(
      registerBulkSendKind(OWNER, "newsletter", {
        ...kind,
        release: async send => {
          // The plugin's own schedule declares the same issue again, and a
          // second person presses Release, while this one is still sending.
          const declared = await declareOn(meta, false);
          const again = await releaseHeldSend(
            decideDeps(meta, false),
            held && held.held ? held.id : "",
            ACTOR
          ).catch((error: Error) => error.message);
          during.push({
            declared,
            listed: (await listHeldSends(meta)).length,
            again,
          });
          await kind.release(send);
        },
      })
    );
    held = await declareOn(meta, false);
    if (!held.held) throw new Error("expected it held");

    await releaseHeldSend(decideDeps(meta, false), held.id, ACTOR);

    expect(during).toEqual([
      {
        declared: { held: true, id: held.id },
        listed: 0,
        again: "That send isn't held any more.",
      },
    ]);
    expect(kind.released).toHaveLength(1);
    expect(await listHeldSends(meta)).toEqual([]);
    expect(meta.rows.size).toBe(0);
  });

  it("lets a release's claim lapse, so a send a stopped process was releasing is held again", async () => {
    undo.push(registerBulkSendKind(OWNER, "newsletter", newsletterKind()));
    const meta = heldMeta();
    const held = await declareOn(meta, false);
    if (!held.held) throw new Error("expected it held");
    const began = new Date("2026-12-14T11:00:00.000Z");
    const minutes = (n: number) => new Date(began.getTime() + n * 60_000);

    expect(await claimHeldSend(meta, held.id, began)).not.toBeNull();

    // Within the claim: not listed, and neither claimed again nor discarded.
    expect(await listHeldSends(meta, minutes(1))).toEqual([]);
    expect(await claimHeldSend(meta, held.id, minutes(1))).toBeNull();
    await expect(
      discardHeldSend(
        { ...decideDeps(meta, false), now: () => minutes(1) },
        held.id,
        ACTOR
      )
    ).rejects.toThrow("That send isn't held any more.");
    // Past it: held again.
    expect(
      (await listHeldSends(meta, minutes(11))).map(send => send.id)
    ).toEqual([held.id]);
  });

  it("renews a long release's claim while it runs, so the send never becomes claimable mid-send", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-14T11:00:00.000Z") });
    try {
      const meta = heldMeta();
      let finish: () => void = () => undefined;
      const kind = newsletterKind();
      undo.push(
        registerBulkSendKind(OWNER, "newsletter", {
          ...kind,
          // A send to many people that takes longer than a claim lasts.
          release: send =>
            new Promise<void>(resolve => {
              finish = () => {
                kind.released.push(send);
                resolve();
              };
            }),
        })
      );
      const held = await declareOn(meta, false);
      if (!held.held) throw new Error("expected it held");

      const releasing = releaseHeldSend(
        { ...decideDeps(meta, false), now: () => new Date() },
        held.id,
        ACTOR
      );
      await vi.advanceTimersByTimeAsync(25 * 60_000);

      // Twenty-five minutes in, still claimed: not listed, not claimable,
      // not discardable.
      expect(await listHeldSends(meta, new Date())).toEqual([]);
      expect(await claimHeldSend(meta, held.id, new Date())).toBeNull();
      await expect(
        discardHeldSend(
          { ...decideDeps(meta, false), now: () => new Date() },
          held.id,
          ACTOR
        )
      ).rejects.toThrow("That send isn't held any more.");

      finish();
      await releasing;
      expect(kind.released).toHaveLength(1);
      expect(meta.rows.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers a send that was sent as released, though its row could not be removed at first", async () => {
    const meta = heldMeta();
    const kind = newsletterKind();
    undo.push(registerBulkSendKind(OWNER, "newsletter", kind));
    const held = await declareOn(meta, false);
    if (!held.held) throw new Error("expected it held");
    const { deleteIfEquals } = meta;
    let refusals = 1;
    meta.deleteIfEquals = vi.fn(
      async (...args: Parameters<typeof deleteIfEquals>) => {
        if (refusals > 0) {
          refusals -= 1;
          throw new Error("the database dropped the connection");
        }
        return deleteIfEquals(...args);
      }
    );

    await expect(
      releaseHeldSend(decideDeps(meta, false), held.id, ACTOR)
    ).resolves.toMatchObject({ id: held.id });
    expect(kind.released).toHaveLength(1);
    expect(meta.rows.size).toBe(0);
  });

  it("never answers a send that was sent as failed, though its row can't be removed: it says so in the log", async () => {
    const meta = heldMeta();
    const kind = newsletterKind();
    undo.push(registerBulkSendKind(OWNER, "newsletter", kind));
    const held = await declareOn(meta, false);
    if (!held.held) throw new Error("expected it held");
    meta.deleteIfEquals = vi.fn(async () => {
      throw new Error("the database is gone");
    });
    const deps = decideDeps(meta, false);

    await expect(releaseHeldSend(deps, held.id, ACTOR)).resolves.toMatchObject({
      id: held.id,
    });
    expect(kind.released).toHaveLength(1);
    expect(deps.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("could not be removed"),
      expect.objectContaining({ heldSend: held.id })
    );
  });

  it("keeps a send claimed while its declarer hears it is discarded, so declaring it meanwhile neither sends it nor holds it twice", async () => {
    const meta = heldMeta();
    const declaredMeanwhile: unknown[] = [];
    undo.push(
      registerBulkSendKind(OWNER, "newsletter", {
        ...newsletterKind(),
        // The plugin's scheduled job declares the issue again while it is
        // still marking it discarded: on a site that now sends, and off one.
        discard: async () => {
          declaredMeanwhile.push(await declareOn(meta, true));
          declaredMeanwhile.push(await declareOn(meta, false));
        },
      })
    );
    const held = await declareOn(meta, false);
    if (!held.held) throw new Error("expected it held");

    await discardHeldSend(decideDeps(meta, false), held.id, ACTOR);

    expect(declaredMeanwhile).toEqual([held, held]);
    expect(meta.rows.size).toBe(0);
  });

  it("puts a send back, held, when its release fails", async () => {
    undo.push(
      registerBulkSendKind(OWNER, "newsletter", {
        ...newsletterKind(),
        release: async () => {
          throw new Error("the provider refused");
        },
      })
    );
    const meta = heldMeta();
    const held = await declareOn(meta, false);
    if (!held.held) throw new Error("expected it held");

    await expect(
      releaseHeldSend(decideDeps(meta, false), held.id, ACTOR)
    ).rejects.toBeInstanceOf(NextlyError);
    expect((await listHeldSends(meta)).map(send => send.id)).toEqual([held.id]);
    expect(recorded.rows).toEqual([]);
  });

  it("discards a send with its activity row in one transaction, while held too, and tells its declarer", async () => {
    const kind = newsletterKind();
    undo.push(registerBulkSendKind(OWNER, "newsletter", kind));
    const meta = heldMeta();
    const held = await declareOn(meta, false);
    if (!held.held) throw new Error("expected it held");

    await discardHeldSend(decideDeps(meta, true), held.id, ACTOR);

    expect(await listHeldSends(meta)).toEqual([]);
    expect(recorded.rows).toEqual([
      {
        outcome: "held-send-discarded",
        title: "December newsletter",
        tx: "the-transaction",
      },
    ]);
    expect(kind.discarded.map(send => send.ref)).toEqual(["issue-2026-12"]);
    expect(kind.released).toEqual([]);
  });
});

describe("what waits beside core's own sends", () => {
  it("counts held sends by their declarers' words and each plugin's held kind, leaving out a count that fails", async () => {
    undo.push(registerBulkSendKind(OWNER, "newsletter", newsletterKind()));
    undo.push(
      registerHeldKind("seo", "search-ping", {
        words: { one: "search ping", other: "search pings" },
        count: async () => 2,
      }),
      registerHeldKind("broken", "thing", {
        words: { one: "thing", other: "things" },
        count: async () => {
          throw new Error("no count");
        },
      }),
      registerHeldKind("quiet", "nothing", {
        words: { one: "nothing", other: "nothings" },
        count: async () => 0,
      })
    );
    const meta = heldMeta();
    await declareOn(meta, false);
    await declareOn(meta, false, { ...DECEMBER, ref: "issue-2027-01" });
    const logger = { warn: vi.fn() };

    expect(await declaredWaiting({ meta, logger })).toEqual([
      {
        kind: "bulk-send",
        count: 2,
        words: { one: "newsletter", other: "newsletters" },
      },
      {
        kind: "plugin",
        count: 2,
        words: { one: "search ping", other: "search pings" },
      },
    ]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("never waits on a count that never answers: what else waits is still counted, and the silence logged", async () => {
    vi.useFakeTimers();
    try {
      undo.push(
        registerHeldKind("seo", "search-ping", {
          words: { one: "search ping", other: "search pings" },
          count: async () => 2,
        }),
        registerHeldKind("stalled", "thing", {
          words: { one: "thing", other: "things" },
          count: () => new Promise<number>(() => undefined),
        })
      );
      const logger = { warn: vi.fn() };
      let answered: unknown;
      void declaredWaiting({ meta: heldMeta(), logger }).then(waiting => {
        answered = waiting;
      });

      await vi.advanceTimersByTimeAsync(5_000);

      expect(answered).toEqual([
        {
          kind: "plugin",
          count: 2,
          words: { one: "search ping", other: "search pings" },
        },
      ]);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ plugin: "stalled", kind: "thing" })
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
