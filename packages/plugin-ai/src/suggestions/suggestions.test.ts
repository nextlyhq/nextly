import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { activityWords } from "./activity";
import { contentHashOf } from "./hash";
import { acceptedExpiredBefore, openExpiredBefore } from "./states";
import { aiMadeByWords } from "./words";

describe("a field's content hash", () => {
  it("is a SHA-256 of the value as canonical JSON, whatever order its keys came in", () => {
    expect(contentHashOf({ b: 1, a: { d: [1, 2], c: "é" } })).toBe(
      contentHashOf({ a: { c: "é", d: [1, 2] }, b: 1 })
    );
    expect(contentHashOf("plain")).toBe(
      createHash("sha256")
        .update(JSON.stringify({ value: "plain" }))
        .digest("hex")
    );
  });

  it("tells values apart, and reads a value the reader didn't answer as null", () => {
    expect(contentHashOf("a")).not.toBe(contentHashOf("b"));
    expect(contentHashOf([1, 2])).not.toBe(contentHashOf([2, 1]));
    expect(contentHashOf("日本")).not.toBe(contentHashOf("日本 "));
    expect(contentHashOf(undefined)).toBe(contentHashOf(null));
    expect(contentHashOf({ a: undefined })).toBe(contentHashOf({}));
  });
});

describe("how long suggestions are kept", () => {
  it("keeps open ones 30 days", () => {
    expect(openExpiredBefore(new Date("2027-03-31T10:00:00.000Z"))).toEqual(
      new Date("2027-03-01T10:00:00.000Z")
    );
  });

  it("keeps accepted ones 13 months, to the last day of a shorter month", () => {
    expect(acceptedExpiredBefore(new Date("2027-03-15T12:00:00.000Z"))).toEqual(
      new Date("2026-02-15T12:00:00.000Z")
    );
    expect(acceptedExpiredBefore(new Date("2027-03-31T12:00:00.000Z"))).toEqual(
      new Date("2026-02-28T12:00:00.000Z")
    );
    expect(acceptedExpiredBefore(new Date("2025-03-31T00:00:00.000Z"))).toEqual(
      new Date("2024-02-29T00:00:00.000Z")
    );
  });
});

describe("who made an AI result, as the activity log words it", () => {
  const made = {
    task: { owner: "@acme/media", name: "alt-text", version: 1 },
    model: "gpt-5-mini",
    agent: null,
  };

  it("names the task and model for the person, an agent for the person, and the AI alone for server code", () => {
    expect(aiMadeByWords(made, "Sara Malik")).toBe(
      "AI (alt-text, gpt-5-mini) for Sara Malik"
    );
    expect(
      aiMadeByWords(
        { ...made, agent: { id: "a1", name: "Docs Agent" } },
        "Sara Malik"
      )
    ).toBe("Docs Agent for Sara Malik, using the site's AI");
    expect(aiMadeByWords(made, null)).toBe("AI (alt-text, gpt-5-mini)");
  });

  it("cuts a long name so a line always fits the log's facts", () => {
    const line = aiMadeByWords(
      { ...made, task: { ...made.task, name: "t".repeat(300) } },
      "p".repeat(300)
    );
    expect(line.length).toBeLessThanOrEqual(256);
    expect(line).toContain("…");
  });

  it("reads a row's facts, and nothing from a row that isn't one of these", () => {
    expect(
      activityWords(
        { task: "alt-text", model: "gpt-5-mini", agentId: "a1" },
        "Sara Malik"
      )
    ).toBe("a1 for Sara Malik, using the site's AI");
    expect(activityWords({ provider: "stub" }, "Sara Malik")).toBeNull();
  });
});
