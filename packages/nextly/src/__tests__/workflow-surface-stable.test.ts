/**
 * Review workflows' public surface carries no `@experimental` tag: `defineWorkflow`,
 * `reviewWorkflow`, the collection and Single `workflow` option, the review-state and step APIs
 * over REST and the Direct API, the workflow filter keys and the admin's review client.
 *
 * Two parts stay experimental and are left out of the scan on purpose: the MCP plugin's workflow
 * tools (the plugin is experimental as a whole) and the plugin service `ctx.services.workflows`
 * with its plugin SDK types. The docs say so in the workflows guide.
 *
 * The surface is read from source, by place:
 *
 * - files that are workflows' alone, where every tag counts;
 * - files workflows share with other features, where a tag counts when its comment, or the
 *   declaration under it, is about a workflow or a review state. Another feature's tag that
 *   reads as one is named in `OTHER_FEATURES`, with its reason.
 *
 * A tag added back fails the run. The file counts, the other feature's tag the scan must still
 * find, and a fixture with a tag in each form keep it from passing by reading nothing.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep, win32, type PlatformPath } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

/** Paths whose every `@experimental` is workflows'. A directory is read whole. */
const WORKFLOW_ONLY = [
  "packages/nextly/src/domains/workflows",
  "packages/nextly/src/api/workflows.ts",
  "packages/nextly/src/direct-api/namespaces/workflows.ts",
  "packages/nextly/src/cli/commands/workflow-stranded.ts",
  "packages/nextly/src/cli/commands/workflow-stranded.command.ts",
  "packages/nextly/src/cli/commands/follow-workflows.ts",
  "packages/nextly/src/di/registrations/register-workflow-baselines.ts",
  "packages/nextly/src/di/registrations/register-workflow-notices.ts",
  "packages/nextly/src/di/registrations/register-workflow-publish-gate.ts",
  "packages/nextly/src/di/registrations/register-workflow-release-checks.ts",
  "packages/nextly/src/schemas/review-states",
  "packages/nextly/src/schemas/workflow-settings",
  "packages/admin/src/components/features/entries/review",
  "packages/admin/src/components/features/settings/workflows",
  "packages/admin/src/components/features/content/waiting",
  "packages/admin/src/components/features/entries/EntryList/bulk-workflow-moves.ts",
  "packages/admin/src/components/features/entries/EntryList/useWorkflowBulkMoves.tsx",
  "packages/admin/src/components/features/entries/EntryList/workflow-list-filters.ts",
  "packages/admin/src/pages/dashboard/settings/workflows",
  "packages/admin/src/pages/dashboard/content/waiting.tsx",
  "packages/admin/src/hooks/useWorkflowEntities.ts",
  "packages/admin/src/hooks/queries/useReviewState.ts",
  "packages/admin/src/hooks/queries/useWaitingForMe.ts",
  "packages/admin/src/hooks/queries/useWorkflows.ts",
  "packages/admin/src/hooks/queries/workflow-keys.ts",
  "packages/admin/src/services/workflowApi.ts",
  "packages/admin/src/types/workflows.ts",
];

/** Files workflows share with other features: only a workflow's tag counts there. */
const SHARED = [
  "packages/nextly/src/config.ts",
  "packages/nextly/src/index.ts",
  "packages/nextly/src/collections/config/define-collection.ts",
  "packages/nextly/src/singles/config/types.ts",
  "packages/nextly/src/route-handler/route-parser.ts",
  // Where `route-parser.ts` keeps its parsers, one module per route area.
  "packages/nextly/src/route-handler/routes",
  "packages/nextly/src/direct-api/nextly.ts",
  "packages/nextly/src/direct-api/types/collections.ts",
  "packages/nextly/src/errors/public-data.ts",
  "packages/nextly/src/dispatcher/types.ts",
  "packages/nextly/src/init/nextly-instance.ts",
  // Published as `nextly/reserved-filter-keys`: its workflow keys are workflows' surface.
  "packages/nextly/src/domains/collections/query/reserved-filter-keys.ts",
];

/** The two parts that stay experimental, never scanned: the plugin service and its SDK types. */
const STAYS_EXPERIMENTAL = [
  {
    file: "packages/nextly/src/plugins/plugin-workflows.ts",
    declaration: "export interface PluginWorkflowsService",
  },
  {
    file: "packages/plugin-sdk/src/index.ts",
    declaration: "export type PluginWorkflowsService",
  },
];

/**
 * Other features' tags in the shared files whose comment mentions a workflow or a review, each
 * named by its file and the first code line after its comment, as the scan names a tag.
 */
const OTHER_FEATURES = [
  // The pending-change and release keys, which the dashboard's Needs attention card counts with.
  'packages/nextly/src/domains/collections/query/reserved-filter-keys.ts export const TRANSLATED_KEY = "_translated";',
];

/** What makes a shared file's tag a workflow's: its comment, or the lines under it, say so. */
const ABOUT_WORKFLOWS = /workflow|review state|without review|\bstages?\b/i;

/** Source files, not tests: a test's own fixture text is no surface. */
function sourceFiles(path: string): string[] {
  const full = join(REPO, path);
  if (!existsSync(full)) return [];
  if (!statSync(full).isDirectory()) return [full];
  return readdirSync(full, { recursive: true, encoding: "utf8" })
    .map(entry => join(full, entry))
    .filter(
      file =>
        /\.(ts|tsx)$/.test(file) &&
        !/\.test(-d)?\.tsx?$/.test(file) &&
        !file.includes("__tests__")
    );
}

/**
 * Each `@experimental` in `source`, named by `name` and the first code line after its comment,
 * kept where `counts` says the tag counts. Doc comments and line comments are both read, as a
 * union member or a route is marked with a line comment.
 */
function tagsInSource(
  source: string,
  name: string,
  counts: (comment: string, under: string) => boolean
): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/\/\*\*[\s\S]*?\*\/|\/\/[^\n]*/g)) {
    const comment = match[0];
    if (!comment.includes("@experimental")) continue;
    const after = source.slice((match.index ?? 0) + comment.length).split("\n");
    const under = after.slice(0, 3).join("\n");
    if (!counts(comment, under)) continue;
    const declaration =
      after
        .map(line => line.trim())
        .find(line => line !== "" && !/^(\/\/|\/\*|\*)/.test(line)) ?? "";
    found.push(`${name} ${declaration}`);
  }
  return found;
}

/**
 * `file` named by its path from the repository root, with `/` between its parts as the lists
 * above are written, whatever the platform's separator. Named by `relative` alone, every file
 * on Windows reads `packages\nextly\...`, which no entry matches.
 */
function repoPath(
  file: string,
  root: string = REPO,
  paths: Pick<PlatformPath, "relative" | "sep"> = { relative, sep }
): string {
  return paths.relative(root, file).split(paths.sep).join("/");
}

/** {@link tagsInSource} over one file, named by its path from the repository root. */
function tagsIn(
  file: string,
  counts: (comment: string, under: string) => boolean
): string[] {
  return tagsInSource(readFileSync(file, "utf8"), repoPath(file), counts);
}

/** The doc comment right above `declaration` in `file`, or "" where there is none. */
function docAbove(file: string, declaration: string): string {
  const source = readFileSync(join(REPO, file), "utf8");
  const at = source.indexOf(declaration);
  if (at < 0) return "";
  const before = source.slice(0, at).trimEnd();
  return before.endsWith("*/") ? before.slice(before.lastIndexOf("/**")) : "";
}

const workflowOnly = WORKFLOW_ONLY.flatMap(sourceFiles);
const shared = SHARED.flatMap(sourceFiles);
const tags = [
  ...workflowOnly.flatMap(file => tagsIn(file, () => true)),
  ...shared.flatMap(file =>
    tagsIn(file, (comment, under) => ABOUT_WORKFLOWS.test(comment + under))
  ),
];

describe("review workflows' public surface", () => {
  it("is read from the files that hold it", () => {
    // The workflows domain alone is dozens of files; a moved directory reads as none.
    expect(workflowOnly.length).toBeGreaterThan(80);
    for (const path of [...WORKFLOW_ONLY, ...SHARED]) {
      expect(sourceFiles(path), path).not.toHaveLength(0);
    }
  });

  it("carries no @experimental tag", () => {
    const left = tags.filter(tag => !OTHER_FEATURES.includes(tag));
    expect(left, `still @experimental:\n${left.join("\n")}`).toEqual([]);
  });

  it("still finds the other feature's tag it lets stand, so a stale entry is seen", () => {
    for (const entry of OTHER_FEATURES) expect(tags).toContain(entry);
  });

  it("reads a tag in each form the surface has used", () => {
    // The scan's positive control: a declaration's doc block, a field's, a one-line doc comment
    // and a line comment over a union member, each named by the code line after it.
    const fixture = [
      "/**",
      " * A stage.",
      " *",
      " * @experimental",
      " */",
      "export interface Stage {",
      "  /**",
      "   * Its label.",
      "   * @experimental",
      "   */",
      "  label: string;",
      "}",
      "/** A step. @experimental */",
      "export type Step = string;",
      "export type Kind =",
      "  // Review state (@experimental).",
      '  | "workflows";',
    ].join("\n");
    expect(tagsInSource(fixture, "fixture.ts", () => true)).toEqual([
      "fixture.ts export interface Stage {",
      "fixture.ts label: string;",
      "fixture.ts export type Step = string;",
      'fixture.ts | "workflows";',
    ]);
  });

  it("names a file from the repository root with `/`, on Windows too", () => {
    // The lists are written with `/`; a name spelled with `\` matches none of them.
    expect(
      repoPath(
        "D:\\a\\nextly\\nextly\\packages\\nextly\\src\\config.ts",
        "D:\\a\\nextly\\nextly\\",
        win32
      )
    ).toBe("packages/nextly/src/config.ts");
  });

  it("keeps the plugin workflow service and its SDK types experimental", () => {
    const scanned = [...workflowOnly, ...shared].map(file => repoPath(file));
    for (const { file, declaration } of STAYS_EXPERIMENTAL) {
      expect(scanned).not.toContain(file);
      expect(docAbove(file, declaration), file).toContain("@experimental");
    }
  });
});
