/**
 * A read that can return a draft is typed so a required field may be empty,
 * and every other read is typed as it was.
 *
 * Compiled for real, over a types file `TypeGenerator` writes for a fixture
 * with a collection that keeps drafts (`posts`) and one that does not
 * (`articles`), the way an app compiles its generated `nextly-types.ts`: the
 * file augments `GeneratedTypes`, and the cases read through the Direct API's
 * own signatures (`Nextly`, the `nextly` object, the instance type and a job's
 * content API). Each case is a small file compiled in two forms, as in
 * `domains/workflows/__tests__/compile-errors.test.ts`: the FAULTY form treats
 * a value as always present and must fail once, on the line marked `/*!*\/`,
 * with the code expected; the CORRECTED form makes the same use of a value the
 * types promise and must compile with none. The twin is what shows a case
 * reaches the rule rather than failing for some other reason.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { compile, listedFiles } from "../../../../../../../scripts/tsc-cli.mjs";
import { TypeGenerator } from "../type-generator";

import { collectionOf, heroFieldGroup } from "./draft-read-fixtures";

// Paths in `/` form on every platform, as TypeScript names a file.
const { dirname, join } = posix;
const here = dirname(fileURLToPath(import.meta.url).replaceAll("\\", "/"));
const packageRoot = join(here, "..", "..", "..", "..", "..");
const src = "../../../..";

/** Marks the line a faulty form's one error must be reported on. */
const MARK = "/*!*/";

/** "Type 'X' is not assignable to type 'Y'." */
const NOT_ASSIGNABLE = 2322;

/** The generated types, augmenting the module the read API's types live in. */
const GENERATED = new TypeGenerator({
  moduleToAugment: `${src}/direct-api/types/shared`,
}).generateTypesFile(
  [collectionOf("posts", { status: true }), collectionOf("articles")],
  [],
  [heroFieldGroup]
).code;

const PRELUDE = `import "./generated-types";
import type { Nextly } from "${src}/direct-api/nextly";
import { nextly as nextlyObject } from "${src}/direct-api/nextly";
import type { Nextly as NextlyInstance } from "${src}/init/nextly-instance";
import type { JobContentApi } from "${src}/domains/jobs/job-content-api";
import type { HeroFieldGroup } from "./generated-types";
declare const n: Nextly;
declare const instance: NextlyInstance;
declare const jobs: JobContentApi;
void nextlyObject; void instance; void jobs;
export async function run(): Promise<void> {
`;

interface Case {
  name: string;
  faulty: string;
  corrected: string;
}

/** A case whose faulty and corrected forms differ only in the read and the value's use. */
function readCase(
  name: string,
  draftRead: string,
  publishedRead: string,
  use: (row: string) => string
): Case {
  const body = (read: string) =>
    `${PRELUDE}  const row = ${read};\n  if (!row) return;\n  ${use("row")} ${MARK}\n}\n`;
  return { name, faulty: body(draftRead), corrected: body(publishedRead) };
}

const firstOf = (list: string) => `(await ${list}).items[0]`;
const title = (row: string) => `const title: string = ${row}.title;`;

const CASES: readonly Case[] = [
  readCase(
    "find with status draft, against one with status published",
    firstOf(`n.find({ collection: "posts", status: "draft" })`),
    firstOf(`n.find({ collection: "posts", status: "published" })`),
    title
  ),
  readCase(
    "find with status all, against one that names no status",
    firstOf(`n.find({ collection: "posts", status: "all" })`),
    firstOf(`n.find({ collection: "posts" })`),
    title
  ),
  readCase(
    "findByID with draft true, against one without",
    `await n.findByID({ collection: "posts", id: "1", draft: true })`,
    `await n.findByID({ collection: "posts", id: "1" })`,
    title
  ),
  readCase(
    "findByID with status all, against one with draft false",
    `await n.findByID({ collection: "posts", id: "1", status: "all" })`,
    `await n.findByID({ collection: "posts", id: "1", draft: false })`,
    title
  ),
  readCase(
    "findByID with status draft, against one with status published",
    `await n.findByID({ collection: "posts", id: "1", status: "draft" })`,
    `await n.findByID({ collection: "posts", id: "1", status: "published" })`,
    title
  ),
  readCase(
    "a draft flag held in a boolean, against one held as false",
    `await n.findByID({ collection: "posts", id: "1", draft: Math.random() > 0.5 })`,
    `await n.findByID({ collection: "posts", id: "1", draft: false as const })`,
    title
  ),
  readCase(
    "a status held in a variable that may name drafts",
    firstOf(
      `n.find({ collection: "posts", status: Math.random() > 0.5 ? "published" : "draft" })`
    ),
    firstOf(`n.find({ collection: "posts", status: "published" as const })`),
    title
  ),
  readCase(
    "the nextly object's find",
    firstOf(`nextlyObject.find({ collection: "posts", status: "draft" })`),
    firstOf(`nextlyObject.find({ collection: "posts" })`),
    title
  ),
  readCase(
    "the nextly object's findByID",
    `await nextlyObject.findByID({ collection: "posts", id: "1", draft: true })`,
    `await nextlyObject.findByID({ collection: "posts", id: "1" })`,
    title
  ),
  readCase(
    "the instance type's find",
    firstOf(`instance.find({ collection: "posts", status: "draft" })`),
    firstOf(`instance.find({ collection: "posts" })`),
    title
  ),
  readCase(
    "the instance type's findByID",
    `await instance.findByID({ collection: "posts", id: "1", draft: true })`,
    `await instance.findByID({ collection: "posts", id: "1" })`,
    title
  ),
  readCase(
    "a job's find",
    firstOf(`jobs.find({ collection: "posts", status: "all" })`),
    firstOf(`jobs.find({ collection: "posts" })`),
    title
  ),
  readCase(
    "a job's findByID",
    `await jobs.findByID({ collection: "posts", id: "1", draft: true })`,
    `await jobs.findByID({ collection: "posts", id: "1" })`,
    title
  ),
  readCase(
    "a required field inside a group",
    firstOf(`n.find({ collection: "posts", status: "draft" })`),
    firstOf(`n.find({ collection: "posts" })`),
    row => `const metaTitle: string | undefined = ${row}.seo?.metaTitle;`
  ),
  readCase(
    "a required field inside a repeater row",
    firstOf(`n.find({ collection: "posts", status: "draft" })`),
    firstOf(`n.find({ collection: "posts" })`),
    row => `const urls: string[] = (${row}.links ?? []).map(link => link.url);`
  ),
  readCase(
    "a required date, as the process reads it",
    firstOf(`n.find({ collection: "posts", status: "draft" })`),
    firstOf(`n.find({ collection: "posts" })`),
    row => `const launch: Date = ${row}.launch;`
  ),
  readCase(
    "a required password",
    firstOf(`n.find({ collection: "posts", status: "draft" })`),
    firstOf(`n.find({ collection: "posts" })`),
    row => `const secret: string = ${row}.secret;`
  ),
  readCase(
    "a required field group",
    firstOf(`n.find({ collection: "posts", status: "draft" })`),
    firstOf(`n.find({ collection: "posts" })`),
    row => `const hero: HeroFieldGroup = ${row}.hero;`
  ),
];

/**
 * Reads that must compile: what is still promised on a draft; a trusted read
 * naming no status, typed as an entry as before; type arguments written out in
 * full; and a collection without drafts, whose reads are typed as before
 * whatever they ask for.
 */
const UNCHANGED = `${PRELUDE}  const draft = (await n.find({ collection: "posts", status: "draft" })).items[0];
  if (draft) {
    // Kept: a field group's own fields are judged on its own write.
    const heading: string | undefined = draft.hero?.heading;
    const id: string = draft.id;
    void heading; void id;
  }
  const trusted = (await n.find({ collection: "posts", overrideAccess: true })).items[0];
  const explicit = (await n.find<"posts", "published">({ collection: "posts", status: "published" })).items[0];
  if (trusted && explicit) {
    const titles: string[] = [trusted.title, explicit.title];
    void titles;
  }
  const article = (await n.find({ collection: "articles", status: "draft" })).items[0];
  const articleById = await n.findByID({ collection: "articles", id: "1", draft: true });
  if (article && articleById) {
    const title: string = article.title;
    const metaTitle: string = articleById.seo.metaTitle;
    void title; void metaTitle;
  }
}
`;

function casePath(index: number, form: "faulty" | "corrected"): string {
  return join(here, `draft-case-${index}-${form}.ts`);
}
const unchangedPath = join(here, "draft-case-unchanged.ts");
const generatedPath = join(here, "generated-types.ts");

interface CaseDiagnostic {
  line: number | undefined;
  code: number;
  message: string;
}

let diagnosticsByFile: Map<string, readonly CaseDiagnostic[]>;

beforeAll(() => {
  const virtual = new Map<string, string>([[generatedPath, GENERATED]]);
  virtual.set(unchangedPath, UNCHANGED);
  CASES.forEach((c, index) => {
    virtual.set(casePath(index, "faulty"), c.faulty);
    virtual.set(casePath(index, "corrected"), c.corrected);
  });

  // Laid out like this package's `src` in a directory of its own, merged with
  // it by `rootDirs`, so a case's relative imports reach the real modules; in
  // the package's `.turbo`, which git and every scan of the tree ignore.
  const parent = join(packageRoot, ".turbo");
  mkdirSync(parent, { recursive: true });
  const scratch = mkdtempSync(join(parent, "draft-read-cases-")).replaceAll(
    "\\",
    "/"
  );
  const mirror = (path: string) =>
    join(scratch, posix.relative(packageRoot, path));
  try {
    for (const [path, text] of virtual) {
      mkdirSync(dirname(mirror(path)), { recursive: true });
      writeFileSync(mirror(path), text, { flag: "wx" });
    }
    const config = join(scratch, "tsconfig.json");
    writeFileSync(
      config,
      JSON.stringify({
        extends: join(packageRoot, "tsconfig.json"),
        compilerOptions: {
          rootDir: packageRoot,
          rootDirs: [join(scratch, "src"), join(packageRoot, "src")],
        },
        files: [...virtual.keys()].map(mirror),
        include: [],
      }),
      { flag: "wx" }
    );

    const listed = new Set(listedFiles(config));
    for (const path of virtual.keys()) {
      if (!listed.has(mirror(path))) throw new Error(`Not compiled: ${path}`);
    }

    const diagnostics = compile(["-p", config], scratch);
    const fromScratch = (file: string) =>
      /^([A-Za-z]:)?\//.test(file) ? file : join(scratch, file);
    diagnosticsByFile = new Map(
      [...virtual.keys()].map(path => [
        path,
        diagnostics
          .filter(d => d.file && fromScratch(d.file) === mirror(path))
          .map(d => ({
            line: d.line,
            code: Number(d.code.slice(2)),
            message: d.message,
          })),
      ])
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 240_000);

describe("a read that can return a draft is typed so a required field may be empty", () => {
  it("compiles the generated file, and every case, so none is skipped", () => {
    expect(diagnosticsByFile.get(generatedPath)).toEqual([]);
    expect(diagnosticsByFile.size).toBe(CASES.length * 2 + 2);
  });

  it("types what a draft still promises, and a collection without drafts, as before", () => {
    expect(diagnosticsByFile.get(unchangedPath)).toEqual([]);
  });

  CASES.forEach((c, index) => {
    describe(c.name, () => {
      it("refuses a value the draft read may not hold, on the marked line", () => {
        const markedLine =
          c.faulty.split("\n").findIndex(line => line.includes(MARK)) + 1;
        const found = diagnosticsByFile.get(casePath(index, "faulty")) ?? [];
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({
          line: markedLine,
          code: NOT_ASSIGNABLE,
        });
        expect(found[0]?.message).toMatch(/null|undefined/);
      });

      it("accepts the same use on a read that returns no draft", () => {
        expect(diagnosticsByFile.get(casePath(index, "corrected"))).toEqual([]);
      });
    });
  });
});
