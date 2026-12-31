import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { tsImport } from "tsx/esm/api";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * The Webhooks page lists core's event types in one sentence of its "Event types" section, and
 * the one list in code is `WEBHOOK_EVENT_TYPES`. The two must name the same types: a type core
 * sends and the page leaves out is one a reader never learns to subscribe to, and a type the page
 * names that core does not send is a subscription that never fires.
 *
 * The list is read from its TypeScript source through tsx, so the check needs no build.
 */

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = join(REPO_ROOT, "docs", "webhooks", "index.mdx");
const TYPES = join(
  REPO_ROOT,
  "packages",
  "nextly",
  "src",
  "domains",
  "webhooks",
  "types.ts"
);

/** Where the sentence listing core's types starts and ends on the page. */
const LIST_START = "Core's are";
const LIST_END = "`*` is the only wildcard";

/**
 * The event types the page lists as core's: every code span shaped like a type id
 * (`entry.created`, `workflow.stage_changed`) between the start and the end of that sentence.
 */
export function listedEventTypes(page) {
  const start = page.indexOf(LIST_START);
  if (start === -1) {
    throw new Error(`The Webhooks page has no "${LIST_START}" sentence.`);
  }
  const end = page.indexOf(LIST_END, start);
  if (end === -1) {
    throw new Error(
      `The Webhooks page's list of core's types does not end with "${LIST_END}".`
    );
  }
  const sentence = page.slice(start, end);
  return [...sentence.matchAll(/`([a-z][a-z_]*(?:\.[a-z_]+)+)`/g)].map(
    match => match[1]
  );
}

/** What the page and the code disagree on, each way. */
export function compareEventTypes(listed, sent) {
  return {
    missing: sent.filter(type => !listed.includes(type)),
    unknown: listed.filter(type => !sent.includes(type)),
  };
}

let page;
let sent;

beforeAll(async () => {
  page = readFileSync(PAGE, "utf-8");
  const types = await tsImport(pathToFileURL(TYPES).href, import.meta.url);
  sent = [...types.WEBHOOK_EVENT_TYPES];
});

describe("the Webhooks page's event types", () => {
  it("name every type core sends, and no other", () => {
    expect(sent.length).toBeGreaterThan(0);
    expect(compareEventTypes(listedEventTypes(page), sent)).toEqual({
      missing: [],
      unknown: [],
    });
  });

  it("finds a type the page leaves out, by name", () => {
    const without = page.replace("`workflow.stage_changed`", "a stage change");
    expect(compareEventTypes(listedEventTypes(without), sent).missing).toEqual([
      "workflow.stage_changed",
    ]);
  });

  it("finds a type the page names that core does not send, by name", () => {
    const extra = page.replace(LIST_END, "`entry.archived`. " + LIST_END);
    expect(compareEventTypes(listedEventTypes(extra), sent).unknown).toEqual([
      "entry.archived",
    ]);
  });

  it("reads only the sentence that lists core's types", () => {
    // The plugin example further down names a type of its own, which is not core's.
    expect(page).toContain("acme-shop.order.paid");
    expect(listedEventTypes(page)).not.toContain("acme-shop.order.paid");
  });
});
