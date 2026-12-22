/**
 * A 403 refusal thrown through the bridge keeps a code of its own when that
 * code answers 403, so a client reading an agent's key refused while AI
 * access is Off can tell the switch from a missing permission. Any other
 * 403 stays the generic FORBIDDEN: no code, a code nobody declares, and a
 * declared code whose own status is not 403, which would otherwise answer
 * with a code that contradicts its status.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import { createErrorResponse } from "../error-response";
import { toNextlyAuthError } from "../to-nextly-error";

/** A 403 refusal naming `code`, converted by the bridge. */
function converted(code: string | undefined) {
  const error = toNextlyAuthError(
    createErrorResponse(403, "Refused", "Refused.", undefined, code)
  );
  return { code: error.code, statusCode: error.statusCode };
}

describe("a 403 refusal converted by the bridge", () => {
  beforeAll(() => {
    container.register("logger", () => ({
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    }));
  });
  afterAll(() => {
    container.clear();
  });

  it("keeps a declared code that answers 403", () => {
    expect(converted("AGENT_KEY_AI_ACCESS_OFF")).toEqual({
      code: "AGENT_KEY_AI_ACCESS_OFF",
      statusCode: 403,
    });
  });

  it("is FORBIDDEN with no code, an undeclared code, or a code of another status", () => {
    for (const code of [undefined, "NOT_A_CODE", "AUTH_REQUIRED"]) {
      expect(converted(code), String(code)).toEqual({
        code: "FORBIDDEN",
        statusCode: 403,
      });
    }
  });
});
