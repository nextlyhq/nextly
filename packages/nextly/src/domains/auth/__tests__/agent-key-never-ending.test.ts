/**
 * Which edits of an API key (`PATCH /api/api-keys/:id`, `updateApiKey`) are refused because they
 * would leave an agent's key that never ends (`agentKeyNeverEnding`): marking a key that never ends,
 * asking an agent's key never to end, or both, under the same words as making one is refused.
 *
 * What separates a correct rule from a plausible broken one: one refusing every edit of an agent's
 * key that already never ends (from before the rule) would leave its owner unable to rename it or
 * take its mark off; one checking the mark alone would let "never end" through an edit; one
 * checking the request alone would let a key that never ends be marked.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { AGENT_KEY_MUST_END } from "../../../schemas/_zod/api-keys";
import { agentKeyNeverEnding } from "../services/api-key-service";

const NEVER_ENDS = { expiresAt: null, forAgent: false } as const;
const AGENT_ENDING = {
  expiresAt: "2027-01-21T10:00:00.000Z",
  forAgent: true,
} as const;
const AGENT_NEVER_ENDS = { expiresAt: null, forAgent: true } as const;

/** The refusal's code and its one error, or null where the edit goes through. */
function refusalOf(error: NextlyError | null) {
  if (error === null) return null;
  const data = error.publicData as {
    errors: { path: string; message: string }[];
  };
  return { code: error.code, errors: data.errors };
}

describe("an edit that would leave an agent's key that never ends", () => {
  it.each([
    ["marks a key that never ends", NEVER_ENDS, { forAgent: true }, "forAgent"],
    [
      "asks an agent's key never to end",
      AGENT_ENDING,
      { expiresIn: "unlimited" },
      "expiresIn",
    ],
    [
      "marks a key that never ends and asks it never to end",
      NEVER_ENDS,
      { forAgent: true, expiresIn: "unlimited" },
      "expiresIn",
    ],
  ] as const)("is refused where it %s", (_case, existing, input, path) => {
    expect(refusalOf(agentKeyNeverEnding(existing, input))).toEqual({
      code: "VALIDATION_ERROR",
      errors: [expect.objectContaining({ path, message: AGENT_KEY_MUST_END })],
    });
  });

  it.each([
    [
      "renames an agent's key that already never ends",
      AGENT_NEVER_ENDS,
      { name: "Renamed" },
    ],
    [
      "sends an agent's key that already never ends its mark unchanged",
      AGENT_NEVER_ENDS,
      { name: "Renamed", forAgent: true },
    ],
    [
      "takes the mark off an agent's key that never ends",
      AGENT_NEVER_ENDS,
      { forAgent: false },
    ],
    [
      "marks a key that ends",
      { ...AGENT_ENDING, forAgent: false },
      { forAgent: true },
    ],
    [
      "asks a key that isn't an agent's never to end",
      NEVER_ENDS,
      { expiresIn: "unlimited" },
    ],
  ] as const)("goes through where it %s", (_case, existing, input) => {
    expect(agentKeyNeverEnding(existing, input)).toBeNull();
  });
});
