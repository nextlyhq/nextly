/**
 * Each rule a publish of chosen parts is judged by, alone: the entry and the caller's refusals are
 * handed in as read, so each test sets up exactly the state its rule turns on. The plausible broken
 * implementations drop a rule, apply it to the wrong language or part, or move a part the request
 * refused.
 */
import { describe, expect, it, vi } from "vitest";

import type { LifecycleParts } from "../all-locales-lifecycle";
import type { CollectionServiceResult } from "../collection-types";
import type { PublishGate } from "../publish-gate";
import {
  publishParts,
  type PartsField,
  type PartsReads,
  type PartsState,
  type PublishPartsEngines,
  type PublishPartsRequest,
} from "../publish-parts";

const SLUG: PartsField = {
  name: "slug",
  label: "Slug",
  required: true,
  unique: true,
  translatable: true,
};
const TITLE: PartsField = {
  name: "title",
  label: "Title",
  required: true,
  unique: false,
  translatable: true,
};

function stateOf(overrides: Partial<PartsState> = {}): PartsState {
  return {
    configured: ["en", "es", "fr"],
    translated: true,
    sharedMovesEveryLanguage: false,
    defaultLocale: "en",
    sharedLive: true,
    languages: new Map(),
    fields: [],
    requireEveryLanguage: false,
    ...overrides,
  };
}

const OPEN_GATE: PublishGate = {
  refusals: () => Promise.resolve([]),
  judge: () =>
    Promise.resolve({ refusals: [], settle: () => Promise.resolve() }),
};

/** Runs `request` against `reads`, recording each move the request makes. */
async function run(
  request: PublishPartsRequest,
  reads: Partial<PartsReads> & { state: PartsState },
  gate: PublishGate = OPEN_GATE,
  standing: PublishPartsEngines["standing"] = () => Promise.resolve(undefined)
) {
  const moves: { direction: string; parts: LifecycleParts | undefined }[] = [];
  const saves: string[] = [];
  const result = await publishParts("entry-1", request, {
    reads: () =>
      Promise.resolve({
        languageRefusals: new Map(),
        sharedRefusal: null,
        ...reads,
      }),
    standing,
    gate,
    collection: "posts",
    caller: { kind: "trusted" },
    save: locale => {
      saves.push(locale);
      return Promise.resolve({
        success: true,
        statusCode: 200,
        message: "Entry updated successfully",
        data: { id: "entry-1", title: "The whole entry" },
      } satisfies CollectionServiceResult);
    },
    move: (direction, parts) => {
      moves.push({ direction, parts });
      return Promise.resolve({
        success: true,
        statusCode: 200,
        message: "",
        data: { languages: [] },
      } satisfies CollectionServiceResult);
    },
  });
  const issues =
    (
      result as {
        publicData?: {
          errors?: { code: string; path: string; locale?: string }[];
        };
      }
    ).publicData?.errors ?? [];
  return { result, moves, saves, issues };
}

const live = (values: Record<string, unknown> = {}) => ({ live: true, values });
const draft = (values: Record<string, unknown> = {}) => ({
  live: false,
  values,
});

describe("publishing chosen parts, rule by rule", () => {
  // A document marked translated whose languages share one status: the shared part moves every
  // language with it, so a choice including it is a request for every language, and a choice of
  // languages alone is refused.
  describe("a document with one status for every language", () => {
    const oneStatus = () =>
      stateOf({ translated: false, sharedMovesEveryLanguage: true });

    it.each(["publish", "unpublish"] as const)(
      "moves every language when a %s's choice includes the shared part",
      async direction => {
        const { issues, moves } = await run(
          { direction, locales: ["fr"], shared: true },
          { state: oneStatus() }
        );

        expect(issues).toEqual([]);
        // Every language, as `locales: "all"` moves them: no chosen parts.
        expect(moves).toEqual([{ direction, parts: undefined }]);
      }
    );

    it("refuses a choice of languages without the shared part, and moves nothing", async () => {
      const { issues, moves } = await run(
        { direction: "unpublish", locales: ["fr"] },
        { state: oneStatus() }
      );

      expect(issues.map(issue => issue.code)).toEqual(["NOT_TRANSLATED"]);
      expect(moves).toEqual([]);
    });

    it("keeps a document that keeps a status per language choosing its parts", async () => {
      const { issues, moves } = await run(
        { direction: "unpublish", locales: ["fr"], shared: true },
        { state: stateOf() }
      );

      expect(issues).toEqual([]);
      expect(moves).toEqual([
        {
          direction: "unpublish",
          parts: { locales: new Set(["fr"]), shared: true },
        },
      ]);
    });
  });

  // Published by the save its own Publish makes: never moved as parts, nor with every language.
  describe("a document without translations", () => {
    const whole = () => ({ state: stateOf({ translated: false }) });
    const publish = {
      direction: "publish",
      locales: [],
      shared: true,
    } as const;

    it.each([
      [undefined, "en"],
      ["fr", "fr"],
    ])(
      "is saved live in the language its page is open in (%s)",
      async (locale, savedIn) => {
        const { result, moves, saves } = await run(
          { ...publish, ...(locale && { locale }) },
          whole()
        );

        expect(saves).toEqual([savedIn]);
        expect(moves).toEqual([]);
        // The answer of a publish of parts, never the document the save answers with.
        expect(result).toMatchObject({
          success: true,
          message: "Published.",
          data: {
            id: "entry-1",
            languages: [],
            shared: { changes: false, added: false },
          },
        });
        expect(result.data).not.toHaveProperty("title");
      }
    );

    it("is described in that language, saving nothing, with what stays waiting", async () => {
      const draft = (locale: string | null) => ({
        id: `draft-${locale}`,
        locale,
        revision: 1,
      });
      const { result, moves, saves } = await run(
        { ...publish, locale: "fr", describe: true },
        whole(),
        OPEN_GATE,
        () =>
          Promise.resolve({
            main: 3,
            languages: {},
            // German is no longer a language of the site.
            drafts: [draft(null), draft("en"), draft("fr"), draft("de")],
          })
      );

      expect(saves).toEqual([]);
      expect(moves).toEqual([
        {
          direction: "publish",
          parts: { locales: new Set(["fr"]), shared: true },
        },
      ]);
      expect(result.data).toMatchObject({
        waiting: { goesLive: true, stays: ["en"] },
      });
    });

    it("is refused a language the site doesn't have, and saves nothing", async () => {
      const { issues, saves } = await run(
        { ...publish, locale: "de" },
        whole()
      );

      expect(issues.map(issue => issue.code)).toEqual(["UNKNOWN_LANGUAGE"]);
      expect(saves).toEqual([]);
    });

    it("is taken offline, and published in every language, as before", async () => {
      const down = await run({ ...publish, direction: "unpublish" }, whole());
      const all = await run({ direction: "publish", locales: "all" }, whole());

      expect(down.moves).toEqual([
        { direction: "unpublish", parts: { locales: new Set(), shared: true } },
      ]);
      expect(all.moves).toEqual([{ direction: "publish", parts: undefined }]);
      expect([...down.saves, ...all.saves]).toEqual([]);
    });
  });

  it("publishes the shared part of a translated document alone, whatever page asks", async () => {
    const { moves, saves } = await run(
      { direction: "publish", locales: [], shared: true, locale: "fr" },
      { state: stateOf() }
    );

    expect(saves).toEqual([]);
    expect(moves).toEqual([
      { direction: "publish", parts: { locales: new Set(), shared: true } },
    ]);
  });

  it("refuses a request that chooses nothing, and moves nothing", async () => {
    const { issues, moves } = await run(
      { direction: "publish", locales: [] },
      { state: stateOf() }
    );

    expect(issues.map(issue => issue.code)).toEqual(["NOTHING_CHOSEN"]);
    expect(moves).toEqual([]);
  });

  it("names every chosen language the site lacks or the caller may not move", async () => {
    const { issues, moves } = await run(
      { direction: "publish", locales: ["de", "es"] },
      {
        state: stateOf({
          languages: new Map([["es", draft({ title: "Hola" })]]),
        }),
        languageRefusals: new Map([["es", "Not allowed."]]),
      }
    );

    expect(issues.map(issue => [issue.code, issue.locale])).toEqual([
      ["UNKNOWN_LANGUAGE", "de"],
      ["FORBIDDEN", "es"],
    ]);
    expect(moves).toEqual([]);
  });

  it("refuses the shared part a first publish adds, and not one that stays as it is", async () => {
    const reads = {
      languages: new Map([["es", draft({ title: "Hola" })]]),
    };
    const first = await run(
      { direction: "publish", locales: ["es"] },
      { state: stateOf({ ...reads, sharedLive: false }), sharedRefusal: "No." }
    );
    const later = await run(
      { direction: "publish", locales: ["es"] },
      { state: stateOf({ ...reads, sharedLive: true }), sharedRefusal: "No." }
    );

    expect(first.issues.map(issue => [issue.code, issue.path])).toEqual([
      ["FORBIDDEN", "shared"],
    ]);
    expect(later.issues).toEqual([]);
    expect(later.moves).toEqual([
      {
        direction: "publish",
        parts: { locales: new Set(["es"]), shared: false },
      },
    ]);
  });

  it("refuses each part the gate holds back", async () => {
    const gate: PublishGate = {
      refusals: question =>
        Promise.resolve(
          question.parts
            .filter(part => part.kind === "shared")
            .map(part => ({
              part,
              code: "NOT_APPROVED" as const,
              message: "Waiting.",
            }))
        ),
      judge: () =>
        Promise.resolve({ refusals: [], settle: () => Promise.resolve() }),
    };
    const { issues } = await run(
      { direction: "publish", locales: ["es"], shared: true },
      {
        state: stateOf({
          languages: new Map([["es", draft({ title: "Hola" })]]),
        }),
      },
      gate
    );

    // Each refusal carries the gate's own code, so a caller tells "not approved" from other holds.
    expect(issues.map(issue => [issue.code, issue.path])).toEqual([
      ["NOT_APPROVED", "shared"],
    ]);
  });

  it("keeps the shared part while a language not chosen is live, unless every language goes", async () => {
    const state = stateOf({
      languages: new Map([
        ["en", live()],
        ["es", live()],
      ]),
    });
    const some = await run(
      { direction: "unpublish", locales: ["en"], shared: true },
      { state }
    );
    const every = await run(
      { direction: "unpublish", locales: "all" },
      { state }
    );

    expect(some.issues.map(issue => issue.code)).toEqual([
      "LANGUAGES_STILL_LIVE",
    ]);
    expect(every.issues).toEqual([]);
  });

  it("refuses a language going live without its own unique value, but not the default language", async () => {
    const state = stateOf({
      sharedLive: false,
      fields: [SLUG],
      languages: new Map([
        ["en", draft({})],
        ["es", draft({})],
      ]),
    });
    const { issues } = await run(
      { direction: "publish", locales: ["en", "es"] },
      { state }
    );

    expect(issues.map(issue => [issue.code, issue.locale])).toEqual([
      ["UNIQUE_VALUE_REQUIRED_IN_LANGUAGE", "es"],
    ]);
  });

  it("refuses a language without its own required value only where every language must hold one", async () => {
    const languages = new Map([["es", draft({})]]);
    const required = await run(
      { direction: "publish", locales: ["es"] },
      {
        state: stateOf({
          fields: [TITLE],
          languages,
          requireEveryLanguage: true,
        }),
      }
    );
    const fallback = await run(
      { direction: "publish", locales: ["es"] },
      {
        state: stateOf({
          fields: [TITLE],
          languages,
          requireEveryLanguage: false,
        }),
      }
    );

    expect(required.issues.map(issue => [issue.code, issue.locale])).toEqual([
      ["REQUIRED_IN_LANGUAGE", "es"],
    ]);
    expect(fallback.issues).toEqual([]);
    expect(fallback.moves).toHaveLength(1);
  });

  it("says what a description was made from, read before anything it says", async () => {
    const asked: string[] = [];
    const result = await publishParts(
      "entry-1",
      { direction: "publish", locales: ["es"], shared: true, describe: true },
      {
        standing: () => {
          asked.push("standing");
          return Promise.resolve({
            main: 7,
            languages: { en: 2, es: 3 },
            drafts: [],
          });
        },
        reads: () => {
          asked.push("reads");
          return Promise.resolve({
            state: stateOf(),
            languageRefusals: new Map(),
            sharedRefusal: null,
          });
        },
        gate: OPEN_GATE,
        collection: "posts",
        caller: { kind: "trusted" },
        save: () => {
          asked.push("save");
          return Promise.resolve({
            success: true,
            statusCode: 200,
            message: "",
            data: null,
          });
        },
        move: () => {
          asked.push("describe");
          return Promise.resolve({
            success: true,
            statusCode: 200,
            message: "",
            data: { languages: [] },
          } satisfies CollectionServiceResult);
        },
      }
    );

    expect(asked).toEqual(["standing", "reads", "describe"]);
    expect(result.data).toMatchObject({ _rev: "7.es:3" });
  });

  it("says what a description refused for want of approval alone was made from, and refuses it still", async () => {
    const holding = (
      code: "NOT_APPROVED" | "WITHOUT_REVIEW_REFUSED"
    ): PublishGate => ({
      ...OPEN_GATE,
      refusals: question =>
        Promise.resolve(
          question.parts.map(part => ({ part, code, message: "Held." }))
        ),
    });
    const standing = () =>
      Promise.resolve({ main: 7, languages: { en: 2, es: 3 }, drafts: [] });
    const describedIn = (result: CollectionServiceResult) =>
      (result.publicData as { described?: { _rev?: string } } | undefined)
        ?.described;
    const asked: PublishPartsRequest = {
      direction: "publish",
      locales: ["es"],
      describe: true,
    };

    const held = await run(
      asked,
      { state: stateOf() },
      holding("NOT_APPROVED"),
      standing
    );
    expect(held.result.success).toBe(false);
    expect(held.issues.map(issue => issue.code)).toEqual(["NOT_APPROVED"]);
    expect(held.moves).toEqual([]);
    expect(describedIn(held.result)).toMatchObject({ _rev: "7.es:3" });

    // Any other refusal says nothing more.
    for (const other of [
      await run(
        asked,
        {
          state: stateOf(),
          languageRefusals: new Map([["es", "No."]]),
        },
        holding("NOT_APPROVED"),
        standing
      ),
      await run(
        asked,
        { state: stateOf() },
        holding("WITHOUT_REVIEW_REFUSED"),
        standing
      ),
      await run(
        { ...asked, describe: false },
        { state: stateOf() },
        holding("NOT_APPROVED"),
        standing
      ),
    ]) {
      expect(other.result.success).toBe(false);
      expect(describedIn(other.result)).toBeUndefined();
    }
  });

  it("reads what it stands at for a description alone", async () => {
    const standing = vi.fn(() => Promise.resolve(undefined));
    const { result } = await run(
      { direction: "publish", locales: ["es"], shared: true },
      { state: stateOf() },
      OPEN_GATE,
      standing
    );
    expect(result.success).toBe(true);
    expect(standing).not.toHaveBeenCalled();
    expect(result.data).not.toHaveProperty("_rev");
  });

  it("answers a caller's refusal before a failure to read what it stands at", async () => {
    const failing = () => Promise.reject(new Error("unreadable"));
    const asked: PublishPartsRequest = {
      direction: "publish",
      locales: ["es"],
      describe: true,
    };
    const { issues } = await run(
      asked,
      { state: stateOf(), languageRefusals: new Map([["es", "No."]]) },
      OPEN_GATE,
      failing
    );
    expect(issues.length).toBeGreaterThan(0);
    await expect(
      run(asked, { state: stateOf() }, OPEN_GATE, failing)
    ).rejects.toThrow("unreadable");
  });

  it("does not judge a language already live again", async () => {
    const { issues } = await run(
      { direction: "publish", locales: ["es"] },
      {
        state: stateOf({
          fields: [SLUG],
          languages: new Map([["es", live({})]]),
        }),
      }
    );

    expect(issues).toEqual([]);
  });
});
