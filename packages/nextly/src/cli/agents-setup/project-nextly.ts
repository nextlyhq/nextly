/**
 * The `nextly` package a project installed: found as Node finds it, in the first
 * `node_modules/nextly` from the project's folder up, and read from its manifest. Its version is
 * the one `@nextlyhq/plugin-mcp` must match, and its bin is what `nextly upgrade` runs once it has
 * moved the packages.
 *
 * @module cli/agents-setup/project-nextly
 * @experimental
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { isJsonObject } from "../agents/mcp-files/json-file";

/** The installed package: its folder, and its manifest's fields. */
interface ProjectNextly {
  readonly folder: string;
  readonly manifest: Readonly<Record<string, unknown>>;
}

/** The manifest at `path`, or undefined where it can't be read as one object. */
function manifestAt(path: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isJsonObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The `nextly` installed for `projectRoot`, or undefined where there is none. */
function projectNextly(projectRoot: string): ProjectNextly | undefined {
  for (let at = resolve(projectRoot); ; at = dirname(at)) {
    const folder = join(at, "node_modules", "nextly");
    if (existsSync(join(folder, "package.json"))) {
      const manifest = manifestAt(join(folder, "package.json"));
      return manifest === undefined ? undefined : { folder, manifest };
    }
    if (dirname(at) === at) return undefined;
  }
}

/** The version of the `nextly` installed for `projectRoot`, or undefined. */
export function installedNextlyVersion(
  projectRoot: string
): string | undefined {
  const version = projectNextly(projectRoot)?.manifest.version;
  return typeof version === "string" ? version : undefined;
}

/** The file of the `nextly` bin installed for `projectRoot`, or undefined. */
export function projectNextlyBin(projectRoot: string): string | undefined {
  const found = projectNextly(projectRoot);
  const bin = found?.manifest.bin;
  const file =
    typeof bin === "object" && bin !== null
      ? (bin as Record<string, unknown>).nextly
      : bin;
  return found !== undefined && typeof file === "string"
    ? join(found.folder, file)
    : undefined;
}
