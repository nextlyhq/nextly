/**
 * The notices name a refused call's place, and never fail over what was thrown.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../errors/nextly-error";
import { consoleLogger } from "../shared/types";

import { NAMES_ANOTHER_BESIDE_KEY } from "./caller-scope";
import {
  clearRefusedBesideKeyNotices,
  noticeFieldRuleRefusedBesideKey,
  noticeHookRefusedBesideKey,
} from "./refused-beside-key-log";

const refusal = () =>
  NextlyError.forbidden({ logContext: { reason: NAMES_ANOTHER_BESIDE_KEY } });
const revoked = (): unknown => {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  return proxy;
};

describe("the notices of a call refused beside a key", () => {
  const warn = vi.spyOn(consoleLogger, "warn");
  beforeEach(() => {
    clearRefusedBesideKeyNotices();
    warn.mockReset().mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockReset();
  });

  it("name the hook and the field rule, each once", () => {
    for (let time = 0; time < 2; time += 1) {
      noticeHookRefusedBesideKey(refusal(), "beforeChange", "posts");
      noticeFieldRuleRefusedBesideKey(refusal(), "read", "posts", "price");
    }
    const lines = warn.mock.calls.map(([line]) => String(line));
    expect(lines).toEqual([
      expect.stringContaining('The beforeChange hook of "posts"'),
      expect.stringContaining('The read rule of the field "price" of "posts"'),
    ]);
  });

  it("name the innermost hook alone where one refusal passes several", () => {
    const passing = refusal();
    noticeHookRefusedBesideKey(passing, "afterRead", "notes");
    noticeHookRefusedBesideKey(passing, "beforeChange", "posts");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('afterRead hook of "notes"');
  });

  it.each([
    ["another error", new Error("no")],
    ["another refusal", NextlyError.forbidden({})],
    ["nothing", undefined],
    ["a value that refuses being looked at", revoked()],
  ])("say nothing of %s, and do not fail", (_what, thrown) => {
    expect(() => {
      noticeHookRefusedBesideKey(thrown, "beforeChange", "posts");
      noticeFieldRuleRefusedBesideKey(thrown, "read", "posts", "price");
    }).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });
});
