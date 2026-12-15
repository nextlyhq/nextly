/**
 * The agent passes kept beside a sign-in: which one a run may use, and what keeping one leaves.
 *
 * What would separate a sound reading from a broken one: a kept entry read without its shape
 * checked (a damaged file handing a run a token that is not one), a pass used to its last second
 * (a run meeting its end midway), and keeping one agent's pass dropping another agent's.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { StoredSignIn } from "../../keychain";
import { keepAgentPass, keptPassFor, withAgentPass } from "../agent-pass";

const NOW = Date.parse("2026-12-15T10:00:00.000Z");
const hours = (n: number) => new Date(NOW + n * 3_600_000).toISOString();

const SIGN_IN: StoredSignIn = {
  site: "https://example.com",
  issuer: "https://example.com",
  credentialId: "ncc_person",
  accessToken: "person-token",
  accessTokenExpiresAt: hours(1),
  refreshToken: "refresh",
  signInEndsAt: hours(24),
};

const pass = (token: string, endsAt: string) => ({
  credentialId: `ncc_${token}`,
  accessToken: token,
  endsAt,
});

describe("the pass a run may use", () => {
  it("is the agent's own while it has more than five minutes left", () => {
    const signIn = {
      ...SIGN_IN,
      agentPasses: { claude: pass("claude-pass", hours(2)) },
    };
    expect(keptPassFor(signIn, "claude", NOW)?.accessToken).toBe("claude-pass");
    expect(keptPassFor(signIn, "cursor", NOW)).toBeUndefined();
  });

  it("is none where the kept one ends within five minutes", () => {
    const signIn = {
      ...SIGN_IN,
      agentPasses: { claude: pass("closing", hours(4 / 60)) },
    };
    expect(keptPassFor(signIn, "claude", NOW)).toBeUndefined();
  });

  it("is none where the kept entry cannot be read", () => {
    const signIn = {
      ...SIGN_IN,
      agentPasses: { claude: { accessToken: 42, endsAt: "soon" } },
    };
    expect(keptPassFor(signIn, "claude", NOW)).toBeUndefined();
  });
});

describe("keeping a pass", () => {
  it("keeps the other agents' passes with time left, and drops ended and unreadable ones", () => {
    const signIn = {
      ...SIGN_IN,
      agentPasses: {
        cursor: pass("cursor-pass", hours(3)),
        codex: pass("ended", hours(-1)),
        broken: { accessToken: null },
      },
    };
    const kept = withAgentPass(
      signIn,
      "claude",
      pass("claude-pass", hours(4)),
      NOW
    );
    expect(Object.keys(kept.agentPasses ?? {}).sort()).toEqual([
      "claude",
      "cursor",
    ]);
    expect(kept.accessToken).toBe("person-token");
  });

  it("takes the agent's pass away, leaving no empty map behind", () => {
    const signIn = {
      ...SIGN_IN,
      agentPasses: { claude: pass("claude-pass", hours(2)) },
    };
    const kept = withAgentPass(signIn, "claude", undefined, NOW);
    expect(kept).not.toHaveProperty("agentPasses");
    expect(kept.credentialId).toBe("ncc_person");
  });
});

describe("keeping a pass while the sign-in is renewed elsewhere", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  /** A store holding `kept`, recording each write. */
  function storeHolding(kept: StoredSignIn[]) {
    const written: StoredSignIn[] = [];
    return {
      written,
      store: {
        readEach: (issuer: string) =>
          Promise.resolve(kept.filter(each => each.issuer === issuer)),
        write: (signIn: StoredSignIn) => {
          written.push(signIn);
          return Promise.resolve();
        },
      },
    };
  }

  it("adds the pass to the sign-in as kept now, never writing back the copy the run started with", async () => {
    const settings = mkdtempSync(join(tmpdir(), "nextly-agent-pass-"));
    folders.push(settings);
    // Another command renewed the sign-in while the pass was asked for.
    const renewed = {
      ...SIGN_IN,
      accessToken: "renewed-token",
      refreshToken: "renewed-refresh",
    };
    const { store, written } = storeHolding([renewed]);
    await keepAgentPass(
      store,
      settings,
      SIGN_IN,
      "claude",
      pass("claude-pass", hours(4)),
      NOW
    );
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      refreshToken: "renewed-refresh",
      accessToken: "renewed-token",
    });
    expect(keptPassFor(written[0], "claude", NOW)?.accessToken).toBe(
      "claude-pass"
    );
  });

  it("writes nothing where the sign-in is no longer kept", async () => {
    const settings = mkdtempSync(join(tmpdir(), "nextly-agent-pass-"));
    folders.push(settings);
    const { store, written } = storeHolding([
      { ...SIGN_IN, credentialId: "ncc_a_later_login" },
    ]);
    await keepAgentPass(
      store,
      settings,
      SIGN_IN,
      "claude",
      pass("claude-pass", hours(4)),
      NOW
    );
    expect(written).toEqual([]);
  });
});
