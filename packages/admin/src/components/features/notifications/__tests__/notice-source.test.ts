import { describe, expect, it } from "vitest";

import { noticeSource } from "../notice-source";

describe("where an Inbox row says an item came from", () => {
  it("names a core area by its namespace, as words", () => {
    expect(noticeSource({ kind: "releases.stopped" })).toBe("Releases");
    expect(noticeSource({ kind: "document-lock.taken-over" })).toBe(
      "Document lock"
    );
  });

  it("names the translations area by its word, never by its key", () => {
    expect(noticeSource({ kind: "i18n.translation-out-of-date" })).toBe(
      "Translations"
    );
  });

  it("keeps a plugin's own item named by the plugin, whatever its key says", () => {
    expect(
      noticeSource({
        kind: "billing.invoice-due",
        source: { plugin: "billing", label: "Billing" },
      })
    ).toBe("Billing");
    // The source is asked first, so the core words never rename a plugin's item.
    expect(
      noticeSource({
        kind: "i18n.anything",
        source: { plugin: "i18n-tools", label: "Language tools" },
      })
    ).toBe("Language tools");
  });
});
