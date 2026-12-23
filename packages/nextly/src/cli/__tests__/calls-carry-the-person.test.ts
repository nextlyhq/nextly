/**
 * The command line asks for no trust. A command acts on the site's data as the person it acts as,
 * held to what they may do before it reads or writes (`local-owner/gate.ts`); none makes a call
 * with `overrideAccess: true`, starts a trusted server of its own, or boots the service layer,
 * whose calls name no person, outside a short list of files, each with why it may.
 *
 * The scan reads every command's source for those shapes, and finds them however they are
 * written; each allowed file must still hold one, so the list never outlives its reason.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const COMMANDS = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "commands"
);

/** The files that may hold a trusted call's shape, each with why. */
const ALLOWED: ReadonlyMap<string, string> = new Map([
  [
    "init.ts",
    "writes the project's first files; its helper boots the app the project will run, as the app does",
  ],
  [
    join("codemods", "checked-server-calls.ts"),
    "reports these shapes in a project's own code, and holds them only as text it searches for",
  ],
  [
    "media.ts",
    "boots the services to rebuild the media usage record (`media reindex-usage`), after the gate held the person to `update-media` at its first connection, before the boot",
  ],
  [
    "plugin-hook-boot.ts",
    "boots a plugin's install or uninstall hooks: setup work, run once the person is resolved where an administrator exists",
  ],
  [
    "create-admin.ts",
    "creates the first administrator through the account service, which runs only while there is none",
  ],
]);

/**
 * The shapes of a trusted server call or a server of its own, matched over a file's whole text, so
 * one written across lines (`overrideAccess:` on one line, `true` on the next) is found too.
 */
const TRUSTED = [
  /overrideAccess\s*:\s*true\b/g,
  /\bnew\s+Nextly\s*\(/g,
  /\bgetNextly\s*\(/g,
  /\brequireNextly\s*\(/g,
  /\bcreateNextly\s*\(/g,
  // The service layer, booted or built whole: its calls name no person.
  /\bregisterServices\s*\(/g,
  /\bnew\s+ServiceContainer\s*\(/g,
];

/** The line of each trusted shape in `text`, one-based. */
function trustedLines(text: string): number[] {
  return TRUSTED.flatMap(shape =>
    [...text.matchAll(shape)].map(
      match => text.slice(0, match.index).split("\n").length
    )
  );
}

/** Every non-test source file under `dir`. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "__tests__" || name === "__fixtures__"
        ? []
        : sources(path);
    }
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}

describe("the calls a command makes", () => {
  it("finds a trusted call however it is written, and nothing in a checked one", () => {
    expect(
      trustedLines(
        "const options = {\n  user,\n  overrideAccess:\n    true,\n};"
      )
    ).toEqual([3]);
    expect(trustedLines("await new Nextly(\n  {}\n);")).toEqual([1]);
    expect(trustedLines("call({ user, overrideAccess: false });")).toEqual([]);
    expect(trustedLines("const overrideAccessTrue = 1;")).toEqual([]);
    expect(
      trustedLines(
        "await registerServices(\n  config\n);\nnew ServiceContainer(db);"
      )
    ).toEqual([1, 4]);
  });

  it("include no trusted call or server of a command's own, outside the files allowed", () => {
    const files = sources(COMMANDS);
    // The scan reaches the commands, subfolders included.
    expect(files.map(file => relative(COMMANDS, file))).toContain(
      join("codemods", "checked-server-calls.ts")
    );
    const found = files.flatMap(file => {
      const name = relative(COMMANDS, file);
      if (ALLOWED.has(name)) return [];
      return trustedLines(readFileSync(file, "utf8")).map(
        line => `${name}:${line}`
      );
    });
    expect(found).toEqual([]);
    // Each allowed file still holds a shape, so the list never outlives its reason.
    for (const name of ALLOWED.keys()) {
      const text = readFileSync(join(COMMANDS, name), "utf8");
      expect(trustedLines(text).length, name).toBeGreaterThan(0);
    }
  });
});
