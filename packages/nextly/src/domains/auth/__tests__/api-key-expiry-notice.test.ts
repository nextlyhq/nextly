/**
 * The API key expiry alert as declared, the words it says at each stage, and
 * the stage a key has reached.
 *
 * The days are counted from the key's expiry when the text is read, so each
 * case reads it at a fixed instant; a text frozen at the stage's mark (always
 * "14 days") or counted down rather than up (2.5 days said as 2) fails.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../services/lib/permissions", () => ({
  isSuperAdmin: vi.fn(async (userId: string) => userId === "admin"),
}));

import { container } from "../../../di/container";
import {
  clearNoticeKindsForTests,
  registerNoticeKind,
} from "../../notices/notice-kinds";
import { closeApiKeyExpiryAlert } from "../api-key-expiry-alerts";
import {
  API_KEY_EXPIRY_NOTICE,
  apiKeyExpiryWords,
  apiKeysNoLongerExpiring,
  expiryStage,
} from "../api-key-expiry-notice";
import type { VersionsSelectOptions } from "../../versions/db-api";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-03T12:00:00.000Z");

function later(ms: number): Date {
  return new Date(NOW.getTime() + ms);
}

afterEach(() => {
  clearNoticeKindsForTests();
  vi.restoreAllMocks();
});

describe("the API key expiry alert as declared", () => {
  it("is an alert that is not critical, in the app and by email an hour after it if still unread", () => {
    expect(API_KEY_EXPIRY_NOTICE.intent).toBe("operational");
    expect(API_KEY_EXPIRY_NOTICE.critical).toBe(false);
    expect(API_KEY_EXPIRY_NOTICE.channels).toEqual({
      inApp: true,
      email: true,
      emailTiming: "ifUnread",
    });
  });

  it("declares its email defaults: on, an hour after the alert if still unread", () => {
    // The spec's defaults for this kind. Nothing sends notice email by a
    // kind's channels yet; this is what that sending will read.
    expect(API_KEY_EXPIRY_NOTICE.channels?.email).toBe(true);
    expect(API_KEY_EXPIRY_NOTICE.channels?.emailTiming).toBe("ifUnread");
  });

  it("is about a key, closes by its own rule, and names no audience", () => {
    expect(API_KEY_EXPIRY_NOTICE.subjectType).toBe("api-key");
    expect(typeof API_KEY_EXPIRY_NOTICE.resolve).toBe("function");
    // An audience would show it to everyone holding a permission; it goes to
    // the key's owner and the super admins alone.
    expect(API_KEY_EXPIRY_NOTICE.audience).toBeUndefined();
  });

  it("registers", () => {
    expect(() => registerNoticeKind(API_KEY_EXPIRY_NOTICE)).not.toThrow();
  });
});

describe("the alert's words", () => {
  const zapier = (stage: "14-days" | "3-days" | "expired", left: number) => ({
    name: "Zapier",
    expiresAt: later(left).toISOString(),
    stage,
  });

  it("counts the real days left in the 14-day stage", () => {
    expect(apiKeyExpiryWords(zapier("14-days", 14 * DAY), NOW).title).toBe(
      "API key “Zapier” expires in 14 days"
    );
    expect(apiKeyExpiryWords(zapier("14-days", 7 * DAY), NOW).title).toBe(
      "API key “Zapier” expires in 7 days"
    );
  });

  it("says 3 days for a key two and a half days away, and 1 day in the singular", () => {
    expect(apiKeyExpiryWords(zapier("3-days", 2.5 * DAY), NOW).title).toBe(
      "API key “Zapier” expires in 3 days"
    );
    expect(apiKeyExpiryWords(zapier("3-days", 0.5 * DAY), NOW).title).toBe(
      "API key “Zapier” expires in 1 day"
    );
  });

  it("says expired once recorded so, and once the expiry has passed whatever stage was recorded", () => {
    expect(apiKeyExpiryWords(zapier("expired", -DAY), NOW).title).toBe(
      "API key “Zapier” expired"
    );
    expect(apiKeyExpiryWords(zapier("3-days", -1), NOW).title).toBe(
      "API key “Zapier” expired"
    );
  });

  it("renders at the moment it is read, and says when the key is gone", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    try {
      const data = zapier("3-days", 3 * DAY);
      expect(
        API_KEY_EXPIRY_NOTICE.render(data, { subjectGone: false })
      ).toEqual({ title: "API key “Zapier” expires in 3 days" });
      expect(API_KEY_EXPIRY_NOTICE.render(data, { subjectGone: true })).toEqual(
        {
          title: "API key “Zapier” expires in 3 days",
          body: "The key has since been deleted.",
        }
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the stage a key has reached", () => {
  it.each([
    [15 * DAY, null],
    [14 * DAY + 1, null],
    [14 * DAY, "14-days"],
    [3 * DAY + 1, "14-days"],
    [3 * DAY, "3-days"],
    [1, "3-days"],
    [0, "expired"],
    [-DAY, "expired"],
  ] as const)("%d ms before its expiry: %s", (left, stage) => {
    expect(expiryStage(later(left), NOW)).toBe(stage);
  });
});

describe("closing a revoked key's alert", () => {
  it("logs a failure by the key's id and name alone, and does not throw", async () => {
    const has = vi.spyOn(container, "has").mockReturnValue(true);
    vi.spyOn(container, "get").mockReturnValue({
      resolve: () => Promise.reject(new Error("notices table locked")),
    });
    const warn = vi.fn();

    await expect(
      closeApiKeyExpiryAlert({ id: "key-1", name: "Zapier" }, { warn })
    ).resolves.toBeUndefined();

    expect(has).toHaveBeenCalledWith("noticesService");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toEqual({
      keyId: "key-1",
      keyName: "Zapier",
      error: "notices table locked",
    });
  });

  it("closes the key's alert for everyone through the notices service", async () => {
    vi.spyOn(container, "has").mockReturnValue(true);
    const resolve = vi.fn().mockResolvedValue(2);
    vi.spyOn(container, "get").mockReturnValue({ resolve });
    const warn = vi.fn();

    await closeApiKeyExpiryAlert({ id: "key-1", name: "Zapier" }, { warn });

    expect(resolve).toHaveBeenCalledWith({
      kind: API_KEY_EXPIRY_NOTICE,
      subjectId: "key-1",
    });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("who may read an alert", () => {
  const data = {
    name: "Zapier",
    expiresAt: later(3 * DAY).toISOString(),
    stage: "3-days" as const,
  };
  const notices = [
    { id: "n-own", subjectId: "key-own", data },
    { id: "n-other", subjectId: "key-other", data },
  ];

  /**
   * An adapter on `dialect` whose keys table holds the two keys, the first
   * owned by `ownerSpelling`.
   */
  function keysTable(dialect = "postgresql", ownerSpelling = "owner") {
    vi.spyOn(container, "has").mockReturnValue(true);
    vi.spyOn(container, "get").mockReturnValue({
      dialect,
      select: async () => [
        { id: "key-own", userId: ownerSpelling },
        { id: "key-other", userId: "someone-else" },
      ],
    });
  }

  it("on MySQL, shows the owner their key's alert when the key's row spells their id in another case", async () => {
    keysTable("mysql", "OWNER");
    const readable = await API_KEY_EXPIRY_NOTICE.readable?.("owner", notices);
    expect([...(readable?.keys() ?? [])]).toEqual(["n-own"]);
  });

  it("elsewhere, compares ids exactly, as the database does", async () => {
    keysTable("postgresql", "OWNER");
    const readable = await API_KEY_EXPIRY_NOTICE.readable?.("owner", notices);
    expect(readable?.size).toBe(0);
  });

  it("shows a super admin every alert", async () => {
    keysTable();
    const readable = await API_KEY_EXPIRY_NOTICE.readable?.("admin", notices);
    expect([...(readable?.keys() ?? [])].sort()).toEqual(["n-other", "n-own"]);
  });

  it("shows anyone else only the alerts about their own keys", async () => {
    keysTable();
    const readable = await API_KEY_EXPIRY_NOTICE.readable?.("owner", notices);
    expect([...(readable?.keys() ?? [])]).toEqual(["n-own"]);
    // A former super admin who owns neither key sees neither.
    const former = await API_KEY_EXPIRY_NOTICE.readable?.("former", notices);
    expect(former?.size).toBe(0);
  });
});

describe("the alert's link", () => {
  it("leads to the key's page, its id encoded as one path segment, and to none for a key gone", async () => {
    vi.spyOn(container, "has").mockReturnValue(true);
    vi.spyOn(container, "get").mockReturnValue({
      select: async () => [{ id: "key/1 ?x" }],
    });
    const links = await API_KEY_EXPIRY_NOTICE.link?.(["key/1 ?x", "gone"]);
    expect(links?.get("key/1 ?x")).toBe(
      "/admin/settings/api-keys/edit/key%2F1%20%3Fx"
    );
    expect(links?.has("gone")).toBe(false);
  });
});

describe("which keys' alerts are over", () => {
  it("reads at most 500 keys a statement, however many alerts are open", async () => {
    const ids = Array.from({ length: 1201 }, (_, at) => `key-${at}`);
    const sizes: number[] = [];
    const db = {
      select: async <T>(
        _table: string,
        options?: VersionsSelectOptions
      ): Promise<T[]> => {
        // The ids of this statement: its first condition's list.
        const first = options?.where?.and?.[0];
        const run =
          first !== undefined && "value" in first && Array.isArray(first.value)
            ? first.value
            : [];
        sizes.push(run.length);
        // Every key gone, so every alert is over.
        return [];
      },
    };
    const over = await apiKeysNoLongerExpiring(db, ids, NOW);
    expect(over.size).toBe(1201);
    expect(sizes).toEqual([500, 500, 201]);
  });

  it("keeps an expired key's alert open, and closes a revoked, unlimited or far one", async () => {
    const db = {
      select: async <T>(): Promise<T[]> =>
        [
          { id: "expired", isActive: 1, expiresAt: later(-DAY) },
          { id: "near", isActive: true, expiresAt: later(2 * DAY) },
          { id: "revoked", isActive: 0, expiresAt: later(2 * DAY) },
          { id: "unlimited", isActive: true, expiresAt: null },
          { id: "far", isActive: true, expiresAt: later(15 * DAY) },
        ] as T[],
    };
    const over = await apiKeysNoLongerExpiring(
      db,
      ["expired", "near", "revoked", "unlimited", "far", "gone"],
      NOW
    );
    expect([...over].sort()).toEqual(["far", "gone", "revoked", "unlimited"]);
  });
});
