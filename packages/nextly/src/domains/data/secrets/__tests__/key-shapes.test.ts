/**
 * The key-shape scan finds the live keys people paste into content, and stays
 * quiet on the look-alikes that are meant to be shared or are placeholders.
 *
 * Every key below is assembled at run time from obvious filler, so no file in
 * the repository holds a string a secret scanner would flag.
 */

import { describe, expect, it } from "vitest";

import { findKeyShapes } from "../key-shapes";

const filler = (n: number, ch = "A"): string => ch.repeat(n);

const LIVE_PAYMENT = ["sk", "live", filler(24, "a")].join("_");
const LIVE_RESTRICTED = ["rk", "live", filler(24, "b")].join("_");
const TEST_PAYMENT = ["sk", "test", filler(24, "a")].join("_");
const PUBLISHABLE = ["pk", "live", filler(24, "a")].join("_");
const SLACK_HOOK = `https://hooks.slack.com/services/T${filler(8)}/B${filler(8)}/${filler(24, "x")}`;
const DISCORD_HOOK = `https://discord.com/api/webhooks/123456789012/${filler(40, "y")}`;
const SLACK_TOKEN = `xoxb-${filler(12, "1")}-${filler(12, "2")}`;
const ACCESS_KEY = `AKIA${filler(16, "Q")}`;
const EXAMPLE_ACCESS_KEY = "AKIAIOSFODNN7EXAMPLE";
const DB_WITH_PASSWORD = `postgres://app:${filler(12, "z")}@db.internal:5432/site`;

describe("findKeyShapes", () => {
  it.each([
    ["a live payment secret key", LIVE_PAYMENT, "payment-live-key"],
    ["a live restricted payment key", LIVE_RESTRICTED, "payment-live-key"],
    ["a chat incoming-webhook address", SLACK_HOOK, "chat-webhook-address"],
    [
      "a second chat service's webhook address",
      DISCORD_HOOK,
      "chat-webhook-address",
    ],
    ["a chat bot token", SLACK_TOKEN, "chat-token"],
    ["a cloud access key id", ACCESS_KEY, "cloud-access-key"],
    [
      "a database address with a password",
      DB_WITH_PASSWORD,
      "database-address-with-password",
    ],
  ])("finds %s inside ordinary text", (_label, key, kind) => {
    const text = `Before the key ${key} and after it.`;
    const found = findKeyShapes(text);
    expect(found).toHaveLength(1);
    expect(found[0].kind).toBe(kind);
    expect(text.slice(found[0].start, found[0].end)).toBe(key);
  });

  it.each([
    ["a test payment key", TEST_PAYMENT],
    ["a publishable payment key", PUBLISHABLE],
    ["the documented example access key id", EXAMPLE_ACCESS_KEY],
    ["a database address with no password", "postgres://app@db.internal/site"],
    [
      "a database address with an empty password",
      "mysql://app:@db.internal/site",
    ],
    ["a placeholder password", "postgres://user:password@localhost:5432/db"],
    ["a templated password", "postgres://user:${DB_PASSWORD}@localhost/db"],
    ["an angle-bracket placeholder", "mysql://user:<password>@host/db"],
    [
      "an ordinary web address with a sign-in",
      "https://user:secretvalue1@example.com/page",
    ],
    [
      "prose that mentions keys",
      "Paste your sk_live key in Settings, never in a post.",
    ],
  ])("ignores %s", (_label, text) => {
    expect(findKeyShapes(text)).toEqual([]);
  });

  it("never returns the whole value, only a masked start", () => {
    const found = findKeyShapes(`${LIVE_PAYMENT} ${DB_WITH_PASSWORD}`);
    expect(found).toHaveLength(2);
    for (const match of found) {
      expect(match.masked.endsWith("…")).toBe(true);
    }
    expect(found.map(m => m.masked).join(" ")).not.toContain(filler(12, "z"));
    expect(found.map(m => m.masked).join(" ")).not.toContain(filler(24, "a"));
    expect(found[1].masked).toBe("postgres://app:…");
  });

  it("lists several matches in the order they appear", () => {
    const found = findKeyShapes(
      `${ACCESS_KEY} then ${SLACK_HOOK} then ${LIVE_PAYMENT}`
    );
    expect(found.map(m => m.kind)).toEqual([
      "cloud-access-key",
      "chat-webhook-address",
      "payment-live-key",
    ]);
  });

  it("gives the same answer when called twice on the same text", () => {
    const text = `${LIVE_PAYMENT} ${LIVE_RESTRICTED}`;
    expect(findKeyShapes(text)).toEqual(findKeyShapes(text));
  });
});
