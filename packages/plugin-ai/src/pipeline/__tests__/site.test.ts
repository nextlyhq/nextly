/**
 * The site's one read of content: through the reader core hands the run,
 * judged as the run's caller (their key's scope and their claims included),
 * never through the plugin's own services. An entry is read with its
 * relationships as ids (depth 0); a Single through the reader's own read of
 * Singles. A run with no reader reads nothing.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import type { AIRunContentReader, AIRunDocument } from "nextly/ai-contract";
import { describe, expect, it } from "vitest";

import { siteOf } from "../site";

import { altTextTask, rejection, requestFor } from "./fixtures";

/** A plugin context whose own content services fail the case if used. */
function contextOf(): PluginContext {
  const forbidden = () =>
    Promise.reject(new Error("read through the plugin's own services"));
  return {
    db: { table: () => ({}) },
    services: {
      collections: { listEntries: forbidden, findEntryById: forbidden },
      users: { findById: forbidden },
    },
  } as unknown as PluginContext;
}

/** A reader that keeps each read it is asked for and answers `answer`. */
function readerAnswering(answer: AIRunDocument) {
  const asked: unknown[][] = [];
  const reader: AIRunContentReader = {
    listEntries: (...args) => {
      asked.push(["listEntries", ...args]);
      return Promise.resolve({
        data: [answer],
        meta: { total: 1, limit: 1, offset: 0, hasMore: false },
      } as unknown as Awaited<ReturnType<AIRunContentReader["listEntries"]>>);
    },
    findEntryById: (...args) => {
      asked.push(["findEntryById", ...args]);
      return Promise.resolve(answer);
    },
    count: (...args) => {
      asked.push(["count", ...args]);
      return Promise.resolve(1);
    },
    findSingle: (...args) => {
      asked.push(["findSingle", ...args]);
      return Promise.resolve(answer);
    },
  };
  return { reader, asked };
}

describe("the site's read of a run's target", () => {
  it("reads an entry through the run's reader, its relationships as ids", async () => {
    const { reader, asked } = readerAnswering({ id: "p1", title: "Spring" });
    const entry = await siteOf(contextOf()).readTarget(
      { ...requestFor(altTextTask()), content: reader },
      "posts",
      "p1"
    );
    expect(entry).toEqual({ id: "p1", title: "Spring" });
    expect(asked).toEqual([
      [
        "listEntries",
        "posts",
        {
          where: { id: { equals: "p1" } },
          depth: 0,
          pagination: { limit: 1 },
        },
      ],
    ]);
  });

  it("reads a Single through the reader's own read of Singles, its relationships as ids", async () => {
    const { reader, asked } = readerAnswering({ id: "s1", motto: "Ride on" });
    const single = await siteOf(contextOf()).readTarget(
      { ...requestFor(altTextTask()), content: reader },
      "site-settings",
      undefined
    );
    expect(single).toEqual({ id: "s1", motto: "Ride on" });
    // Depth 0: its relationships go as ids, as an entry's do.
    expect(asked).toEqual([["findSingle", "site-settings", { depth: 0 }]]);
  });

  it("reads nothing for a run with no reader", async () => {
    const { content: _reader, ...unread } = requestFor(altTextTask());
    expect(
      await rejection(siteOf(contextOf()).readTarget(unread, "posts", "p1"))
    ).toMatchObject({ code: "AI_RUN_HAS_NO_READER" });
  });
});
