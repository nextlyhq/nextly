/**
 * What a judging transaction answers: what the write stored, the site's
 * refusal, or the failure itself when it is a fault rather than a refusal.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import {
  JUDGEMENT_CONTEXT,
  judgeInTransaction,
  judgeUpdate,
} from "./judged-writes";

/** A transaction that runs its work and passes on whatever it throws, wrapped as an adapter wraps it. */
async function wrapping<T>(run: (tx: "tx") => Promise<T>): Promise<T> {
  try {
    return await run("tx");
  } catch (error) {
    throw new Error("database error", { cause: error });
  }
}

describe("judgeInTransaction", () => {
  it("answers what the write returned, once rolled back", async () => {
    const judged = await judgeInTransaction(wrapping, () =>
      Promise.resolve({ content: "as stored" })
    );
    expect(judged).toEqual({
      refusal: null,
      written: { content: "as stored" },
    });
  });

  it("answers a refusal in the site's own words", async () => {
    const judged = await judgeInTransaction(wrapping, () => {
      throw NextlyError.validation({
        errors: [
          { path: "content", code: "INVALID", message: "Not allowed here." },
        ],
      });
    });
    expect(judged).toEqual({ refusal: { messages: ["Not allowed here."] } });
  });

  it("throws a server fault rather than calling it a refusal", async () => {
    const fault = NextlyError.internal({ logContext: { reason: "test" } });
    await expect(
      judgeInTransaction(wrapping, () => {
        throw fault;
      })
    ).rejects.toMatchObject({ cause: fault });
  });

  it("throws a refusal for an item saved since it was read, to be read again", async () => {
    const stale = new NextlyError({
      code: "STALE_VERSION",
      publicMessage: "Someone else saved this.",
      logContext: { reason: "test" },
    });
    await expect(
      judgeInTransaction(wrapping, () => {
        throw stale;
      })
    ).rejects.toMatchObject({ cause: stale });
  });
});

describe("judgeUpdate", () => {
  /** An update service that records what it was asked, answering `answer`. */
  function service(answer: () => Promise<unknown>) {
    const asked: unknown[][] = [];
    const collections = {
      updateEntry: async (...args: unknown[]) => {
        asked.push(args);
        return answer();
      },
    } as unknown as Parameters<typeof judgeUpdate>[0];
    return { collections, asked };
  }

  it("asks the site's own update for a dry run, as the caller, marked", async () => {
    const { collections, asked } = service(async () => ({
      message: "",
      item: { title: "as stored" },
      dryRun: true,
    }));
    const judged = await judgeUpdate(collections, {
      collection: "pages",
      id: "p1",
      data: { status: "published" },
      opts: { as: "user", locale: "de", context: { kept: 1 } },
    });
    expect(judged).toEqual({
      refusal: null,
      written: { item: { title: "as stored" }, judged: undefined },
    });
    expect(asked).toEqual([
      [
        "pages",
        "p1",
        { status: "published" },
        {
          as: "user",
          locale: "de",
          context: { kept: 1, [JUDGEMENT_CONTEXT]: true },
          dryRun: true,
        },
      ],
    ]);
  });

  it("hands `within` to the dry run, and answers what it read", async () => {
    const within = async () => "reached";
    const { collections, asked } = service(async () => ({
      message: "",
      item: {},
      dryRun: true,
      judged: "reached",
    }));
    const judged = await judgeUpdate(collections, {
      collection: "pages",
      id: "p1",
      data: {},
      opts: {},
      within,
    });
    expect(judged).toEqual({
      refusal: null,
      written: { item: {}, judged: "reached" },
    });
    expect((asked[0]![3] as { dryRun?: unknown }).dryRun).toEqual({ within });
  });

  it("answers the update's refusal in the site's own words", async () => {
    const { collections } = service(async () => {
      throw NextlyError.validation({
        errors: [
          { path: "content", code: "INVALID", message: "Not allowed here." },
        ],
      });
    });
    const judged = await judgeUpdate(collections, {
      collection: "pages",
      id: "p1",
      data: {},
      opts: {},
    });
    expect(judged).toEqual({ refusal: { messages: ["Not allowed here."] } });
  });

  it("throws a server fault rather than calling it a refusal", async () => {
    const fault = NextlyError.internal({ logContext: { reason: "test" } });
    const { collections } = service(async () => {
      throw fault;
    });
    await expect(
      judgeUpdate(collections, {
        collection: "pages",
        id: "p1",
        data: {},
        opts: {},
      })
    ).rejects.toBe(fault);
  });
});
