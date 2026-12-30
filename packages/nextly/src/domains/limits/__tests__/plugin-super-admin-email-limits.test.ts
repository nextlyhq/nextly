/**
 * How often a plugin may email the site's owners, on a real limiter over the
 * memory store: the event's declared allowance and 5 per plugin in a rolling
 * 24 hours, both counted together or not at all; a release giving the count
 * back; a plugin's own `ctx.limits` unable to reach these entries; and a
 * transaction refusing the count.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { rateLimitClient } from "../../../plugins/routes/route-options";
import { limitStoreUnavailable, type LimitStore } from "../limit-store";
import { createMemoryLimitStore } from "../memory-limit-store";
import { createPluginLimiter, type PluginLimiterDeps } from "../plugin-limiter";
import {
  createPluginSuperAdminEmailLimits,
  SUPER_ADMIN_EMAILS_PER_PLUGIN_PER_DAY,
} from "../plugin-super-admin-email-limits";

const HOUR = 60 * 60 * 1000;

/** A store with a clock the test moves, and the limits over it. */
function setup(options: { transactionOpen?: () => boolean } = {}) {
  let now = 1_700_000_000_000;
  const memory = createMemoryLimitStore({ clock: () => now });
  // A store the test can make stop answering, as a database can.
  const answering = { yes: true, nextRead: true };
  // What happens elsewhere once, between a read's answer and the caller's
  // next step.
  const meanwhile: { run?: () => Promise<void> } = {};
  const store: LimitStore = {
    shared: memory.shared,
    update: (keys, apply) => {
      if (!answering.yes) throw limitStoreUnavailable("unreachable");
      return memory.update(keys, apply);
    },
    read: async keys => {
      const answers = answering.yes && answering.nextRead;
      answering.nextRead = true;
      if (!answers) throw limitStoreUnavailable("unreachable");
      const read = await memory.read(keys);
      const run = meanwhile.run;
      delete meanwhile.run;
      await run?.();
      return read;
    },
    sweep: () => memory.sweep(),
  };
  const deps: Omit<PluginLimiterDeps, "plugin" | "rules" | "keyUse"> = {
    store,
    secret: "install secret",
    singleInstance: false,
    transactions: {
      transactionOpenInFlow: options.transactionOpen ?? (() => false),
    },
    clientAddress: () => null,
    clientOf: rateLimitClient,
  };
  return {
    deps,
    answering,
    meanwhile,
    limits: createPluginSuperAdminEmailLimits(deps),
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("how often a plugin may email the owners", () => {
  it("admits an event's allowance in 24 hours, then refuses with when to try again", async () => {
    const { limits, advance } = setup();
    expect((await limits.reserve("@acme/ai", "changed", 1)).status).toBe(
      "admitted"
    );
    const refused = await limits.reserve("@acme/ai", "changed", 1);
    expect(refused.status).toBe("refused");
    expect(
      refused.status === "refused" && refused.retryAfterMs
    ).toBeGreaterThan(0);
    // Still refused most of a day later: the window is 24 hours.
    advance(23 * HOUR);
    expect((await limits.reserve("@acme/ai", "changed", 1)).status).toBe(
      "refused"
    );
    advance(2 * HOUR);
    expect((await limits.reserve("@acme/ai", "changed", 1)).status).toBe(
      "admitted"
    );
  });

  it("keeps an event's 24 hours when its declared allowance changes", async () => {
    const { limits } = setup();
    // One sent under perDay 1, then the plugin is updated to perDay 3: two
    // more, not three.
    expect((await limits.reserve("@acme/ai", "changed", 1)).status).toBe(
      "admitted"
    );
    const after = [];
    for (let at = 0; at < 3; at += 1) {
      after.push((await limits.reserve("@acme/ai", "changed", 3)).status);
    }
    expect(after).toEqual(["admitted", "admitted", "refused"]);
    // And back down: three already sent leave nothing for perDay 2 or 1.
    expect((await limits.reserve("@acme/ai", "changed", 2)).status).toBe(
      "refused"
    );
    expect((await limits.reserve("@acme/ai", "changed", 1)).status).toBe(
      "refused"
    );
  });

  it("keeps every send in each allowance's 24 hours, so a lowered allowance counts them", async () => {
    const { limits, advance } = setup();
    // Three sends under perDay 3, two hours apart.
    for (let at = 0; at < 3; at += 1) {
      expect((await limits.reserve("@acme/ai", "changed", 3)).status).toBe(
        "admitted"
      );
      advance(2 * HOUR);
    }
    // The first has left the 24 hours; the last two have not. Lowered to
    // perDay 1, the event has sent within the 24 hours, so it is refused.
    advance(19 * HOUR);
    expect((await limits.reserve("@acme/ai", "changed", 1)).status).toBe(
      "refused"
    );
    // At perDay 2, both later sends still count.
    expect((await limits.reserve("@acme/ai", "changed", 2)).status).toBe(
      "refused"
    );
  });

  it("admits up to 3 of an event that declares 3", async () => {
    const { limits } = setup();
    const statuses = [];
    for (let at = 0; at < 4; at += 1) {
      statuses.push((await limits.reserve("@acme/ai", "changed", 3)).status);
    }
    expect(statuses).toEqual(["admitted", "admitted", "admitted", "refused"]);
  });

  it("admits at most 5 across one plugin's events, and the refused one spends no event's allowance", async () => {
    const { limits } = setup();
    const results = [];
    for (let at = 0; at < 6; at += 1) {
      results.push(await limits.reserve("@acme/ai", `event-${at}`, 1));
    }
    const statuses = results.map(result => result.status);
    expect(statuses.filter(status => status === "admitted")).toHaveLength(
      SUPER_ADMIN_EMAILS_PER_PLUGIN_PER_DAY
    );
    expect(statuses[5]).toBe("refused");
    // Free one of the plugin's 5: event-5, refused by the plugin's allowance,
    // still has its own one, so it is admitted now.
    const first = results[0];
    if (first.status !== "admitted") throw new Error("not admitted");
    await limits.release(first.reservation);
    expect((await limits.reserve("@acme/ai", "event-5", 1)).status).toBe(
      "admitted"
    );
    // Another plugin counts on its own.
    expect((await limits.reserve("@acme/other", "event-0", 1)).status).toBe(
      "admitted"
    );
  });

  it("spends nothing of the plugin's 5 on an email its event's allowance refuses", async () => {
    const { limits } = setup();
    await limits.reserve("@acme/ai", "changed", 1);
    for (let at = 0; at < 5; at += 1) {
      expect((await limits.reserve("@acme/ai", "changed", 1)).status).toBe(
        "refused"
      );
    }
    const others = [];
    for (let at = 0; at < 4; at += 1) {
      others.push((await limits.reserve("@acme/ai", `other-${at}`, 1)).status);
    }
    expect(others).toEqual(["admitted", "admitted", "admitted", "admitted"]);
  });

  it("holds a dedupe key while its email is being sent, refusing a second by that alone and spending no allowance", async () => {
    const { limits } = setup();
    expect(
      (await limits.reserve("@acme/ai", "changed", 3, "generation-7")).status
    ).toBe("admitted");
    const again = await limits.reserve(
      "@acme/ai",
      "changed",
      3,
      "generation-7"
    );
    expect(again.status).toBe("refused");
    expect(again.status === "refused" && again.refusedBy).toEqual(["sending"]);
    // Two of the event's 3 are left: the refused one counted nothing.
    expect(
      (await limits.reserve("@acme/ai", "changed", 3, "generation-8")).status
    ).toBe("admitted");
    expect(
      (await limits.reserve("@acme/ai", "changed", 3, "generation-9")).status
    ).toBe("admitted");
    // Another plugin's key of the same text is its own.
    expect(
      (await limits.reserve("@acme/other", "changed", 3, "generation-7")).status
    ).toBe("admitted");
  });

  it("frees a key whose send never finished after 10 minutes, so it can be tried again", async () => {
    // As where the process ended before the email was queued: nothing gave
    // the reservation back.
    const { limits, advance } = setup();
    await limits.reserve("@acme/ai", "changed", 3, "generation-7");
    advance(9 * 60_000);
    expect(
      (await limits.reserve("@acme/ai", "changed", 3, "generation-7")).status
    ).toBe("refused");
    advance(2 * 60_000);
    expect(
      (await limits.reserve("@acme/ai", "changed", 3, "generation-7")).status
    ).toBe("admitted");
  });

  it("holds a sent key for 30 days, of its own plugin and event alone", async () => {
    // Whether a key was sent is read on this instance's own clock, so the two
    // move together.
    const { limits, advance: advanceStore, now } = setup();
    vi.useFakeTimers({ toFake: ["Date"], now: now() });
    const advance = (ms: number) => {
      advanceStore(ms);
      vi.setSystemTime(now());
    };
    await limits.reserve("@acme/ai", "changed", 3, "generation-7");
    await limits.sent("@acme/ai", "changed", "generation-7");
    for (const passed of [HOUR, 28 * 24 * HOUR]) {
      advance(passed);
      const again = await limits.reserve(
        "@acme/ai",
        "changed",
        3,
        "generation-7"
      );
      expect(again.status === "refused" && again.refusedBy).toEqual(["dedupe"]);
    }
    expect(
      (await limits.reserve("@acme/ai", "removed", 3, "generation-7")).status
    ).toBe("admitted");
    // Counted in slices of the window, so it frees a little after 30 days,
    // never before.
    advance(5 * 24 * HOUR);
    expect(
      (await limits.reserve("@acme/ai", "changed", 3, "generation-7")).status
    ).toBe("admitted");
  });

  it("refuses a key sent while a call stood between asking and counting, and gives back what it took", async () => {
    const { limits, meanwhile, advance, now } = setup();
    vi.useFakeTimers({ toFake: ["Date"], now: now() });
    // The call is told the key was not sent, and stands still. Another sends
    // it, and its 10 minutes' hold ends before the first goes on.
    meanwhile.run = async () => {
      await limits.reserve("@acme/ai", "changed", 3, "generation-7");
      await limits.sent("@acme/ai", "changed", "generation-7");
      advance(11 * 60_000);
      vi.setSystemTime(now());
    };
    const late = await limits.reserve("@acme/ai", "changed", 3, "generation-7");
    expect(late.status === "refused" && late.refusedBy).toEqual(["dedupe"]);
    // Only the one that was sent is counted: two of the event's three are left.
    for (const [key, status] of [
      ["generation-8", "admitted"],
      ["generation-9", "admitted"],
      ["generation-10", "refused"],
    ] as const) {
      expect((await limits.reserve("@acme/ai", "changed", 3, key)).status).toBe(
        status
      );
    }
  });

  it("gives its key and count back where it cannot ask again whether the key was sent", async () => {
    const { limits, answering, meanwhile } = setup();
    // The first read answers, the one made under the hold does not.
    meanwhile.run = () => {
      answering.nextRead = false;
      return Promise.resolve();
    };
    expect(
      await limits.reserve("@acme/ai", "changed", 1, "generation-7")
    ).toEqual({ status: "unavailable" });
    // One a day, and the same key: admitted only where both were given back.
    expect(
      (await limits.reserve("@acme/ai", "changed", 1, "generation-7")).status
    ).toBe("admitted");
  });

  it("answers unavailable where it cannot read whether the key was sent", async () => {
    const { limits, answering } = setup();
    answering.yes = false;
    expect(
      await limits.reserve("@acme/ai", "changed", 3, "generation-7")
    ).toEqual({ status: "unavailable" });
  });

  it("gives back every allowance's count on release, not only the declared one", async () => {
    const { limits } = setup();
    const sent = await limits.reserve("@acme/ai", "changed", 3);
    if (sent.status !== "admitted") throw new Error("not admitted");
    await limits.release(sent.reservation);
    // The email never went, so a lowered allowance has nothing against it.
    expect((await limits.reserve("@acme/ai", "changed", 1)).status).toBe(
      "admitted"
    );
  });

  it("keeps an email's every count until a release gives it all back", async () => {
    const { limits, answering } = setup();
    const sent = await limits.reserve("@acme/ai", "changed", 3);
    if (sent.status !== "admitted") throw new Error("not admitted");
    // The store stops answering: the release says so, and keeps what it
    // could not give back.
    answering.yes = false;
    expect((await limits.release(sent.reservation)).status).toBe("unavailable");
    answering.yes = true;
    // Released again once the store answers, every count goes.
    expect((await limits.release(sent.reservation)).status).toBe("done");
    expect((await limits.reserve("@acme/ai", "changed", 1)).status).toBe(
      "admitted"
    );
  });

  it("frees a dedupe key on release, so a send that never went can be tried again", async () => {
    const { limits } = setup();
    const first = await limits.reserve(
      "@acme/ai",
      "changed",
      3,
      "generation-7"
    );
    if (first.status !== "admitted") throw new Error("not admitted");
    await limits.release(first.reservation);
    expect(
      (await limits.reserve("@acme/ai", "changed", 3, "generation-7")).status
    ).toBe("admitted");
  });

  it("gives the count back on release, so the next email is admitted", async () => {
    const { limits } = setup();
    const first = await limits.reserve("@acme/ai", "changed", 1);
    if (first.status !== "admitted") throw new Error("not admitted");
    expect((await limits.release(first.reservation)).status).toBe("done");
    expect((await limits.reserve("@acme/ai", "changed", 1)).status).toBe(
      "admitted"
    );
  });

  it("can't be reached by the plugin's own ctx.limits, even under the same name and rule", async () => {
    const { deps, limits } = setup();
    expect((await limits.reserve("@acme/ai", "changed", 1)).status).toBe(
      "admitted"
    );
    // The plugin declares a rule of the same name and resets every key it
    // could guess: the owners' count is in another key space.
    const own = createPluginLimiter({
      ...deps,
      plugin: "super-admin-email",
      rules: new Map([
        [
          "event-1",
          { type: "window", windows: [{ max: 1, perMs: 24 * HOUR }] },
        ],
      ]),
    });
    await own.reset({ rule: "event-1", key: "@acme/ai\u241fchanged" });
    expect((await limits.reserve("@acme/ai", "changed", 1)).status).toBe(
      "refused"
    );
  });

  it("refuses to count inside an open transaction", async () => {
    const { limits } = setup({ transactionOpen: () => true });
    await expect(limits.reserve("@acme/ai", "changed", 1)).rejects.toThrow();
  });
});
