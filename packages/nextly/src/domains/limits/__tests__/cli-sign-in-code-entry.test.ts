/**
 * Entering a phone sign-in code is limited per person and per address, in
 * the shared limit store, so too many wrong codes are refused for a while.
 */
import { describe, expect, it } from "vitest";

import { RateLimiter } from "../../../auth/middleware/rate-limiter";
import { SlidingWindowMemoryStore } from "../../../auth/middleware/sliding-window-store";
import {
  admitCliSignInCodeEntry,
  CLI_SIGN_IN_CODE_ENTRY_LIMIT,
} from "../cli-sign-in-code-entry";

const { perPerson, perAddress } = CLI_SIGN_IN_CODE_ENTRY_LIMIT;

function limiter() {
  return new RateLimiter(new SlidingWindowMemoryStore());
}

describe("entering a phone sign-in code", () => {
  it("is refused for a person past their entries, with when to try again", async () => {
    const shared = limiter();
    for (let i = 0; i < perPerson; i++) {
      expect(
        (
          await admitCliSignInCodeEntry(shared, {
            userId: "u1",
            clientIp: null,
          })
        ).allowed
      ).toBe(true);
    }
    const refused = await admitCliSignInCodeEntry(shared, {
      userId: "u1",
      clientIp: null,
    });
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("leaves another person their own entries", async () => {
    const shared = limiter();
    for (let i = 0; i <= perPerson; i++) {
      await admitCliSignInCodeEntry(shared, { userId: "u1", clientIp: null });
    }
    expect(
      (await admitCliSignInCodeEntry(shared, { userId: "u2", clientIp: null }))
        .allowed
    ).toBe(true);
  });

  it("is refused from an address past its entries, whoever is signed in", async () => {
    const shared = limiter();
    for (let i = 0; i < perAddress; i++) {
      await admitCliSignInCodeEntry(shared, {
        userId: `person-${i}`,
        clientIp: "203.0.113.9",
      });
    }
    expect(
      (
        await admitCliSignInCodeEntry(shared, {
          userId: "someone-new",
          clientIp: "203.0.113.9",
        })
      ).allowed
    ).toBe(false);
  });
});
