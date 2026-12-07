/**
 * The command line asks for no trust. A command acts on the site's data as the person it acts as
 * (`callOptions`: `{ user, overrideAccess: false }`); none starts a trusted server of its own or
 * makes a call with `overrideAccess: true`.
 *
 * The scan reads every command's source for the shapes a trusted call takes, outside a short
 * list of files, each with why it may. That the person's options are built as every door builds
 * a caller is proved against a database in `local-owner-choice.integration.test.ts`.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { callOptions, type ResolvedPerson } from "../local-owner/person";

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
]);

/** The shapes of a trusted server call or a server of its own. */
const TRUSTED = [
  /overrideAccess:\s*true/,
  /\bnew Nextly\(/,
  /\bgetNextly\(/,
  /\brequireNextly\(/,
  /\bcreateNextly\(/,
];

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
  it("carry the person, never trust", () => {
    const person = {
      kind: "person",
      userId: "u1",
      email: "ada@example.com",
      name: "Ada",
      role: "Super Admin",
      userContext: { id: "u1", roles: ["super-admin"] },
      chosen: false,
    } as ResolvedPerson;
    expect(callOptions(person)).toEqual({
      user: person.userContext,
      overrideAccess: false,
    });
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
      return readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, i) =>
          TRUSTED.some(shape => shape.test(line)) ? [`${name}:${i + 1}`] : []
        );
    });
    expect(found).toEqual([]);
    // Each allowed file still holds a shape, so the list never outlives its reason.
    for (const name of ALLOWED.keys()) {
      const text = readFileSync(join(COMMANDS, name), "utf8");
      expect(
        TRUSTED.some(shape => shape.test(text)),
        name
      ).toBe(true);
    }
  });
});
