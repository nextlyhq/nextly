/**
 * The sample-content runner a project's seed route calls (`sampleContentPost`)
 * asks where a start made with the session comes from first, before the body
 * is read or anything is claimed: the check Nextly's own API asks of every
 * write, for a route that never passes it.
 *
 * A real signed session and the real check; only the account check behind
 * the session answers yes. The store refuses every use, so a start that got
 * past the check shows as a thrown error rather than a quiet success.
 */
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("../../../auth/session/session-standing", async importOriginal => ({
  ...(await importOriginal<
    typeof import("../../../auth/session/session-standing")
  >()),
  sessionTokenIsCurrent: async () => true,
}));

import { buildClaims } from "../../../auth/jwt/claims";
import { signAccessToken } from "../../../auth/jwt/sign";
import { _resetEnvCache } from "../../../shared/lib/env";
import { sampleContentPost, type SampleContentStore } from "../sample-content";

const SECRET = "a-test-secret-of-at-least-thirty-two-characters";
const ORIGINAL_DB_DIALECT = process.env.DB_DIALECT;
process.env.DB_DIALECT = "sqlite";
process.env.NEXTLY_SECRET = SECRET;
_resetEnvCache();

afterAll(() => {
  if (ORIGINAL_DB_DIALECT === undefined) delete process.env.DB_DIALECT;
  else process.env.DB_DIALECT = ORIGINAL_DB_DIALECT;
});

/** A store any use of which throws: reaching it means the start got through. */
const untouchable = new Proxy({} as SampleContentStore, {
  get: () => () => {
    throw new Error("the store was reached");
  },
});

async function start(origin: string) {
  const token = await signAccessToken(
    buildClaims({
      userId: "owner",
      email: "owner@example.com",
      name: "owner",
      image: null,
      roleIds: [],
      sessionEpoch: 0,
    }),
    SECRET
  );
  let loaded = false;
  const run = sampleContentPost(
    new Request("http://localhost/admin/api/seed", {
      method: "POST",
      headers: {
        cookie: `nextly_session=${token}`,
        origin,
        "content-type": "application/json",
      },
      body: "{}",
    }),
    {
      store: untouchable,
      by: "owner",
      load: async () => {
        loaded = true;
      },
    }
  );
  return { run, wasLoaded: () => loaded };
}

describe("sampleContentPost and where a start comes from", () => {
  it("refuses a start the session makes from an origin the app does not accept, touching nothing", async () => {
    const { run, wasLoaded } = await start("http://localhost:3423");
    const response = await run;
    expect(response.status).toBe(403);
    expect(
      ((await response.json()) as { error?: { code?: string } }).error?.code
    ).toBe("CSRF_FAILED");
    expect(wasLoaded()).toBe(false);
  });

  it("goes on to the store for the same start from the site's own origin", async () => {
    const { run } = await start("http://localhost");
    await expect(run).rejects.toThrow("the store was reached");
  });
});
