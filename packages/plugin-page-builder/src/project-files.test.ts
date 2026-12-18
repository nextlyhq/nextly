/**
 * What `nextly plugins add` gives a site with the page builder, from the
 * package's declaration: the public pages route, `@nextlyhq/blocks-react`
 * beside the plugin so that route can import it under any package manager,
 * and the site's own `/` routes named as conflicts, never deleted.
 *
 * Without them a site that added the plugin had a builder whose pages were
 * never served: every page, and every address the SEO plugin lists for them,
 * answered 404 until the route was written by hand.
 */
import { existsSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import * as entry from "./index";

const packageRoot = new URL("../", import.meta.url);

interface Manifest {
  version: string;
  files: string[];
  dependencies: Record<string, string>;
  nextly: {
    companions?: Record<string, string>;
    files?: Array<{ from?: string; to: string }>;
    conflictingFiles?: Array<{ path: string; reason: string }>;
  };
}

const read = (url: URL): string => readFileSync(url, "utf8");
const manifest = JSON.parse(
  read(new URL("package.json", packageRoot))
) as Manifest;

/** The route the declaration adds, as the site receives it. */
const ROUTE = "src/app/(frontend)/[[...slug]]/page.tsx";

/** Each `import { a, b } from "x"` in `source`, as the names and the module. */
function namedImports(
  source: string
): Array<{ names: string[]; from: string }> {
  return [...source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)].map(
    ([, names = "", from = ""]) => ({
      names: names
        .split(",")
        .map(name => name.trim())
        .filter(name => name !== ""),
      from,
    })
  );
}

describe("the project files the page builder adds", () => {
  const route = manifest.nextly.files?.find(file => file.to === ROUTE);

  it("include the public pages route, copied from a file the package publishes", () => {
    expect(route?.from).toBe("project-files/pages-route.tsx");
    const from = route?.from ?? "";
    expect(existsSync(new URL(from, packageRoot))).toBe(true);
    // Published: the package's `files` list holds the folder it is in.
    expect(manifest.files).toContain(from.split("/")[0]);
  });

  it("import only exports the site has: its renderer, this plugin and Nextly", async () => {
    const source = read(new URL(route?.from ?? "", packageRoot));
    const imports = namedImports(source);
    // The control: the reading found the route's value imports, so an empty
    // list cannot pass for one whose every name resolved. Type-only imports
    // are left to the site's own type check.
    expect(imports.map(each => each.from).sort()).toEqual([
      "@nextlyhq/blocks-react/next",
      "@nextlyhq/plugin-page-builder",
      "nextly",
      "nextly/runtime",
    ]);
    const modules: Record<string, Record<string, unknown>> = {
      "@nextlyhq/blocks-react/next": await import(
        "@nextlyhq/blocks-react/next"
      ),
      "@nextlyhq/plugin-page-builder": entry,
      nextly: await import("nextly"),
      "nextly/runtime": await import("nextly/runtime"),
    };
    for (const { names, from } of imports) {
      for (const name of names) {
        expect(modules[from]?.[name], `${name} from ${from}`).toBeDefined();
      }
    }
  });

  it("bring the renderer the route imports, at the version this plugin depends on", () => {
    // A site under pnpm can import only what its own package.json names, and
    // two copies of the renderer would not share its registries.
    const renderer = JSON.parse(
      read(new URL("../blocks-react/package.json", packageRoot))
    ) as { version: string };
    expect(manifest.dependencies["@nextlyhq/blocks-react"]).toBe("workspace:*");
    expect(manifest.nextly.companions).toEqual({
      "@nextlyhq/blocks-react": renderer.version,
    });
  });

  it("name a site's own route for / and its own pages catch-all as conflicts, since either beside the route stops the build", () => {
    expect(
      manifest.nextly.conflictingFiles?.map(conflict => conflict.path)
    ).toEqual([
      "src/app/page.tsx",
      "src/app/(frontend)/page.tsx",
      "src/app/[...slug]/page.tsx",
      "src/app/[[...slug]]/page.tsx",
      "src/app/(frontend)/[...slug]/page.tsx",
    ]);
  });
});
