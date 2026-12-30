/**
 * What `statusWordRefusal` refuses as a status, and what it leaves.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../errors/nextly-error";
import { statusWordRefusal } from "../status-transition";

const issueOf = (status: unknown, lifecycle = true, stored?: unknown) => {
  const refusal = statusWordRefusal({ status }, lifecycle, stored);
  if (refusal === null) return null;
  expect(NextlyError.isValidation(refusal)).toBe(true);
  const { errors } = refusal.publicData as unknown as {
    errors: { path: string; code: string; message: string }[];
  };
  return errors[0];
};

describe("statusWordRefusal", () => {
  it.each([
    " PUBLISHED\t",
    "pu\u0301blished",
    "pubłisħeđ",
    "publ\u0131she\u00F0",
    "ｐｕｂｌｉｓｈｅｄ",
    "pub\u200Blished\u0000",
  ])("refuses %j, naming the word that publishes", status => {
    expect(issueOf(status)).toMatchObject({
      path: "status",
      code: "UNKNOWN_STATUS",
      message: expect.stringContaining('is written "published"'),
    });
  });

  it.each([[["draft"]], [[]], [{ a: 1 }]])(
    "refuses %j, which is no word",
    status => {
      expect(issueOf(status)).toMatchObject({
        path: "status",
        code: "UNKNOWN_STATUS",
        message: expect.stringContaining("A status is a word"),
      });
    }
  );

  it.each([
    "published",
    "draft",
    "Draft",
    "archived",
    "scheduled",
    "unpublished",
    "published-2",
    "",
    0,
    1,
    false,
    true,
    null,
  ])("leaves %j to the write", status => {
    expect(issueOf(status)).toBeNull();
  });

  it("takes a write that names no status", () => {
    expect(statusWordRefusal({}, true)).toBeNull();
    expect(issueOf(undefined)).toBeNull();
  });

  it("takes the word the row holds, and no other in its place", () => {
    expect(issueOf("Published", true, "Published")).toBeNull();
    expect(issueOf("PUBLISHED", true, "Published")).not.toBeNull();
    const list = ["published"];
    expect(issueOf(list, true, list)).not.toBeNull();
  });

  it("takes any value without the lifecycle", () => {
    expect(issueOf("Published", false)).toBeNull();
    expect(issueOf(["published"], false)).toBeNull();
  });
});
