/**
 * The owner's instructions and the answer cache together, on each dialect,
 * counting the model's calls for a cacheable task: the cache is keyed by
 * the whole instruction part the pipeline builds, so a repeat is answered
 * from the cache; a changed brand voice, or a changed instruction for a
 * field the run sends, asks the model again; and a protected term the
 * content doesn't use leaves the request, and so the key, as it was, while
 * one it uses changes both.
 */
import {
  getConfiguredTestDialects,
  type TestDialect,
} from "@nextlyhq/plugin-sdk/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CACHED_TASK_NAME,
  startInstructionsSite,
  type InstructionsTestSite,
  type Person,
} from "./__tests__/site";

const SLOW = 180_000;

describe.each(getConfiguredTestDialects())(
  "the owner's AI instructions and the answer cache on %s",
  (dialect: TestDialect) => {
    let t: InstructionsTestSite;
    let manager: Person;

    beforeAll(async () => {
      t = await startInstructionsSite(dialect);
      manager = await t.holding(["manage-ai-settings"]);
    }, SLOW);

    afterAll(async () => {
      await t?.destroy();
    });

    /** Saves one part of the instructions as the manager. */
    async function save(path: string, body: unknown): Promise<void> {
      const saved = await t.route(
        "PUT",
        `/instructions/${path}`,
        manager,
        body
      );
      expect(saved.status, saved.text).toBe(200);
    }

    /** How many times the model is asked for one run of the cacheable task. */
    async function callsForOneRun(): Promise<number> {
      const before = t.models.requests.length;
      expect(await t.run(CACHED_TASK_NAME)).toBeNull();
      return t.models.requests.length - before;
    }

    it(
      "reuses an answer until the brand voice, a sent field's instruction or a term the content uses changes, and not for a term it doesn't use",
      async () => {
        await save("brand-voice", { text: "Warm and plain." });
        // "Harbor Roast" is in the post's title; "Autumn Loop" in nothing.
        await save("protected-terms", {
          terms: ["Harbor Roast", "Autumn Loop"],
        });
        await save("item", {
          collection: "posts",
          field: "title",
          text: "Titles stay short.",
        });

        // The first run asks the model; the same run again is a hit.
        expect(await callsForOneRun()).toBe(1);
        expect(await callsForOneRun()).toBe(0);

        // A new brand voice is a new request: the model is asked again,
        // and the run after that is a hit once more.
        await save("brand-voice", { text: "Warm, plain and short." });
        expect(await callsForOneRun()).toBe(1);
        expect(await callsForOneRun()).toBe(0);

        // So is a new instruction for a field the run sends.
        await save("item", {
          collection: "posts",
          field: "title",
          text: "Titles stay under 60 characters.",
        });
        expect(await callsForOneRun()).toBe(1);
        expect(await callsForOneRun()).toBe(0);

        // A term the content doesn't use, added or taken away, isn't sent,
        // so the request and its key are as they were: still a hit.
        await save("protected-terms", {
          terms: ["Harbor Roast", "Night Shift"],
        });
        expect(await callsForOneRun()).toBe(0);

        // A term the content uses ("morning crowd" is in its body) is sent,
        // and asks the model again.
        await save("protected-terms", {
          terms: ["Harbor Roast", "Night Shift", "Morning Crowd"],
        });
        expect(await callsForOneRun()).toBe(1);
        expect(await callsForOneRun()).toBe(0);
      },
      SLOW
    );
  }
);
