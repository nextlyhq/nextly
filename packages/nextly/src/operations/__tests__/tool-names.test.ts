/**
 * Each operation's agent tool name: derived verb first from its command words,
 * or declared instead, at most 64 characters of lower-case letters, digits and
 * underscores, unique across the whole list, and mapped back to its operation,
 * old names included.
 *
 * What would separate a correct rule from a plausible broken one: words kept in
 * command order (`posts_create`), which agents already call by the verb-first
 * names; a group that is itself the action (`repair`) moved behind its object;
 * a name over 64 characters cut short, so two long commands could share it; a
 * collision that keeps whichever came last, so one operation is silently
 * unreachable; and an old name that shows in the tool list beside the new one.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../errors/nextly-error";
import type { OperationDefinition } from "../definition";
import { assembleOperationList } from "../list";
import { derivedToolName, toolNameMap } from "../tool-names";

import { readOperation, writeOperation } from "./fixtures";

/** The problems the list refuses to start with, one per line. */
async function refusal(core: OperationDefinition[]): Promise<string[]> {
  const error = await assembleOperationList({ core }).then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  expect(NextlyError.is(error)).toBe(true);
  return (error as NextlyError).logContext?.problems as string[];
}

/** A read run by `command`, its ID made from those words. */
function readOf(
  command: string[],
  overrides: Partial<OperationDefinition> = {}
) {
  return readOperation({
    id: command.join("."),
    command,
    ...overrides,
  });
}

describe("the derived name", () => {
  it.each([
    [["posts", "create"], "create_posts"],
    [["site-settings", "get"], "get_site_settings"],
    [["repair", "plaintext-passwords"], "repair_plaintext_passwords"],
    [["migrations", "status"], "status_migrations"],
    [["types", "generate"], "generate_types"],
    [["migrate"], "migrate"],
  ])("%j is %s", (command, name) => {
    expect(derivedToolName(command)).toBe(name);
  });
});

describe("the names the list refuses to start with", () => {
  it("a derived name over 64 characters, never cut short", async () => {
    const noun = `${"a".repeat(30)}-${"b".repeat(30)}`;
    const problems = await refusal([readOf([noun, "list"])]);
    expect(problems).toEqual([
      expect.stringContaining(
        `its agent tool name "list_${"a".repeat(30)}_${"b".repeat(30)}" is longer than 64 characters`
      ),
    ]);
  });

  it("a declared name that is not lower-case letters, digits and underscores", async () => {
    const problems = await refusal([
      readOperation({ toolName: "Find-Entries" }),
    ]);
    expect(problems).toEqual([
      expect.stringContaining(
        'its agent tool name "Find-Entries" is not lower-case letters, digits and underscores'
      ),
    ]);
  });

  it("two operations with one name, naming both", async () => {
    const problems = await refusal([
      readOperation(),
      writeOperation({ toolName: "list_posts" }),
    ]);
    expect(problems).toEqual([
      'Operations "posts.list" from core and "posts.publish" from core would both be the agent tool "list_posts"',
    ]);
  });

  it("an old name that another operation's current name has", async () => {
    const problems = await refusal([
      readOperation(),
      writeOperation({
        toolNameAliases: [
          { name: "list_posts", addedIn: "0.1.0", removableFrom: "0.2.0" },
        ],
      }),
    ]);
    expect(problems).toEqual([
      'Operations "posts.list" from core and "posts.publish" from core would both be the agent tool "list_posts"',
    ]);
  });

  it("an old name that breaks the name rule", async () => {
    const problems = await refusal([
      readOperation({
        toolNameAliases: [
          { name: "old.list", addedIn: "0.1.0", removableFrom: "0.2.0" },
        ],
      }),
    ]);
    expect(problems).toEqual([
      expect.stringContaining(
        'its old agent tool name "old.list" is not lower-case letters, digits and underscores'
      ),
    ]);
  });
});

describe("the map from each name back to its operation", () => {
  it("answers the derived name, or the declared one instead of it", async () => {
    const list = await assembleOperationList({
      core: [readOperation(), writeOperation({ toolName: "submit_post" })],
    });
    const tools = toolNameMap(list.operations);

    expect(tools.names).toEqual(["list_posts", "submit_post"]);
    expect(tools.byToolName("list_posts")?.operation.id).toBe("posts.list");
    expect(tools.byToolName("submit_post")?.operation.id).toBe("posts.publish");
    // The derived name a declared one replaces names nothing.
    expect(tools.byToolName("publish_posts")).toBeUndefined();
    expect(tools.byToolName("list_posts")?.renamedFrom).toBeUndefined();
  });

  it("answers an old name with the operation and the name it was, without listing it", async () => {
    const list = await assembleOperationList({
      core: [
        readOperation({
          toolNameAliases: [
            { name: "find_posts", addedIn: "0.1.0", removableFrom: "0.2.0" },
          ],
        }),
      ],
    });
    const tools = toolNameMap(list.operations);

    expect(tools.names).toEqual(["list_posts"]);
    expect(tools.byToolName("find_posts")).toEqual({
      operation: list.byId("posts.list"),
      renamedFrom: "find_posts",
    });
  });

  it("is frozen", async () => {
    const list = await assembleOperationList({ core: [readOperation()] });
    const tools = toolNameMap(list.operations);
    expect(Object.isFrozen(tools)).toBe(true);
    expect(Object.isFrozen(tools.names)).toBe(true);
  });
});
