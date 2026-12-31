/**
 * Which permissions the roles screen lists while AI is turned off: none a
 * plugin kept quiet for it declared, and every other one as before.
 */
import type { AIStatus } from "nextly/ai-contract";
import { describe, expect, it } from "vitest";

import { shownWhileAIQuiet } from "./quiet-ai-permissions";

const NO_ROLES = {
  fast: false,
  writer: false,
  vision: false,
  embedding: false,
  image: false,
};
const NO_PERMISSIONS = { use: false, bulk: false, manage: false };

/** The status of a site whose AI is turned off, `quiet` kept quiet for it. */
function turnedOff(quiet: string[]): AIStatus {
  return {
    configured: false,
    reason: "turned-off",
    quietPlugins: quiet,
    roles: NO_ROLES,
    permissions: NO_PERMISSIONS,
    tasks: [],
  };
}

const ON: AIStatus = {
  configured: true,
  roles: NO_ROLES,
  permissions: NO_PERMISSIONS,
  tasks: [],
};

const NOT_INSTALLED: AIStatus = {
  configured: false,
  reason: "no-ai-package",
  roles: NO_ROLES,
  permissions: NO_PERMISSIONS,
  tasks: [],
};

const permissions = [
  { id: "use-ai", owner: "@nextlyhq/plugin-ai" },
  { id: "run-bulk-ai-jobs", owner: "@nextlyhq/plugin-ai" },
  { id: "manage-ai-settings", owner: "@nextlyhq/plugin-ai" },
  { id: "draft-with-ai", owner: "@acme/writer" },
  { id: "read-redirects", owner: "@nextlyhq/plugin-seo" },
  { id: "read-posts", owner: undefined },
];

const ids = (listed: readonly { id: string }[]) => listed.map(p => p.id);

describe("the permissions the roles screen lists", () => {
  it("leaves out those of every plugin kept quiet while AI is turned off", () => {
    expect(
      ids(
        shownWhileAIQuiet(
          permissions,
          turnedOff(["@nextlyhq/plugin-ai", "@acme/writer"])
        )
      )
    ).toEqual(["read-redirects", "read-posts"]);
  });

  it("lists another plugin's and core's whatever AI is", () => {
    // A plugin not kept quiet for AI keeps its permissions listed, however
    // it was turned off: the status names only those quiet for AI.
    expect(
      ids(shownWhileAIQuiet(permissions, turnedOff(["@acme/writer"])))
    ).toEqual([
      "use-ai",
      "run-bulk-ai-jobs",
      "manage-ai-settings",
      "read-redirects",
      "read-posts",
    ]);
  });

  it.each([
    ["AI is on", ON],
    ["no AI package is installed", NOT_INSTALLED],
    ["the status is not known yet", undefined],
  ] as const)("lists every one when %s", (_label, status) => {
    expect(ids(shownWhileAIQuiet(permissions, status))).toEqual(
      ids(permissions)
    );
  });
});
