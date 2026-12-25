/**
 * The turns the workflow refreshes of one process take: one at a time in the order asked, and never
 * a wait that cannot end. And the number each takes as it starts to read the rows: one that a later
 * one published before is not the newest, and leaves the release check to it.
 */
import { describe, expect, it } from "vitest";

import { publishedLast, refreshInTurn, startReading } from "../refresh-turns";

const outside = { transactionOpenInFlow: () => false };
const insideTransaction = { transactionOpenInFlow: () => true };

/** For a refresh whose wait does not run out. */
const unwarned = (message: string) => expect.fail(message);

/** A refresh that notes its start and its end in `log`, and ends when told. */
function refresh(log: string[], name: string) {
  let end = () => {};
  const ended = new Promise<void>(resolve => {
    end = resolve;
  });
  return {
    end,
    run: async () => {
      log.push(`${name} starts`);
      await ended;
      log.push(`${name} ends`);
    },
  };
}

const settled = () => new Promise(resolve => setTimeout(resolve, 5));

describe("refreshInTurn", () => {
  it("runs one at a time, in the order asked", async () => {
    const log: string[] = [];
    const [first, second, third] = ["1", "2", "3"].map(name =>
      refresh(log, name)
    );
    const all = [first, second, third].map(each =>
      refreshInTurn(outside, each.run, unwarned)
    );
    // Told to end before its turn, it still starts after those before it.
    third.end();
    second.end();
    await settled();
    expect(log).toEqual(["1 starts"]);

    first.end();
    await Promise.all(all);
    expect(log).toEqual([
      "1 starts",
      "1 ends",
      "2 starts",
      "2 ends",
      "3 starts",
      "3 ends",
    ]);
  });

  it("gives a failure to its own caller, and the turn to the next", async () => {
    const failing = refreshInTurn(
      outside,
      () => Promise.reject(new Error("the rows could not be read")),
      unwarned
    );
    let ran = false;
    const next = refreshInTurn(
      outside,
      async () => {
        ran = true;
      },
      unwarned
    );

    await expect(failing).rejects.toThrow("the rows could not be read");
    await expect(next).resolves.toBeUndefined();
    expect(ran).toBe(true);
  });

  it("waits no longer than its limit for one that never ends, and warns of it once", async () => {
    const log: string[] = [];
    const stuck = refresh(log, "stuck");
    const held = refreshInTurn(outside, stuck.run, unwarned);

    await refreshInTurn(
      outside,
      async () => void log.push("next"),
      message => log.push(message),
      20
    );

    expect(log).toEqual([
      "stuck starts",
      expect.stringContaining("waited 0.02 seconds"),
      "next",
    ]);
    stuck.end();
    await held;
  });

  it("does not wait where its flow holds a transaction open, nor from inside a refresh", async () => {
    const log: string[] = [];
    const first = refresh(log, "1");
    const held = refreshInTurn(
      outside,
      async () => {
        await refreshInTurn(
          outside,
          async () => void log.push("asked inside"),
          unwarned
        );
        await first.run();
      },
      unwarned
    );

    await refreshInTurn(
      insideTransaction,
      async () => void log.push("in tx"),
      unwarned
    );

    expect(log).toContain("asked inside");
    expect(log).toContain("in tx");
    expect(log).not.toContain("1 ends");
    first.end();
    await held;
  });
});

describe("startReading", () => {
  it("is the newest until one that started to read later publishes", () => {
    const [earlier, later] = [startReading(), startReading()];
    expect(earlier.isNewest()).toBe(true);
    earlier.published(false);
    expect([earlier.isNewest(), later.isNewest()]).toEqual([true, true]);

    later.published(false);

    expect([earlier.isNewest(), later.isNewest()]).toEqual([false, true]);
  });

  it("stays the newest where the later one published nothing", () => {
    const earlier = startReading();
    startReading();
    earlier.published(true);

    expect(earlier.isNewest()).toBe(true);
    expect(earlier.takesReleaseCheck()).toBe(true);
  });

  it("answers the place of the one that published last, the newest until a later one publishes", () => {
    const [first, second] = [startReading(), startReading()];
    first.published(false);
    const last = publishedLast();
    expect(last.isNewest()).toBe(true);

    second.published(false);

    expect(last.isNewest()).toBe(false);
    expect(publishedLast().isNewest()).toBe(true);
  });

  it("leaves the release check of a refresh it overtook to the later one, once", () => {
    const [earlier, later] = [startReading(), startReading()];
    earlier.published(true);
    // The earlier judgement is the one the later replaces, which changes nothing beside it.
    later.published(false);

    expect(earlier.takesReleaseCheck()).toBe(false);
    expect(later.takesReleaseCheck()).toBe(true);
    expect(later.takesReleaseCheck()).toBe(false);
  });

  it("asks for no release check where nothing changed", () => {
    const only = startReading();
    only.published(false);

    expect(only.takesReleaseCheck()).toBe(false);
  });
});
