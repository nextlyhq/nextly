/** Ending API keys made for agents, over the key service's own answers. */
import { describe, expect, it } from "vitest";

import { agentKeysSource, REVOKE_ALL_ENDS_AGENT_KEYS } from "../core-sources";

/** The key service, where some keys were turned off by someone else already. */
function keys(offAlready: readonly string[] = []) {
  const revoked: string[] = [];
  return {
    revoked,
    standingAgentKeys: async () => ({ items: [], total: 0 }),
    revokeApiKey: async (id: string) => {
      revoked.push(id);
      return !offAlready.includes(id);
    },
  };
}
const by = { userId: "ada" };

describe("ending agents' API keys", () => {
  it("answers the ones this call turned off, not one that someone else did", async () => {
    const service = keys(["2"]);
    const { signal } = new AbortController();
    const source = agentKeysSource(service, { mayEnd: true });
    expect(await source.end({ ids: ["1", "2", "3"], by, signal })).toEqual({
      ended: ["1", "3"],
    });
    expect(service.revoked).toEqual(["1", "2", "3"]);
  });

  it("goes no further once nobody waits for the answer", async () => {
    const waiting = new AbortController();
    const service = keys();
    const source = agentKeysSource(
      {
        ...service,
        revokeApiKey: async id => {
          waiting.abort();
          return service.revokeApiKey(id);
        },
      },
      { mayEnd: true }
    );
    await source.end({ ids: ["1", "2"], by, signal: waiting.signal });
    expect(service.revoked).toEqual(["1"]);
  });

  it("goes with revoke all as the one setting says, or as its caller does", () => {
    const withAll = (over: { endsWithAll?: boolean }) =>
      agentKeysSource(keys(), { mayEnd: true, ...over }).endsWithAll;
    expect(withAll({})).toBe(REVOKE_ALL_ENDS_AGENT_KEYS);
    expect(withAll({ endsWithAll: false })).toBe(false);
  });
});
