/**
 * The usage data notice: which site notice version is in force, whether a
 * person is owed it, and how a dismissal is kept.
 *
 * The properties that separate a correct notice from a plausible broken one:
 *
 * - nothing is in force while the site sends nothing, whatever the catalog's
 *   version, so no one is told a site "now shares" while it shares nothing;
 * - a dismissal is per person and per version: a boolean "seen" never shows
 *   a later version, and a site-wide mark hides it from everyone;
 * - a dismissal only raises the stored version, and never past the version
 *   in force, so a person can't dismiss a version that hasn't shipped yet;
 * - a site first started under a version is not told that version is new.
 */
import { SITE_NOTICE_VERSION } from "@nextlyhq/telemetry";
import { describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { USAGE_META_KEYS } from "../keys";
import {
  markNoticeSeen,
  noticeSeenKey,
  pendingUsageNotice,
  readNoticeSeen,
} from "../notice";
import { siteNoticeVersionInForce } from "../notice-version";

import { fakeMeta } from "./fake-meta";

const PERSON = "user-1";
const OTHER = "user-2";
/** Switch on, nothing locking it. */
const OPEN: Record<string, string> = {};
const SWITCH_OFF = {
  changeId: "c-1",
  enabled: false,
  changedAt: "2026-12-08T10:00:00.000Z",
  changedBy: { type: "user", id: PERSON },
  via: "settings",
};

describe("siteNoticeVersionInForce", () => {
  it("is the catalog's on this release, which sends a site's usage data", async () => {
    expect(await siteNoticeVersionInForce()).toBe(SITE_NOTICE_VERSION);
  });

  it("is the catalog's site notice version once the site sends", async () => {
    // The control: the gate is the only thing holding the version at 0.
    expect(SITE_NOTICE_VERSION).toBeGreaterThan(0);
    expect(await siteNoticeVersionInForce(true)).toBe(SITE_NOTICE_VERSION);
  });

  it("is 0 with the gate closed whatever the catalog says", async () => {
    expect(await siteNoticeVersionInForce(false)).toBe(0);
  });
});

describe("noticeSeenKey", () => {
  it("is one key per person under the site's own prefix", () => {
    expect(noticeSeenKey(PERSON)).toBe("usage.noticeSeen.user-1");
    expect(noticeSeenKey(PERSON)).not.toBe(noticeSeenKey(OTHER));
  });

  it("refuses an empty id, which would be one key for everyone", () => {
    expect(() => noticeSeenKey("")).toThrow(NextlyError);
  });
});

describe("readNoticeSeen", () => {
  it.each([
    ["no row", undefined],
    ["text", "yes"],
    ["a negative number", -1],
    ["a fraction", 1.5],
    ["a boolean", true],
  ])("reads %s as 0", async (_name, value) => {
    const meta = fakeMeta(
      value === undefined ? {} : { [noticeSeenKey(PERSON)]: value }
    );
    expect(await readNoticeSeen(meta, PERSON)).toBe(0);
  });

  it("reads a stored version as itself", async () => {
    const meta = fakeMeta({ [noticeSeenKey(PERSON)]: 3 });
    expect(await readNoticeSeen(meta, PERSON)).toBe(3);
  });
});

describe("pendingUsageNotice", () => {
  const ask = (
    meta: ReturnType<typeof fakeMeta>,
    inForce: number,
    env: Record<string, string> = OPEN
  ) => pendingUsageNotice({ meta, env, userId: PERSON, inForce });

  it("owes no one anything while no version is in force", async () => {
    expect(await ask(fakeMeta(), 0)).toBeNull();
  });

  it("owes a person who has dismissed nothing the version in force", async () => {
    expect(await ask(fakeMeta(), 1)).toEqual({ version: 1 });
  });

  it("owes nothing while the switch is off", async () => {
    const meta = fakeMeta({ [USAGE_META_KEYS.enabled]: SWITCH_OFF });
    expect(await ask(meta, 1)).toBeNull();
  });

  it.each(["NEXTLY_TELEMETRY_DISABLED", "DO_NOT_TRACK"])(
    "owes nothing while %s locks the switch",
    async variable => {
      expect(await ask(fakeMeta(), 1, { [variable]: "1" })).toBeNull();
    }
  );

  it("owes nothing for a version the person dismissed, and the next version again", async () => {
    const meta = fakeMeta({ [noticeSeenKey(PERSON)]: 1 });
    expect(await ask(meta, 1)).toBeNull();
    expect(await ask(meta, 2)).toEqual({ version: 2 });
  });

  it("reads only the person's own mark", async () => {
    const meta = fakeMeta({ [noticeSeenKey(OTHER)]: 1 });
    expect(await ask(meta, 1)).toEqual({ version: 1 });
  });

  it("owes nothing for the version the site was first started under, and a later one again", async () => {
    const meta = fakeMeta({ [USAGE_META_KEYS.noticeBaseline]: 1 });
    expect(await ask(meta, 1)).toBeNull();
    expect(await ask(meta, 2)).toEqual({ version: 2 });
  });

  it("owes the version in force over a malformed mark", async () => {
    const meta = fakeMeta({ [noticeSeenKey(PERSON)]: "seen" });
    expect(await ask(meta, 1)).toEqual({ version: 1 });
  });
});

describe("markNoticeSeen", () => {
  const stored = (meta: ReturnType<typeof fakeMeta>, userId = PERSON) => {
    const raw = meta.rows.get(noticeSeenKey(userId));
    return raw === undefined ? undefined : (JSON.parse(raw) as unknown);
  };

  it("keeps the version a person dismissed, under their own key only", async () => {
    const meta = fakeMeta();
    await markNoticeSeen({ meta, userId: PERSON, version: 1, inForce: 1 });
    expect(stored(meta)).toBe(1);
    expect(stored(meta, OTHER)).toBeUndefined();
  });

  it.each([
    ["a version not yet in force", 2, 1],
    ["any version while none is in force", 1, 0],
    ["version 0", 0, 1],
  ])("refuses %s and stores nothing", async (_name, version, inForce) => {
    const meta = fakeMeta();
    await expect(
      markNoticeSeen({ meta, userId: PERSON, version, inForce })
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(meta.rows.size).toBe(0);
  });

  it("never lowers a stored version", async () => {
    const meta = fakeMeta({ [noticeSeenKey(PERSON)]: 2 });
    await markNoticeSeen({ meta, userId: PERSON, version: 1, inForce: 2 });
    expect(stored(meta)).toBe(2);
  });

  it("raises a lower stored version", async () => {
    const meta = fakeMeta({ [noticeSeenKey(PERSON)]: 1 });
    await markNoticeSeen({ meta, userId: PERSON, version: 2, inForce: 2 });
    expect(stored(meta)).toBe(2);
  });

  it("replaces a malformed mark", async () => {
    const meta = fakeMeta({ [noticeSeenKey(PERSON)]: "seen" });
    await markNoticeSeen({ meta, userId: PERSON, version: 1, inForce: 1 });
    expect(stored(meta)).toBe(1);
  });

  it("is a no-op for a version already dismissed", async () => {
    const meta = fakeMeta({ [noticeSeenKey(PERSON)]: 1 });
    await markNoticeSeen({ meta, userId: PERSON, version: 1, inForce: 1 });
    expect(stored(meta)).toBe(1);
    expect(meta.compareAndSet).not.toHaveBeenCalled();
    expect(meta.insertIfAbsent).not.toHaveBeenCalled();
  });

  it("gives up with a conflict when the row keeps moving under it", async () => {
    const meta = fakeMeta({ [noticeSeenKey(PERSON)]: 1 });
    meta.compareAndSet.mockImplementation(async () => false);
    await expect(
      markNoticeSeen({ meta, userId: PERSON, version: 2, inForce: 2 })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(meta.compareAndSet).toHaveBeenCalledTimes(3);
    expect(stored(meta)).toBe(1);
  });

  it("settles a lost race to the winner's equal or higher version without an error", async () => {
    const meta = fakeMeta();
    // Another request inserts first, between the read and this insert.
    meta.insertIfAbsent.mockImplementationOnce(async (key: string) => {
      meta.rows.set(key, JSON.stringify(1));
    });
    await markNoticeSeen({ meta, userId: PERSON, version: 1, inForce: 1 });
    expect(stored(meta)).toBe(1);
    expect(vi.mocked(meta.compareAndSet)).not.toHaveBeenCalled();
  });

  it("raises past a lower version that won the race to insert", async () => {
    const meta = fakeMeta();
    // The same person's older tab dismisses version 1 first, in between.
    meta.insertIfAbsent.mockImplementationOnce(async (key: string) => {
      meta.rows.set(key, JSON.stringify(1));
    });
    await markNoticeSeen({ meta, userId: PERSON, version: 2, inForce: 2 });
    expect(stored(meta)).toBe(2);
  });
});
