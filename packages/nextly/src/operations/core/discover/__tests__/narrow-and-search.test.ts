/**
 * `nextly commands <words>` and `--search <words>`, on a document of core's operations and a
 * fixture plugin's: the words of one command give that one command, by its name or an old one;
 * the words of a group give the commands under it; words naming neither are refused with the
 * nearest; a search lists every command whose words, summary or description match, best first.
 *
 * What would separate a correct search from a plausible broken one: one that matches the command
 * words alone (the fixture says "publish" only in its summary); one that lists every match in the
 * list's order rather than best first (a description match listed above a summary match); one
 * that matches any word searched for rather than every one.
 */
import { z } from "zod";
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../../errors/nextly-error";
import {
  pagesOperations,
  pagesPlugin,
} from "../../../../plugins/__tests__/fixtures/pages-operations-plugin";
import type { PluginOperationDefinition } from "../../../../plugins/plugin-operations";
import { pluginOperationSources } from "../../../../plugins/plugin-operations";
import { assembleOperationList } from "../../../list";
import { CORE_OPERATIONS } from "../../index";
import { catalogueDocument } from "../catalogue";
import { narrowedDocument } from "../commands";
import { searchCommands } from "../search";

/** Says "publish" in its summary alone. */
const schedulePages: PluginOperationDefinition = {
  ...pagesOperations().exportPages,
  id: "pages.schedule",
  command: ["pages", "schedule"],
  aliases: [
    { command: ["pages", "later"], addedIn: "0.1.0", removableFrom: "0.2.0" },
  ],
  summary: "Schedule pages to publish later",
  description: "Sets when each page goes live.",
  input: z.object({}),
};

/** Says "publish" in its description alone. */
const archivePages: PluginOperationDefinition = {
  ...pagesOperations().exportPages,
  id: "pages.restore",
  command: ["pages", "restore"],
  summary: "Bring archived pages back",
  description: "Restores each page as a draft; nothing is published again.",
  input: z.object({}),
};

/** Says a word that only starts with "publish" in its summary. */
const publishedPages: PluginOperationDefinition = {
  ...pagesOperations().exportPages,
  id: "pages.recent",
  command: ["pages", "recent"],
  summary: "List pages published this week",
  description: "Newest first.",
  input: z.object({}),
};

async function fixture() {
  const list = await assembleOperationList({
    core: CORE_OPERATIONS,
    plugins: pluginOperationSources([
      pagesPlugin([pagesOperations().exportPages, archivePages, schedulePages]),
    ]),
  });
  return catalogueDocument({
    version: "0.0.2-alpha.0",
    scope: { kind: "project", folder: "/app", config: "nextly.config.ts" },
    operations: list.operations,
    hand: [],
  });
}

/**
 * The fixture plugin's own commands among `found`, in the order the search ranked them: core's
 * commands may match the same words, and the ranking among the plugin's is what is checked.
 */
const pagesFound = (found: readonly { command: readonly string[] }[]) =>
  found
    .filter(entry => entry.command[0] === "pages")
    .map(entry => entry.command.join(" "));

const wordsOf = (document: { commands: { command: readonly string[] }[] }) =>
  document.commands.map(entry => entry.command.join(" "));

describe("nextly commands <words>", () => {
  it("gives the one command its words name, with its schemas", async () => {
    const narrowed = narrowedDocument(await fixture(), {
      words: ["pages", "schedule"],
    });
    expect(wordsOf(narrowed)).toEqual(["pages schedule"]);
    const [entry] = narrowed.commands;
    expect(entry?.kind === "operation" && entry.input).toMatchObject({
      type: "object",
    });
    expect(narrowed.query).toEqual({
      words: ["pages", "schedule"],
      search: null,
    });
  });

  it("gives the command an old name names", async () => {
    const narrowed = narrowedDocument(await fixture(), {
      words: ["pages", "later"],
    });
    expect(wordsOf(narrowed)).toEqual(["pages schedule"]);
  });

  it("gives every command under a group", async () => {
    const narrowed = narrowedDocument(await fixture(), { words: ["pages"] });
    expect(wordsOf(narrowed)).toEqual([
      "pages export",
      "pages restore",
      "pages schedule",
    ]);
  });

  it("refuses words that name no command, naming the nearest", async () => {
    const document = await fixture();
    let refused: unknown;
    try {
      narrowedDocument(document, { words: ["pages", "schedul"] });
    } catch (error) {
      refused = error;
    }
    expect(NextlyError.is(refused)).toBe(true);
    expect((refused as NextlyError).publicMessage).toContain(
      '"nextly pages schedule"'
    );
  });

  it("leaves a list of every command as it is, with no query", async () => {
    const document = await fixture();
    expect(narrowedDocument(document, {})).toBe(document);
  });
});

describe("nextly commands --search", () => {
  it("finds a command by its summary and one by its description, the summary's first", async () => {
    const found = searchCommands((await fixture()).commands, "publish");
    expect(pagesFound(found)).toEqual(["pages schedule", "pages restore"]);
  });

  it("puts a match in the command's own words above one in its summary", async () => {
    const found = searchCommands((await fixture()).commands, "pages");
    const words = found.map(entry => entry.command.join(" "));
    expect(words.slice(0, 3)).toEqual([
      "pages export",
      "pages restore",
      "pages schedule",
    ]);
  });

  it("puts the word itself above a word it only starts, wherever each comes in the list", async () => {
    const list = await assembleOperationList({
      core: CORE_OPERATIONS,
      plugins: pluginOperationSources([
        pagesPlugin([publishedPages, schedulePages]),
      ]),
    });
    const { commands } = catalogueDocument({
      version: "0.0.2-alpha.0",
      scope: { kind: "project", folder: "/app", config: "nextly.config.ts" },
      operations: list.operations,
      hand: [],
    });
    const found = searchCommands(commands, "publish");
    expect(pagesFound(found)).toEqual(["pages schedule", "pages recent"]);
  });

  it("finds only commands that match every word searched for", async () => {
    const found = searchCommands((await fixture()).commands, "publish later");
    expect(found.map(entry => entry.command.join(" "))).toEqual([
      "pages schedule",
    ]);
  });

  it("finds core's commands too, by part of a word", async () => {
    const found = searchCommands((await fixture()).commands, "telem");
    expect(found.map(entry => entry.command[0])).toEqual(
      expect.arrayContaining(["telemetry"])
    );
    expect(new Set(found.map(entry => entry.command[0]))).toEqual(
      new Set(["telemetry"])
    );
  });
});
