/**
 * A plugin's env vars added to the project's env files: a missing one added
 * to the local file and the example file with its description, one that has
 * a value left as it is, a secret added with no value and a note on where to
 * set it for a deploy, and nothing written through a link out of the project.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { addEnvVars, plannedEnvVars, type DeclaredEnvVar } from "./env-vars";

const made: string[] = [];

afterEach(() => {
  for (const dir of made.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A project folder holding `files`. */
function project(files: Record<string, string> = {}): string {
  const cwd = mkdtempSync(join(tmpdir(), "nextly-env-vars-"));
  made.push(cwd);
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(cwd, name), text);
  }
  return cwd;
}

const read = (cwd: string, file: string) =>
  readFileSync(join(cwd, file), "utf8");

const variable = (
  name: string,
  more: Partial<DeclaredEnvVar> = {}
): DeclaredEnvVar => ({
  name,
  description: `What ${name} is for`,
  required: true,
  secret: false,
  ...more,
});

/** A value the tests check is never repeated anywhere. */
const OWN_VALUE = "https://own-value.example.com";

describe("adding a plugin's env vars", () => {
  it("adds the two missing of three variables to .env and .env.example, and keeps the one with a value", async () => {
    const before = `DATABASE_URL=file:./data/nextly.db\nNEXT_PUBLIC_SITE_URL=${OWN_VALUE}\n`;
    const cwd = project({ ".env": before });
    const declared = [
      variable("SEO_TITLE_SUFFIX"),
      variable("NEXT_PUBLIC_SITE_URL"),
      variable("SEO_REPORT_EMAIL", { required: false }),
    ];

    const planned = await plannedEnvVars(cwd, declared);
    expect(planned.map(each => [each.name, each.change, each.file])).toEqual([
      ["SEO_TITLE_SUFFIX", "add", ".env"],
      ["NEXT_PUBLIC_SITE_URL", "set", ".env"],
      ["SEO_REPORT_EMAIL", "add", ".env"],
    ]);

    const result = await addEnvVars(cwd, "@acme/seo", declared);
    expect(result).toEqual({
      added: ["SEO_TITLE_SUFFIX", "SEO_REPORT_EMAIL"],
      kept: ["NEXT_PUBLIC_SITE_URL"],
      files: [".env", ".env.example"],
      left: null,
    });
    const added = [
      "# Added by nextly plugins add @acme/seo",
      "# What SEO_TITLE_SUFFIX is for",
      "SEO_TITLE_SUFFIX=",
      "# What SEO_REPORT_EMAIL is for",
      "SEO_REPORT_EMAIL=",
      "",
    ].join("\n");
    // Every line that was there is there as it was, the value included.
    expect(read(cwd, ".env")).toBe(`${before}\n${added}`);
    expect(read(cwd, ".env.example")).toBe(added);
    // The value is used only to tell that the name has one.
    expect(JSON.stringify([planned, result])).not.toContain(OWN_VALUE);
  });

  it("writes no value for a secret, and says where to set it for a deploy", async () => {
    const cwd = project({ ".env": "" });
    const declared = [
      variable("SEO_SITE_NAME"),
      variable("SEO_SEARCH_CONSOLE_SECRET", { secret: true, required: false }),
    ];

    const planned = await plannedEnvVars(cwd, declared);
    expect(planned.map(each => [each.name, each.secret, each.change])).toEqual([
      ["SEO_SITE_NAME", false, "add"],
      ["SEO_SEARCH_CONSOLE_SECRET", true, "add"],
    ]);
    await addEnvVars(cwd, "@acme/seo", declared);

    for (const file of [".env", ".env.example"]) {
      const lines = read(cwd, file).split("\n");
      // Each name goes in with nothing after its `=`.
      expect(lines).toContain("SEO_SITE_NAME=");
      expect(lines).toContain("SEO_SEARCH_CONSOLE_SECRET=");
      const secret = lines.indexOf("SEO_SEARCH_CONSOLE_SECRET=");
      expect(lines[secret - 1]).toBe(
        "# Secret: for a deploy, set it in your host's environment settings, never in a committed file."
      );
      const plain = lines.indexOf("SEO_SITE_NAME=");
      expect(lines[plain - 1]).toBe("# What SEO_SITE_NAME is for");
    }
  });

  it("adds to .env.local where the project has one, and counts a value there as set", async () => {
    const cwd = project({
      ".env": "DATABASE_URL=file:./data/nextly.db\n",
      ".env.local": `A_SET=${OWN_VALUE}`,
    });
    const result = await addEnvVars(cwd, "@acme/x", [
      variable("A_SET"),
      variable("B_NEW"),
    ]);
    expect(result.files).toEqual([".env.local", ".env.example"]);
    expect(result.kept).toEqual(["A_SET"]);
    expect(read(cwd, ".env")).toBe("DATABASE_URL=file:./data/nextly.db\n");
    expect(read(cwd, ".env.local")).toBe(
      `A_SET=${OWN_VALUE}\n\n# Added by nextly plugins add @acme/x\n# What B_NEW is for\nB_NEW=\n`
    );
  });

  it.each([[".env.production"], [".env.development.local"], [".env.test"]])(
    "keeps a variable %s gives a value, adding no empty line that would shadow it",
    async file => {
      const cwd = project({
        ".env.local": "",
        [file]: `MODE_SET=${OWN_VALUE}\n`,
      });
      const planned = await plannedEnvVars(cwd, [variable("MODE_SET")]);
      expect(planned[0]).toMatchObject({ change: "set", file });
      const result = await addEnvVars(cwd, "@acme/x", [variable("MODE_SET")]);
      expect(result).toEqual({
        added: [],
        kept: ["MODE_SET"],
        files: [],
        left: null,
      });
      expect(read(cwd, ".env.local")).toBe("");
    }
  );

  it("does not write a name a file holds already without a value", async () => {
    const cwd = project({ ".env": "B_EMPTY=\n", ".env.example": "B_EMPTY=\n" });
    const result = await addEnvVars(cwd, "@acme/x", [variable("B_EMPTY")]);
    expect(result).toEqual({
      added: ["B_EMPTY"],
      kept: [],
      files: [],
      left: null,
    });
    expect(read(cwd, ".env")).toBe("B_EMPTY=\n");
    expect(read(cwd, ".env.example")).toBe("B_EMPTY=\n");
  });

  it("keeps a description on its comment line, so it can't add a variable of its own", async () => {
    const cwd = project({ ".env": "" });
    await addEnvVars(cwd, "@acme/x", [
      variable("C_VAR", { description: "Line one\nINJECTED=1" }),
    ]);
    expect(read(cwd, ".env")).toContain("# Line one INJECTED=1\nC_VAR=\n");
    expect(read(cwd, ".env")).not.toMatch(/^INJECTED=/m);
  });

  it.skipIf(process.platform === "win32")(
    "leaves the names to the person where .env is a link out of the project",
    async () => {
      const outside = project({ "shared.env": "SHARED=1\n" });
      const cwd = project();
      symlinkSync(join(outside, "shared.env"), join(cwd, ".env"));
      mkdirSync(join(cwd, "src"));

      const planned = await plannedEnvVars(cwd, [variable("D_VAR")]);
      expect(planned[0]).toMatchObject({
        change: "by-hand",
        reason: expect.stringContaining("leads outside the project"),
      });
      // Nothing is written, and the rest of the run goes on.
      expect(await addEnvVars(cwd, "@acme/x", [variable("D_VAR")])).toEqual({
        added: [],
        kept: [],
        files: [],
        left: {
          names: ["D_VAR"],
          reason: expect.stringContaining("leads outside the project"),
        },
      });
      expect(read(outside, "shared.env")).toBe("SHARED=1\n");
    }
  );
});
