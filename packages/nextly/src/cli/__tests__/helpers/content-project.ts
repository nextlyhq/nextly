/**
 * A project whose configuration declares collections and Singles, for the tests that run their
 * commands as a shell does: a real `nextly.config.ts`, loaded by the real loader, that notes each
 * time its code runs, so a test sees whether a run loaded it, and how often.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { definedConfigProject } from "./defined-config-project";

const SOURCE = fileURLToPath(new URL("../../../", import.meta.url));

/** Where a project's configuration notes each time it runs, relative to the project. */
const NOTES = "config-runs.txt";

/** Writes `project`'s configuration: `defineConfig(<body>)`, with the config surface in scope. */
export function writeContentConfig(project: string, body: string): void {
  writeFileSync(
    join(project, "nextly.config.ts"),
    `import { appendFileSync } from "node:fs";
import { z } from "zod";
import { defineConfig } from ${JSON.stringify(join(SOURCE, "collections/config/define-config.ts"))};
import { defineCollection, defineSingle, text } from ${JSON.stringify(join(SOURCE, "config.ts"))};
import { definePlugin } from ${JSON.stringify(join(SOURCE, "plugins/define-plugin.ts"))};

appendFileSync(${JSON.stringify(join(project, NOTES))}, "ran\\n");
const fields = [text({ name: "title" })];

export default defineConfig(${body});
`
  );
}

/** A new project folder with that configuration. The caller removes it. */
export function contentProject(body: string): string {
  const project = definedConfigProject("{}");
  writeContentConfig(project, body);
  return project;
}

/** How many times `project`'s configuration has run so far. */
export function configRuns(project: string): number {
  const notes = join(project, NOTES);
  return existsSync(notes)
    ? readFileSync(notes, "utf8").split("\n").length - 1
    : 0;
}
