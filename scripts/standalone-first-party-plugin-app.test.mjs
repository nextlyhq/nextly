/**
 * What the standalone first-party plugin build packs, writes and judges. The
 * build, the copied deployment and the request themselves run in
 * package-smoke.yml's `standalone-first-party-plugin` job, which fails when the
 * deployed app does not know the plugin as Nextly's own.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { workspaceManifests } from "./adapter-vercel-trace-app.mjs";
import {
  answerFailure,
  appFiles,
  packagesToPack,
  PLUGIN,
  UNBACKED,
  VERDICT_ROUTE,
} from "./standalone-first-party-plugin-app.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("the packages the standalone app needs packed", () => {
  it("takes nextly, the plugin SDK and the plugin, and every workspace package they reach, each once", () => {
    const names = packagesToPack(workspaceManifests(ROOT)).map(m => m.name);
    expect(names[0]).toBe("nextly");
    expect(names).toEqual(
      expect.arrayContaining(["@nextlyhq/plugin-sdk", PLUGIN])
    );
    // nextly's own workspace dependencies come along, so nothing resolves
    // from the registry.
    expect(names).toContain("@nextlyhq/adapter-drizzle");
    expect(new Set(names).size).toBe(names.length);
  });

  it("tests a plugin that declares itself one of Nextly's own, as the verdict requires", async () => {
    const manifest = workspaceManifests(ROOT).find(m => m.name === PLUGIN);
    const { readFileSync } = await import("node:fs");
    const published = JSON.parse(
      readFileSync(join(ROOT, "packages", manifest.dir, "package.json"), "utf8")
    );
    expect(published.nextly?.plugin).toBeDefined();
  });
});

describe("the standalone app it writes", () => {
  const files = appFiles();

  it("wraps its config in withNextly and builds standalone, as a deployed site does", () => {
    expect(files["next.config.mjs"]).toContain('from "nextly/next"');
    expect(files["next.config.mjs"]).toContain('output: "standalone"');
    expect(files["next.config.mjs"]).toContain("cacheComponents: true");
    // No traced file added here: the property is that withNextly adds it.
    expect(files["next.config.mjs"]).not.toContain("outputFileTracingIncludes");
  });

  it("asks for the plugin's own definition and a name nothing installs, from the deployment's folder", () => {
    const route = files["app/api/plugin-verdict/route.js"];
    expect(route).toContain(`from "${PLUGIN}"`);
    expect(route).toContain("process.cwd(), plugin)");
    // Asked per request in the deployment, never prerendered at build time.
    expect(route).toContain("await connection()");
    expect(route).toContain(JSON.stringify(UNBACKED));
  });
});

describe("judging the route's answer", () => {
  const answer = verdict => JSON.stringify({ name: PLUGIN, ...verdict });

  it("passes the plugin verified and the unbacked name refused", () => {
    expect(
      answerFailure(200, answer({ verified: true, unbacked: false }))
    ).toBeUndefined();
  });

  it.each([
    [
      "the plugin unverified",
      answer({ verified: false, unbacked: false }),
      'would name "a plugin"',
    ],
    [
      "every name verified",
      answer({ verified: true, unbacked: true }),
      UNBACKED,
    ],
    [
      "another plugin asked about",
      JSON.stringify({ name: "@acme/x", verified: true, unbacked: false }),
      "@acme/x",
    ],
    ["no JSON", "<html>", "no JSON"],
  ])("fails %s", (_case, body, words) => {
    expect(answerFailure(200, body)).toContain(words);
  });

  it("fails a route that did not answer 200", () => {
    expect(answerFailure(500, "")).toContain(`${VERDICT_ROUTE} answered 500`);
  });
});
