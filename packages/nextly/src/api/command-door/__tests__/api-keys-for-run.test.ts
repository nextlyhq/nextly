/**
 * Which command-door calls are handed the person's keys to make one with (`apiKeysForRun`): a
 * person's own command-line sign-in and the agent passes made from it, and nothing else.
 *
 * What separates a correct list from a plausible broken one: a list of the kinds that may NOT make
 * a key (every API key) hands keys to any kind it does not yet name, so a credential kind added
 * later would make keys by default. Only the context is asked for here: the key service behind it
 * is reached when a key is made, never when the context is handed.
 */
import { describe, expect, it } from "vitest";

import { apiKeysForRun } from "../api-keys-for-run";

describe("the person's keys for a command-door call", () => {
  it.each(["cli-sign-in", "agent-pass"])(
    "are handed to a call made with a %s",
    kind => {
      expect(apiKeysForRun("ada", { kind, id: "credential-1" })).toBeDefined();
    }
  );

  it.each(["api-key", "agent-key", "a-kind-added-later", ""])(
    "are handed to no call made with %j",
    kind => {
      expect(
        apiKeysForRun("ada", { kind, id: "credential-1" })
      ).toBeUndefined();
    }
  );
});
