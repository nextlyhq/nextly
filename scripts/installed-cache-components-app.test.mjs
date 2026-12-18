/**
 * What the installed-nextly Cache Components build packs, writes and judges.
 * The build and the requests themselves run in ci.yml's `cache-components`
 * job, which fails on an app whose `next build` or `next start` meets a
 * prerender refusal.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { workspaceManifests } from "./adapter-vercel-trace-app.mjs";
import {
  answerFailure,
  appFiles,
  CALLER_LIFETIME,
  packagesToPack,
  refusalsIn,
} from "./installed-cache-components-app.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const manifest = (name, dependencies = {}) => ({
  dir: name.replace(/^@[^/]+\//, ""),
  name,
  version: "1.2.3",
  dependencies,
});

describe("the packages the installed app needs packed", () => {
  it("takes nextly and every workspace package it reaches, and nothing from the registry", () => {
    const packed = packagesToPack([
      manifest("nextly", {
        "@nextlyhq/a": "workspace:*",
        zod: "^4",
      }),
      manifest("@nextlyhq/a", { "@nextlyhq/b": "workspace:*" }),
      manifest("@nextlyhq/b"),
      manifest("@nextlyhq/unrelated"),
    ]);
    expect(packed.map(m => m.name)).toEqual([
      "nextly",
      "@nextlyhq/a",
      "@nextlyhq/b",
    ]);
  });

  it("starts with nextly in this workspace, which the app installs by name", () => {
    expect(packagesToPack(workspaceManifests(ROOT))[0].name).toBe("nextly");
  });
});

describe("the app", () => {
  const files = appFiles();

  it("has Cache Components on and loads nextly as an external", () => {
    expect(files["next.config.mjs"]).toContain('"cacheComponents": true');
    expect(files["next.config.mjs"]).toContain(
      '"serverExternalPackages": [\n    "nextly"\n  ]'
    );
  });

  it("tells Nextly the setting the way an app's cached-read module does", () => {
    expect(files["app/cached-read.js"]).toContain(
      "registerCachedRead(cachedRead, process.env.__NEXT_CACHE_COMPONENTS);"
    );
    expect(files["app/layout.jsx"]).toContain('import "./cached-read.js";');
  });

  it("asks Nextly for the page's lifetime on every route", () => {
    expect(files["app/[[...slug]]/page.jsx"]).toContain(
      `releaseBoundedRevalidate(${CALLER_LIFETIME})`
    );
  });
});

describe("judging the answers", () => {
  const page = `<p id="lifetime">${CALLER_LIFETIME}</p>`;

  it("passes a page that showed the lifetime it asked for, and a 404 for a missing path", () => {
    expect(answerFailure("/", 200, page)).toBeUndefined();
    expect(answerFailure("/later", 200, page)).toBeUndefined();
    expect(answerFailure("/missing", 404, "")).toBeUndefined();
  });

  it("fails a page that answered 500, or 200 without the lifetime", () => {
    expect(answerFailure("/later", 500, "")).toMatch(/answered 500/);
    // A page bounded by a release shows another lifetime: it took the clock.
    expect(answerFailure("/", 200, '<p id="lifetime">30</p>')).toMatch(
      /did not show the lifetime/
    );
    expect(answerFailure("/missing", 500, "")).toMatch(/not 404/);
  });

  it("finds each prerender refusal Next.js prints, and nothing else", () => {
    const log = [
      "▲ Next.js 16",
      'Error: Route "/[[...slug]]": Next.js encountered the unstable value `new Date()` while prerendering.',
      "Route /x: uncached or runtime data was accessed during prerendering",
      "ready",
    ].join("\n");
    expect(refusalsIn(log)).toHaveLength(2);
    expect(refusalsIn("▲ Next.js 16\nready")).toEqual([]);
  });
});

describe("ci.yml's build of the installed app", () => {
  it("marks the build's usage data for the test project", async () => {
    const { readFileSync } = await import("node:fs");
    const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    const start = workflow.indexOf("- name: Build the app that installs nextly");
    expect(start).toBeGreaterThan(-1);
    const next = workflow.indexOf("\n      - name:", start + 1);
    const step = workflow.slice(start, next === -1 ? undefined : next);
    expect(step).toMatch(/\n\s+NEXTLY_TELEMETRY_PROJECT: test\n/);
    expect(step).toMatch(/next build/);
  });
});
