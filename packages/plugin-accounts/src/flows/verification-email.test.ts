import { describe, expect, it } from "vitest";

import { resolveAccountsSettings } from "../settings";
import type { AccountsDb } from "../storage/accounts";

import type { FlowDeps } from "./deps";
import { PURPOSES } from "./purposes";
import { mintVerification } from "./verification-email";

const HOUR = 60 * 60 * 1000;

/** How long each secret of a verification email is asked to last, by purpose. */
async function lifetimes(linkHours: number): Promise<Map<string, number>> {
  const asked = new Map<string, number>();
  const mint = (input: { purpose: string; expiresInMs: number }) => {
    asked.set(input.purpose, input.expiresInMs);
    return Promise.resolve({
      token: "t",
      code: "123456",
      ref: "r",
      expiresAt: new Date(0),
    });
  };
  const deps = {
    core: { secrets: { mintToken: mint, mintCode: mint } },
    settings: resolveAccountsSettings({
      origin: "https://shop.example.com",
      verification: { linkHours },
    }),
  } as unknown as FlowDeps;
  await mintVerification(deps, {} as AccountsDb, "a-1");

  return asked;
}

describe("a verification email's secrets", () => {
  // A late email goes without its code alone, on the word that its two links
  // expire together: one that ran out first would stop an email whose other
  // link still works.
  it("give both links one lifetime, longer than the code's, whatever hours a site chose", async () => {
    for (let hours = 1; hours <= 24; hours += 1) {
      const asked = await lifetimes(hours);

      expect(asked.get(PURPOSES.verifyLink), `${hours} h`).toBe(hours * HOUR);
      expect(asked.get(PURPOSES.notMe), `${hours} h`).toBe(hours * HOUR);
      expect(asked.get(PURPOSES.verifyCode)).toBeLessThan(HOUR);
    }
    // The list above is every choice a site has.
    for (const refused of [0, 25])
      await expect(lifetimes(refused)).rejects.toThrow();
  });
});
