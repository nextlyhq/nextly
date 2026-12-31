/**
 * The switch-off's reason, in fixed words only.
 *
 * The reason is stored on the endpoint, put in the email's job and written in
 * the email, so it never carries a receiver's or a transport's own text: an
 * answer is its status and standard phrase, and a request with no answer is
 * one of a few kinds read from its error codes.
 */
import { describe, expect, it } from "vitest";

import { connectionProblem, switchOffReason } from "../failure-run";

/** A thrown fetch failure as Node's fetch reports it: a code on its cause. */
function fetchFailure(code: string, message = `connect ${code} 10.0.0.1:443`) {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error(message), { code }),
  });
}

describe("the switch-off reason", () => {
  it("names an answer by its status and standard phrase", () => {
    expect(switchOffReason({ problem: "exhausted", status: 503 })).toBe(
      "503 Service Unavailable"
    );
    expect(switchOffReason({ problem: "rejected", status: 410 })).toBe(
      "410 Gone"
    );
    expect(switchOffReason({ problem: "rejected", status: 599 })).toBe(
      "HTTP 599"
    );
  });

  it("reads what kept a request from an answer off its error codes", () => {
    expect(connectionProblem(fetchFailure("ECONNREFUSED"))).toBe("refused");
    expect(connectionProblem(fetchFailure("UND_ERR_CONNECT_TIMEOUT"))).toBe(
      "timeout"
    );
    expect(connectionProblem(fetchFailure("ENOTFOUND"))).toBe("dns");
    expect(
      connectionProblem(
        fetchFailure("CERT_HAS_EXPIRED", "certificate has expired")
      )
    ).toBe("tls");
    expect(connectionProblem(fetchFailure("ECONNRESET"))).toBe("other");
    expect(connectionProblem(new Error("socket hang up"))).toBe("other");
  });

  it("writes each kind in fixed words, never the error's own text", () => {
    const words = (["refused", "timeout", "dns", "tls", "other"] as const).map(
      connection => switchOffReason({ problem: "exhausted", connection })
    );
    expect(words).toEqual([
      "The connection was refused",
      "The request timed out",
      "The address's host name could not be found",
      "The secure connection failed",
      "The connection failed",
    ]);
    expect(switchOffReason({ problem: "exhausted" })).toBe(
      "The connection failed"
    );
    for (const text of words) expect(text).not.toMatch(/10\.0\.0\.1|E[A-Z]+/);
  });
});
