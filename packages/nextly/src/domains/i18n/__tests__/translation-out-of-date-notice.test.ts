/**
 * The "Translation out of date" item's declaration: a For-you item, never critical, emailed as a
 * daily summary, in the words the Inbox shows, about one language of one document.
 */
import { describe, expect, it } from "vitest";

import { isCriticalKind, noticeEmailTiming } from "../../notices/notice-kinds";
import {
  TRANSLATION_OUT_OF_DATE_NOTICE,
  translationNoticeTitle,
  translationSubjectId,
  translationSubjectOf,
} from "../translation-out-of-date-notice";

describe("the translation out-of-date item's kind", () => {
  it("is a For-you item, not critical, emailed as a daily summary", () => {
    expect(TRANSLATION_OUT_OF_DATE_NOTICE.intent).toBe("activity");
    expect(isCriticalKind(TRANSLATION_OUT_OF_DATE_NOTICE)).toBe(false);
    expect(TRANSLATION_OUT_OF_DATE_NOTICE.channels).toEqual({
      inApp: true,
      email: true,
      emailTiming: "daily",
    });
    expect(noticeEmailTiming(TRANSLATION_OUT_OF_DATE_NOTICE)).toBe("daily");
    expect(TRANSLATION_OUT_OF_DATE_NOTICE.label).toBe(
      "Translations out of date"
    );
    // In the area's namespace, which core keeps for its own kinds; the Inbox
    // row names that namespace "Translations".
    expect(TRANSLATION_OUT_OF_DATE_NOTICE.key.split(".")[0]).toBe("i18n");
  });

  it("names the document and both languages, as the agreed Inbox row says it", () => {
    expect(
      translationNoticeTitle({
        locale: "ur",
        source: "en",
        behind: "d1",
        document: "About us",
        language: "Urdu",
        sourceLanguage: "English",
      })
    ).toBe("“About us” needs Urdu updated after the English change");
    // Before it is shown to a reader, nothing names the document, and a language is its code.
    expect(
      translationNoticeTitle({ locale: "ur", source: "en", behind: "d1" })
    ).toBe("A document needs ur updated after the en change");
  });

  it("stores no title and no language names: they are filled in for the reader", () => {
    const stored = TRANSLATION_OUT_OF_DATE_NOTICE.data.parse({
      locale: "ur",
      source: "en",
      behind: "d1",
    });
    expect(stored).toEqual({ locale: "ur", source: "en", behind: "d1" });
  });

  it("names one language of one document as its subject, and reads it back", () => {
    const document = {
      scopeKind: "collection" as const,
      scopeSlug: "pages",
      entryId: "a:b",
    };
    const subject = translationSubjectId(document, "ur");
    expect(subject).toBe("ur:collection:pages:a:b");
    expect(translationSubjectOf(subject)).toEqual({
      locale: "ur",
      documentSubjectId: "collection:pages:a:b",
    });
    // Two languages of one document are two subjects, so two items.
    expect(translationSubjectId(document, "fr")).not.toBe(subject);
    expect(translationSubjectOf("collection:pages")).toBeNull();
    expect(translationSubjectOf(":collection:pages:1")).toBeNull();
  });
});
