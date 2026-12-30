import { createHash } from "node:crypto";

import { pluginAdminSlug } from "@nextlyhq/plugin-sdk";

/** The longest word a name is typed as whole. */
const WORD_MOST = 48;
/** How much of a longer name its word keeps, before the digest that tells it apart. */
const KEPT = 36;

const digestOf = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 8);

/** Whether `word` can be typed as one word of a command. */
const isWord = (word: string): boolean =>
  /^[a-z]/.test(word) && word.length <= WORD_MOST;

/**
 * The word a plugin's tasks are typed under: its slug, `acme-summaries` for
 * `@acme/summaries`. No two plugins of a site share one, which a start holds.
 */
export function ownerWord(owner: string): string {
  const slug = pluginAdminSlug(owner);
  return isWord(slug) ? slug : told(slug, owner);
}

/**
 * The word a task is typed as: its name where that is one already
 * (`alt-text`), else as much of it as a word can hold and a digest of the
 * whole, so that two names never share a word and any name has one. A task's
 * name is free text, and a name nobody can type must not stop a site.
 */
export function taskWord(name: string): string {
  const slug = pluginAdminSlug(name);
  return slug === name && isWord(slug) ? slug : told(slug, name);
}

/** A word made from `slug`, told apart from every other name's by a digest of `name`. */
function told(slug: string, name: string): string {
  const start = /^[a-z]/.test(slug) ? slug : `t-${slug}`;
  return `${start.slice(0, KEPT).replace(/-+$/, "")}-${digestOf(name)}`;
}

/** What an operation made from a task is known by. */
export interface OperationNames {
  readonly id: string;
  readonly command: readonly string[];
  readonly toolName: string;
}

/**
 * The names of the operation that runs `owner`'s task `name`: on one thing
 * (`tasks`), or over many entries (`jobs`). Both of the task's names are in
 * each, so two plugins' tasks of one name are two operations. The tool name
 * is made from their digest, since the words joined by underscores could spell
 * another task's.
 */
export function namesOf(
  group: "tasks" | "jobs",
  owner: string,
  name: string
): OperationNames {
  const words = [ownerWord(owner), taskWord(name)];
  const digest = digestOf(JSON.stringify([owner, name]));
  return {
    id: ["ai", group, ...words].join("."),
    command: ["ai", group, ...words],
    toolName: `run_ai_${group === "tasks" ? "task" : "job"}_${digest}`,
  };
}
