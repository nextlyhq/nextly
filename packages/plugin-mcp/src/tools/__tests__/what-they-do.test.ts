/**
 * The admin's pages promise what the endpoint's tools do and nothing more: each
 * thing the words of a level name is a tool the endpoint registers. Read from
 * the registrations and from the words themselves, so a promise without its
 * tool fails here, whichever of the two changed.
 */
import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { levelWords, withheldWords } from "../../admin/level-words";
import { TOOL_TABLE } from "../../engine/names";
import { CHANGING_TOOLS } from "../changing";
import { declaredInputs } from "../served";
import { toolsDo } from "../what-they-do";

/** The registrations read nothing of a caller until a tool is called. */
const NOBODY = {} as PluginRouteContext;

/** The registrations the record of a call reads its names from, too. */
const SERVED: ReadonlySet<string> = new Set(declaredInputs(NOBODY).keys());

/** What the words may promise, and the tools it takes. */
const PROMISES: readonly (readonly [RegExp, readonly string[]])[] = [
  [/\bread your content\b/i, ["find_entries", "get_entry"]],
  [/\bread your content and media\b/i, ["list_media"]],
  [/\bsubmit\b/i, ["submit_for_review"]],
  [/\bdrafts?\b/i, ["create_draft", "update_draft"]],
  [/\bupload/i, ["upload_media"]],
];

/** Everything the pages say of both levels where these tools are served. */
function said(names: ReadonlySet<string>): string {
  const tools = toolsDo(names);
  return (["read", "draft"] as const)
    .flatMap(level => Object.values(levelWords(level, tools)))
    .concat(
      withheldWords("The app", "site", tools),
      withheldWords("The app", "role", tools)
    )
    .join("\n");
}

/** The tools the words need and the endpoint doesn't serve. */
const missing = (names: ReadonlySet<string>): string[] => {
  const words = said(names);
  return PROMISES.filter(([promise]) => promise.test(words)).flatMap(
    ([, tools]) => tools.filter(tool => !names.has(tool))
  );
};

describe("the words of an app's levels", () => {
  it("are those of the tools the endpoint serves", () => {
    // Every tool the endpoint registers, so the names were read off it.
    expect([...SERVED].sort()).toEqual([
      "get_initial_context",
      "get_review_state",
      "get_workflow",
      "list_waiting_for_review",
      "submit_for_review",
    ]);
    expect(missing(SERVED)).toEqual([]);
    const tools = toolsDo(SERVED);
    expect(levelWords("read", tools).name).toBe("Read only");
    expect(levelWords("draft", tools).name).toBe("Read, and submit for review");
  });

  it("leave out no tool that changes something", () => {
    const named = new Set(PROMISES.flatMap(([, tools]) => tools));
    const changing = [...SERVED].filter(name => CHANGING_TOOLS.has(name));
    expect(changing.length).toBeGreaterThan(0);
    expect(changing.filter(name => !named.has(name))).toEqual([]);
  });

  it("promise no tool that is missing, whichever that is", () => {
    const every = TOOL_TABLE.map(({ name }) => name);
    for (const without of every) {
      const names = new Set(every.filter(name => name !== without));
      expect(missing(names), without).toEqual([]);
    }
    expect(missing(new Set())).toEqual([]);
  });

  it("are the whole of them once the endpoint serves every tool", () => {
    const every = new Set(TOOL_TABLE.map(({ name }) => name));
    // By name: a tool renamed in the table would leave a promise unmade.
    expect(Object.values(toolsDo(every))).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(levelWords("read", toolsDo(every)).does).toBe(
      "Find and read your content and media. Change nothing."
    );
    expect(levelWords("draft", toolsDo(every))).toMatchObject({
      name: "Read and write drafts",
      does: "Also create and edit drafts and upload media. It can’t publish or delete.",
    });
  });
});
