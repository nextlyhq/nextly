/**
 * A plugin's `ctx.notices`: what it may record and fix, whom an item
 * reaches, and what a failing call does — it rejects, is logged with the
 * plugin and the kind, and touches nothing else.
 *
 * The notices service and the adapter are fakes that record what they were
 * asked, so "nothing was written" is read from the calls, not assumed. Who
 * holds an audience is answered by a fake of the one module that asks
 * the database (`notice-audience`); the rest of the notices code is real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const fakes = vi.hoisted(() => ({
  holders: new Set<string>(),
  recorded: [] as Array<{ userId: string; tx: unknown }>,
  /** What each record asked of a repeat, as core's service was handed it. */
  repeats: [] as unknown[],
  resolved: [] as Array<{ subjectId: string; occurrence?: string }>,
  emailed: [] as string[],
  failRecordFor: null as string | null,
  /** Whether the notices table exists yet (`nextly migrate` has run). */
  migrated: true,
  /** Whether the plugin transaction a `tx` stands for is a read-only snapshot. */
  snapshot: false,
  /** What the table probe through a plugin's transaction throws, if anything. */
  probeError: null as Error | null,
  /** Whether the caller runs inside a transaction of core's. */
  inCoreTransaction: false,
}));

// A plugin's transaction handle, as the link answers for it: whether it is a
// read-only snapshot, and the adapter transaction its work runs on.
vi.mock("./database/plugin-transaction-link", () => ({
  linkedTransaction: () => ({
    readOnly: fakes.snapshot,
    run: async (work: (tx: unknown) => unknown) => work("plugin-tx"),
    runContained: async (work: (tx: unknown) => unknown) => work("plugin-tx"),
  }),
}));

vi.mock("../domains/notices/notice-audience", () => ({
  holdsAudience: async (userId: string) => fakes.holders.has(userId),
  audienceHolders: async () => [...fakes.holders],
}));

vi.mock("../domains/notices/plugin-notice-email", () => ({
  enqueuePluginNoticeEmail: async (
    _tx: unknown,
    _kind: unknown,
    id: string
  ) => {
    fakes.emailed.push(id);
  },
}));

vi.mock("../di/service-access", () => ({
  getService: (name: string) => {
    if (name === "noticesService") {
      return {
        ready: async () => fakes.migrated,
        readyWithin: async () => {
          if (fakes.probeError !== null) throw fakes.probeError;
          return true;
        },
        record: async (
          input: { userId: string; onRepeat?: unknown },
          tx: unknown
        ) => {
          if (fakes.failRecordFor === input.userId) {
            throw new Error("the database went away");
          }
          fakes.recorded.push({ userId: input.userId, tx });
          fakes.repeats.push(input.onRepeat);
          return { created: true, id: `notice-${input.userId}` };
        },
        resolve: async (input: { subjectId: string; occurrence?: string }) => {
          fakes.resolved.push(input);
          return 2;
        },
      };
    }
    if (name === "adapter") {
      return {
        transaction: async (work: (tx: unknown) => unknown) =>
          work("adapter-tx"),
        // Whether the calling flow is inside a transaction on the adapter:
        // core's own, which a plugin's ordinary hook may run in.
        inTransaction: () => fakes.inCoreTransaction,
      };
    }
    throw new Error(`no service ${name}`);
  },
}));

import type { AuthenticatedScope } from "../auth/authenticated-scope";
import { currentCallerScope, runWithCallerScope } from "../auth/caller-scope";
import {
  clearNoticeKindsForTests,
  definePluginNoticeKind,
  publishPluginNoticeKinds,
} from "../domains/notices/notice-kinds";
import { NextlyError } from "../errors/nextly-error";
import { setNextlyLogger } from "../observability/logger";
import { runInPluginTransactionFlow } from "./database/plugin-transaction-in-flow";

import { pluginNoticesOf, type PluginNoticesApi } from "./plugin-notices";
import { grantsNamed } from "../auth/__tests__/helpers/grants-named";

const PLUGIN = "@acme/billing";

const PAID = definePluginNoticeKind({
  key: "acme-billing.invoice-paid",
  intent: "activity",
  label: "Invoice paid",
  subjectType: "invoice",
  data: z.object({ number: z.string() }),
  render: data => ({ title: `Invoice ${data.number} was paid` }),
  audience: { action: "read", resource: "invoices" },
});

const FAILING = definePluginNoticeKind({
  key: "acme-billing.payments-failing",
  intent: "operational",
  label: "Payments failing",
  subjectType: "gateway",
  data: z.object({ gateway: z.string() }),
  render: data => ({ title: `Payments through ${data.gateway} are failing` }),
  audience: { action: "update", resource: "invoices" },
});

/** Another plugin's kind, registered under that plugin. */
const SHIPPED = definePluginNoticeKind({
  key: "acme-shop.order-shipped",
  intent: "activity",
  label: "Order shipped",
  subjectType: "order",
  data: z.object({}),
  render: () => ({ title: "Shipped" }),
  audience: { action: "read", resource: "orders" },
});

const warned: Array<Record<string, unknown>> = [];

beforeEach(() => {
  fakes.holders = new Set(["ana", "ben"]);
  fakes.recorded = [];
  fakes.repeats = [];
  fakes.resolved = [];
  fakes.emailed = [];
  fakes.failRecordFor = null;
  fakes.migrated = true;
  fakes.snapshot = false;
  fakes.probeError = null;
  fakes.inCoreTransaction = false;
  warned.length = 0;
  setNextlyLogger({
    error: () => undefined,
    info: () => undefined,
    debug: () => undefined,
    warn: payload => warned.push(payload as Record<string, unknown>),
  });
  publishPluginNoticeKinds([
    { plugin: PLUGIN, kind: PAID },
    { plugin: PLUGIN, kind: FAILING },
    { plugin: "@acme/shop", kind: SHIPPED },
  ]);
});

afterEach(() => {
  setNextlyLogger(undefined);
  clearNoticeKindsForTests();
});

/** The billing plugin's `ctx.notices`, as its server context carries it. */
const notices = (): PluginNoticesApi => {
  // Without kinds, a plugin has no ctx.notices (positive control below).
  const { notices: api } = pluginNoticesOf(
    { contributes: { notices: [PAID, FAILING] } },
    PLUGIN
  );
  if (api === undefined) throw new Error("a plugin with kinds has ctx.notices");
  return api;
};

/** The rejection of `call`, which the test fails without. */
async function rejection(call: Promise<unknown>): Promise<NextlyError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof NextlyError) return error;
    throw error;
  }
  throw new Error("expected the call to be refused");
}

describe("recording a For-you item", () => {
  it("gives it only to the named people who hold its audience, never to the actor, each once", async () => {
    // "cy" lacks the permission; "ben" is named twice and is the actor.
    const result = await notices().record(PAID, {
      to: ["ana", "cy", "ben", "ben"],
      actor: "ben",
      subjectId: "inv-1",
      occurrence: "paid",
      data: { number: "1001" },
    });
    expect(fakes.recorded.map(each => each.userId)).toEqual(["ana"]);
    expect(result).toEqual({ recorded: 1 });
    // Its email is queued with it, in the same transaction.
    expect(fakes.recorded[0]?.tx).toBe("adapter-tx");
    expect(fakes.emailed).toEqual(["notice-ana"]);
  });

  it("refuses an alert's way of addressing: no people named", async () => {
    const error = await rejection(
      notices().record(PAID, {
        to: undefined as unknown as string[],
        subjectId: "inv-1",
        occurrence: "paid",
        data: { number: "1001" },
      })
    );
    expect(error.publicMessage).toContain('pass them as "to"');
    expect(fakes.recorded).toEqual([]);
  });
});

describe("a For-you kind's own visibility rule", () => {
  it("drops a named person its `visible` hides it from, though they hold the audience", async () => {
    const private_ = definePluginNoticeKind({
      ...PAID,
      key: "acme-billing.private",
      visible: async userId => userId !== "ana",
    });
    publishPluginNoticeKinds([{ plugin: PLUGIN, kind: private_ }]);
    await notices().record(private_, {
      to: ["ana", "ben"],
      subjectId: "inv-1",
      occurrence: "paid",
      data: { number: "1001" },
    });
    // Both hold the audience; only ben passes the kind's own rule.
    expect(fakes.recorded.map(each => each.userId)).toEqual(["ben"]);
  });
});

describe("judging a named person while recording", () => {
  it("asks `visible` of each named person outside the recording request's key scope", async () => {
    // What each call of the kind's own rule could see of the request's scope.
    const seen: Array<AuthenticatedScope | undefined> = [];
    const judged = definePluginNoticeKind({
      ...PAID,
      key: "acme-billing.judged",
      visible: async () => {
        seen.push(currentCallerScope());
        return true;
      },
    });
    publishPluginNoticeKinds([{ plugin: PLUGIN, kind: judged }]);
    // The record is made in a request an API key authenticated, whose scope
    // grants nothing but creating invoices.
    const keyScope: AuthenticatedScope = {
      actorType: "apiKey",
      permissions: ["create-invoices"],
      grants: grantsNamed(["create-invoices"]),
    };
    await runWithCallerScope(keyScope, () =>
      notices().record(judged, {
        to: ["ana", "ben"],
        subjectId: "inv-1",
        occurrence: "paid",
        data: { number: "1001" },
      })
    );
    expect(seen).toEqual([undefined, undefined]);
    expect(fakes.recorded.map(each => each.userId)).toEqual(["ana", "ben"]);
  });
});

describe("a For-you kind judging the item being recorded", () => {
  it("hands `visible` the item's subject and snapshot while recording it", async () => {
    const handed: Array<{ userId: string; recording: unknown }> = [];
    const judging = definePluginNoticeKind({
      ...PAID,
      key: "acme-billing.judging",
      // Ana may see only invoice 1002's items.
      visible: async (userId, recording) => {
        handed.push({ userId, recording });
        return userId !== "ana" || recording?.data.number === "1002";
      },
    });
    publishPluginNoticeKinds([{ plugin: PLUGIN, kind: judging }]);
    await notices().record(judging, {
      to: ["ana", "ben"],
      subjectId: "inv-1",
      occurrence: "paid",
      data: { number: "1001" },
    });
    expect(handed).toEqual([
      {
        userId: "ana",
        recording: { subjectId: "inv-1", data: { number: "1001" } },
      },
      {
        userId: "ben",
        recording: { subjectId: "inv-1", data: { number: "1001" } },
      },
    ]);
    // Ana may not see this invoice's item, so it is recorded for Ben alone.
    expect(fakes.recorded.map(each => each.userId)).toEqual(["ben"]);
  });
});

describe("with the plugin's transaction", () => {
  it.each([
    [
      "a For-you record",
      () =>
        notices().record(PAID, {
          to: ["ana"],
          subjectId: "inv-1",
          occurrence: "paid",
          data: { number: "1001" },
          tx: {} as never,
        }),
    ],
    [
      "an alert",
      () =>
        notices().record(FAILING, {
          subjectId: "stripe",
          occurrence: "1",
          data: { gateway: "Stripe" },
          tx: {} as never,
        }),
    ],
  ])(
    "refuses %s given a transaction: a record takes none",
    async (_what, call) => {
      const error = await rejection(
        Promise.resolve().then(async () => {
          await call();
        })
      );
      expect(error.publicMessage).toContain('takes no "tx"');
      expect(fakes.recorded).toEqual([]);
    }
  );

  it("fixes an alert on that transaction", async () => {
    expect(
      await notices().resolve(FAILING, { subjectId: "stripe", tx: {} as never })
    ).toBe(2);
    expect(fakes.resolved).toEqual([
      expect.objectContaining({ subjectId: "stripe" }),
    ]);
  });

  it("refuses a fix on a read-only snapshot, fixing nothing", async () => {
    fakes.snapshot = true;
    const error = await rejection(
      notices().resolve(FAILING, { subjectId: "stripe", tx: {} as never })
    );
    expect(error.publicMessage).toContain("read-only");
    expect(fakes.resolved).toEqual([]);
  });

  it("reads a missing notices table as nothing to fix", async () => {
    fakes.probeError = Object.assign(
      new Error('relation "nextly_notices" does not exist'),
      { code: "42P01" }
    );
    expect(
      await notices().resolve(FAILING, { subjectId: "stripe", tx: {} as never })
    ).toBe(0);
    expect(fakes.resolved).toEqual([]);
  });

  it("lets any other probe failure surface as itself", async () => {
    // A timeout, say: not a missing migration, so neither "nothing to fix"
    // nor remembered.
    fakes.probeError = new Error(
      "canceling statement due to statement timeout"
    );
    await expect(
      notices().resolve(FAILING, { subjectId: "stripe", tx: {} as never })
    ).rejects.toThrow("statement timeout");
    expect(fakes.resolved).toEqual([]);
  });
});

describe("recording an alert", () => {
  it("gives it to everyone who holds its audience", async () => {
    const result = await notices().record(FAILING, {
      subjectId: "stripe",
      occurrence: "2026-12-08",
      data: { gateway: "Stripe" },
    });
    expect(fakes.recorded.map(each => each.userId).sort()).toEqual([
      "ana",
      "ben",
    ]);
    expect(result).toEqual({ recorded: 2 });
  });

  it("asks core to open a fixed alert again on an unchanged repeat when it says `reopen`", async () => {
    await notices().record(FAILING, {
      subjectId: "stripe",
      occurrence: "standing",
      data: { gateway: "Stripe" },
      onRepeat: "reopen",
    });
    // Handed to core's own repeat rule for each person, which opens a fixed
    // alert again when the same report comes back.
    expect(fakes.repeats).toEqual(["reopen", "reopen"]);
  });

  it("leaves a repeat to core's default when it says nothing", async () => {
    await notices().record(FAILING, {
      subjectId: "stripe",
      occurrence: "standing",
      data: { gateway: "Stripe" },
    });
    // Nothing asked: core's default, which leaves a fixed alert fixed.
    expect(fakes.repeats).toEqual([undefined, undefined]);
  });

  it("refuses a repeat rule for a For-you item, or one an alert may not ask, writing nothing", async () => {
    const forYou = await rejection(
      notices().record(PAID, {
        to: ["ana"],
        subjectId: "inv-1",
        occurrence: "paid",
        data: { number: "1" },
        onRepeat: "reopen",
      } as never)
    );
    expect(forYou.publicMessage).toContain('takes "onRepeat" only as an alert');
    const kept = await rejection(
      notices().record(FAILING, {
        subjectId: "stripe",
        occurrence: "standing",
        data: { gateway: "Stripe" },
        onRepeat: "keep",
      } as never)
    );
    expect(kept.publicMessage).toContain('only "replace" or "reopen"');
    expect(fakes.recorded).toEqual([]);
  });

  it("refuses people named for an alert, writing nothing", async () => {
    const error = await rejection(
      notices().record(FAILING, {
        to: ["ana"],
        subjectId: "stripe",
        occurrence: "2026-12-08",
        data: { gateway: "Stripe" },
      } as never)
    );
    expect(error.publicMessage).toContain("is an alert");
    expect(fakes.recorded).toEqual([]);
  });
});

describe("a kind that isn't the plugin's own", () => {
  /** The refusal of a record of `key`, logged, with nothing written. */
  async function refusedRecord(
    call: Promise<unknown>,
    key: string
  ): Promise<void> {
    const error = await rejection(call);
    expect(error.publicMessage).toContain(key);
    expect(error.publicMessage).toContain(PLUGIN);
    expect(fakes.recorded).toEqual([]);
    expect(warned).toEqual([
      expect.objectContaining({
        kind: "plugin-notice-failed",
        plugin: PLUGIN,
        operation: "record",
        noticeKind: key,
      }),
    ]);
  }

  it("refuses another plugin's, logging the plugin and the kind, and writes nothing", async () => {
    await refusedRecord(
      notices().record(SHIPPED, {
        to: ["ana"],
        subjectId: "x",
        occurrence: "1",
        data: {},
      }),
      "acme-shop.order-shipped"
    );
  });

  it("refuses one it never declared, logging the plugin and the kind, and writes nothing", async () => {
    const undeclared = definePluginNoticeKind({
      ...PAID,
      key: "acme-billing.not-declared",
    });
    await refusedRecord(
      notices().record(undeclared, {
        to: ["ana"],
        subjectId: "x",
        occurrence: "1",
        data: { number: "1" },
      }),
      "acme-billing.not-declared"
    );
  });

  it("refuses to fix another plugin's alert", async () => {
    await rejection(
      notices().resolve(
        definePluginNoticeKind({ ...FAILING, key: "acme-shop.down" }),
        { subjectId: "stripe" }
      )
    );
    expect(fakes.resolved).toEqual([]);
  });
});

describe("a call that fails", () => {
  it("rejects data its kind's schema refuses before anyone is chosen, logged with the plugin and kind", async () => {
    await rejection(
      notices().record(PAID, {
        to: ["ana"],
        subjectId: "inv-1",
        occurrence: "paid",
        data: { number: 1001 } as never,
      })
    );
    expect(fakes.recorded).toEqual([]);
    expect(warned).toEqual([
      expect.objectContaining({
        plugin: PLUGIN,
        operation: "record",
        noticeKind: "acme-billing.invoice-paid",
      }),
    ]);
  });

  it("rejects when a write throws, logged, and leaves the writes already made", async () => {
    fakes.failRecordFor = "ben";
    await expect(
      notices().record(FAILING, {
        subjectId: "stripe",
        occurrence: "2026-12-08",
        data: { gateway: "Stripe" },
      })
    ).rejects.toThrow("the database went away");
    // Each person's item is its own transaction: ana's stands.
    expect(fakes.recorded.map(each => each.userId)).toEqual(["ana"]);
    expect(warned).toEqual([
      expect.objectContaining({
        kind: "plugin-notice-failed",
        plugin: PLUGIN,
        noticeKind: "acme-billing.payments-failing",
        error: "the database went away",
      }),
    ]);
  });
});

describe("fixing an alert", () => {
  it("fixes the plugin's own alert by subject and occurrence", async () => {
    expect(
      await notices().resolve(FAILING, {
        subjectId: "stripe",
        occurrence: "2026-12-08",
      })
    ).toBe(2);
    expect(fakes.resolved).toEqual([
      expect.objectContaining({
        subjectId: "stripe",
        occurrence: "2026-12-08",
      }),
    ]);
  });

  it("refuses a For-you kind, cast past the type", async () => {
    const error = await rejection(
      notices().resolve(PAID as never, { subjectId: "inv-1" })
    );
    expect(error.publicMessage).toContain("isn't an alert");
    expect(fakes.resolved).toEqual([]);
  });
});

describe("inside the plugin's own transaction", () => {
  it.each([
    [
      "an alert",
      () =>
        notices().record(FAILING, {
          subjectId: "stripe",
          occurrence: "1",
          data: { gateway: "Stripe" },
        }),
      "record it once the transaction is over",
    ],
    [
      "a For-you item",
      () =>
        notices().record(PAID, {
          to: ["ana"],
          subjectId: "inv-1",
          occurrence: "paid",
          data: { number: "1001" },
        }),
      "record it once the transaction is over",
    ],
    [
      "a fix without its tx",
      () => notices().resolve(FAILING, { subjectId: "stripe" }),
      'without its "tx"',
    ],
  ])("refuses %s, writing nothing", async (_what, call, words) => {
    const error = await rejection(
      runInPluginTransactionFlow({}, async () => call())
    );
    expect(error.publicMessage).toContain(words);
    expect(fakes.recorded).toEqual([]);
    expect(fakes.resolved).toEqual([]);
  });

  it("refuses a record inside core's own transaction, which a plugin's hook may run in", async () => {
    fakes.inCoreTransaction = true;
    const error = await rejection(
      notices().record(PAID, {
        to: ["ana"],
        subjectId: "inv-1",
        occurrence: "paid",
        data: { number: "1001" },
      })
    );
    expect(error.publicMessage).toContain(
      "record it once the transaction is over"
    );
    expect(fakes.recorded).toEqual([]);
  });

  it("takes the same calls outside it (positive control)", async () => {
    await notices().record(PAID, {
      to: ["ana"],
      subjectId: "inv-1",
      occurrence: "paid",
      data: { number: "1001" },
    });
    expect(fakes.recorded.map(each => each.userId)).toEqual(["ana"]);
  });
});

describe("before the site has run nextly migrate", () => {
  it("still refuses a call addressed the wrong way, as it will once migrated", async () => {
    fakes.migrated = false;
    const error = await rejection(
      notices().record(FAILING, {
        to: ["ana"],
        subjectId: "stripe",
        occurrence: "1",
        data: { gateway: "Stripe" },
      } as never)
    );
    expect(error.publicMessage).toContain("is an alert");
  });

  it("writes nothing for a call that is right", async () => {
    fakes.migrated = false;
    expect(
      await notices().record(PAID, {
        to: ["ana"],
        subjectId: "inv-1",
        occurrence: "paid",
        data: { number: "1001" },
      })
    ).toEqual({ recorded: 0 });
    expect(fakes.recorded).toEqual([]);
  });
});

describe("which plugins have ctx.notices", () => {
  it("only one that declares Inbox kinds", () => {
    expect(pluginNoticesOf({ contributes: {} }, PLUGIN)).toEqual({});
    expect(pluginNoticesOf({ contributes: { notices: [] } }, PLUGIN)).toEqual(
      {}
    );
    expect(pluginNoticesOf(undefined, PLUGIN)).toEqual({});
    expect(
      pluginNoticesOf({ contributes: { notices: [PAID] } }, PLUGIN).notices
    ).toBeDefined();
  });

  it("records as the name it is given, whatever the definition is called now", async () => {
    // As built for a plugin that renamed itself in `init` to another plugin's
    // name: bound to its boot name, it records its own kinds...
    const renamed = { name: "@acme/shop", contributes: { notices: [PAID] } };
    const own = pluginNoticesOf(renamed, PLUGIN).notices!;
    await own.record(PAID, {
      to: ["ana"],
      subjectId: "inv-1",
      occurrence: "paid",
      data: { number: "1001" },
    });
    expect(fakes.recorded.map(each => each.userId)).toEqual(["ana"]);
    // ...and not the plugin whose name it took.
    await rejection(
      own.record(SHIPPED, {
        to: ["ana"],
        subjectId: "x",
        occurrence: "1",
        data: {},
      })
    );
  });
});
