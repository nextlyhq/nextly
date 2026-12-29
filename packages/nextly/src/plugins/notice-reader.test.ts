/**
 * `noticeReaderFor`: a plugin's notice kind reads for a person as core's own
 * notices do, through core's own reader, and is told nothing for an account
 * that is gone.
 *
 * The reader itself (`noticeReader`: the stored account, null for a gone or
 * deactivated one) is proven against a database where it is used, and the
 * Page Builder's integration test proves a field rule reading a claim of the
 * user is honoured end to end. What this holds is the plugin's side: the
 * answer is core's reader's, whole, never a caller rebuilt from the id.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const reader = vi.hoisted(() => ({
  asked: [] as string[],
  answer: null as unknown,
}));

vi.mock("../services/lib/document-notices", () => ({
  noticeReader: async (userId: string) => {
    reader.asked.push(userId);
    return reader.answer;
  },
}));

import { noticeReaderFor } from "./notice-reader";

beforeEach(() => {
  reader.asked = [];
  reader.answer = null;
});

describe("noticeReaderFor", () => {
  it("reads as core's own reader answers for that id, the user's claims and all", async () => {
    // A claim a field rule may read, which a caller built from the id alone
    // would not carry.
    const stored = {
      id: "u-1",
      email: "ann@example.com",
      role: "guest",
      roles: ["guest"],
    };
    reader.answer = stored;

    const identity = await noticeReaderFor("u-1");

    expect(reader.asked).toEqual(["u-1"]);
    expect(identity).toEqual({ user: stored });
    // The very object core resolved, not a copy rebuilt from part of it.
    expect(identity?.user).toBe(stored);
  });

  it("tells nothing for an account core's reader finds gone or deactivated", async () => {
    reader.answer = null;

    expect(await noticeReaderFor("u-gone")).toBeNull();
    expect(reader.asked).toEqual(["u-gone"]);
  });

  it("tells nothing for an id that is not one, without asking", async () => {
    expect(await noticeReaderFor("")).toBeNull();
    expect(await noticeReaderFor("x".repeat(256))).toBeNull();
    expect(reader.asked).toEqual([]);
  });
});
