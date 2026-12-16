/**
 * Where the words an author saves are kept, and how they are read back: only
 * known words of the languages given, a write only from the plugin's own
 * route, and a read that never stops a form from drawing.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import {
  VISITOR_WORDS_SLUG,
  VISITOR_WORDS_WRITE_CONTEXT,
  readSavedWords,
  savedWordsOf,
  visitorWordsCacheTags,
  visitorWordsSingle,
} from "./saved-visitor-words";

describe("the saved words, as read back", () => {
  it("keep each language's known words and drop everything else", () => {
    expect(
      savedWordsOf({
        fr: { choose: "Faites votre choix…", retired: "x", other: 3 },
        de: { other: "  " },
        nl: "not words",
      })
    ).toEqual({ fr: { choose: "Faites votre choix…" } });
  });

  it("are none for a value that is not words by language", () => {
    expect(savedWordsOf(null)).toEqual({});
    expect(savedWordsOf("words")).toEqual({});
    expect(savedWordsOf([{ choose: "x" }])).toEqual({});
  });

  it("keep only the languages asked for, where some are named", () => {
    expect(
      savedWordsOf(
        { fr: { other: "Autre chose" }, de: { other: "Sonstiges" } },
        ["fr", "en"]
      )
    ).toEqual({ fr: { other: "Autre chose" } });
  });
});

describe("reading the saved words for a form", () => {
  const logger = () => ({ warn: vi.fn() });

  it("answers what the Single holds", async () => {
    const log = logger();
    const words = await readSavedWords(
      async () => ({ words: { fr: { other: "Autre chose" } } }),
      log
    );
    expect(words).toEqual({ fr: { other: "Autre chose" } });
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("answers none, and says so once, when the read fails", async () => {
    const log = logger();
    const failing = async () => {
      throw new Error("connection lost");
    };
    expect(await readSavedWords(failing, log)).toEqual({});
    expect(await readSavedWords(failing, log)).toEqual({});
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it("answers none, and asks for the migration once, before the database has the Single", async () => {
    const log = logger();
    const unmigrated = async () => {
      throw new NextlyError({
        code: "ENTITY_NOT_MIGRATED",
        publicMessage: "Not migrated.",
        statusCode: 503,
      });
    };
    expect(await readSavedWords(unmigrated, log)).toEqual({});
    expect(await readSavedWords(unmigrated, log)).toEqual({});
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(String(log.warn.mock.calls[0]?.[0])).toContain("nextly migrate");
  });
});

describe("the Single the words are kept in", () => {
  const single = visitorWordsSingle();

  it("is hidden, one shared value for every language, and expires the words tag", () => {
    expect(single.slug).toBe(VISITOR_WORDS_SLUG);
    expect(single.admin?.hidden).toBe(true);
    expect(single.localized).not.toBe(true);
    expect(single.revalidate?.tags).toEqual(visitorWordsCacheTags());
    expect(visitorWordsCacheTags()[0]).toContain("visitor-words");
  });

  it("refuses a write that did not come through the words route", () => {
    const [beforeValidate] = single.hooks?.beforeValidate ?? [];
    const [beforeChange] = single.hooks?.beforeChange ?? [];
    for (const hook of [beforeValidate, beforeChange]) {
      expect(() => hook?.({ context: {} } as never)).toThrow(/Visitor words/);
      expect(() =>
        hook?.({ context: { ...VISITOR_WORDS_WRITE_CONTEXT } } as never)
      ).not.toThrow();
    }
  });
});
