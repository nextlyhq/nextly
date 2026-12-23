/**
 * What POST /api/api-keys takes (`CreateApiKeySchema`) for a key made for an agent: it always
 * ends, as a key an agent asks for through the approval page does, so the rule holds whichever
 * way a key is made.
 *
 * What separates a correct schema from a plausible broken one: one that refused "unlimited"
 * outright would refuse an ordinary key that never ends (the control), and one that checked the
 * mark alone would refuse every agent's key.
 */
import { describe, expect, it } from "vitest";

import { CreateApiKeySchema } from "../api-keys";

const KEY = { name: "Deploy bot", tokenType: "full-access" } as const;

describe("a key made for an agent", () => {
  it("is refused where it would never end, naming its term", () => {
    const parsed = CreateApiKeySchema.safeParse({
      ...KEY,
      expiresIn: "unlimited",
      forAgent: true,
    });

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues).toEqual([
      expect.objectContaining({
        path: ["expiresIn"],
        message:
          "A key for an agent must end: choose 7d, 30d or 90d, not unlimited",
      }),
    ]);
  });

  it.each(["7d", "30d", "90d"])("is made where it ends in %s", expiresIn => {
    expect(
      CreateApiKeySchema.safeParse({ ...KEY, expiresIn, forAgent: true })
        .success
    ).toBe(true);
  });

  it("leaves an ordinary key free never to end (control)", () => {
    expect(
      CreateApiKeySchema.safeParse({ ...KEY, expiresIn: "unlimited" }).success
    ).toBe(true);
    expect(
      CreateApiKeySchema.safeParse({
        ...KEY,
        expiresIn: "unlimited",
        forAgent: false,
      }).success
    ).toBe(true);
  });
});
