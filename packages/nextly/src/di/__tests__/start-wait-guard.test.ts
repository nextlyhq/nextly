/**
 * Waiting for Nextly's start from inside an open transaction is refused in
 * development and tests, logged once in production, and a call that would not
 * wait, or that is outside any transaction, passes untouched.
 *
 * A transaction left idle while the start finishes keeps its locks the whole
 * time; one waiting on a start that never finishes keeps them for good.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getNextlyLogger } from "../../observability/logger";
import { container } from "../container";
import {
  isServicesRegistered,
  whenServicesRegistered,
} from "../service-access";
import { refuseStartWaitInsideTransaction } from "../start-wait-guard";

/** An adapter whose calling flow is, or is not, inside a transaction. */
function adapterInside(open: boolean): void {
  container.registerSingleton("adapter", () => ({
    transactionOpenInFlow: () => open,
  }));
}

describe("waiting for the start inside a transaction", () => {
  beforeEach(() => {
    container.clear();
  });
  afterEach(() => {
    container.clear();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("is refused outside production, naming the caller", () => {
    adapterInside(true);
    expect(() => refuseStartWaitInsideTransaction("someCaller()")).toThrow(
      expect.objectContaining({
        code: "INTERNAL_ERROR",
        logContext: expect.objectContaining({
          reason: "start-awaited-inside-transaction",
          caller: "someCaller()",
        }),
      })
    );
  });

  it("is logged once in production and let go on", () => {
    vi.stubEnv("NODE_ENV", "production");
    const warn = vi.spyOn(getNextlyLogger(), "warn");
    adapterInside(true);
    expect(() =>
      refuseStartWaitInsideTransaction("prodCaller()")
    ).not.toThrow();
    refuseStartWaitInsideTransaction("prodCaller()");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "start-awaited-inside-transaction",
        caller: "prodCaller()",
      })
    );
  });

  it("passes outside any transaction, and with no adapter yet", () => {
    expect(() => refuseStartWaitInsideTransaction("noAdapter()")).not.toThrow();
    adapterInside(false);
    expect(() => refuseStartWaitInsideTransaction("outside()")).not.toThrow();
  });

  it("refuses whenServicesRegistered() only when it would wait", () => {
    adapterInside(true);
    // Registration is not done in this unit test, so the call would wait.
    expect(isServicesRegistered()).toBe(false);
    expect(() => whenServicesRegistered()).toThrow(
      expect.objectContaining({ code: "INTERNAL_ERROR" })
    );
  });
});
