/**
 * Every transaction the collection entry write services open goes through `entryTransaction`,
 * which holds the collection for the write first (`holdEntityForWrite`): on MySQL a Builder save
 * deleting a field's values then takes turns with every entry write. A transaction opened any
 * other way in their code fails this test until it goes through `entryTransaction` or is listed
 * here with why it writes no entry.
 *
 * A write on a transaction a caller opened (a plugin's, the legacy batch's: `createEntryInTransaction`
 * and its update and delete) is held by the write itself, before its first row statement:
 * `createEntryWrite`, `updateEntryWrite` and `deleteEntryWrite` each take the hold, and each
 * `*EntryInTransaction` goes through one of them. The restore write's seam (`restoreEntryOnTx`),
 * also on its caller's transaction, takes the hold itself. Both are checked here.
 *
 * Their code is the two services and every module under `domains/collections/` they load,
 * `import()`s included, found by the package's import walk: a method moved out of a service into
 * a module of plain functions is read where it went, under its own name, with no list of files to
 * keep in step.
 *
 * What this cannot see, stated so its silence is not read as a clean answer: a Single's writes,
 * which no deleting save holds yet, and a transaction opened by code outside
 * `domains/collections/` that the writes call.
 *
 * @module domains/collections/__tests__/entry-transactions-held.test
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";

import { parseSource } from "@nextlyhq/module-specifiers/parse-source";
import { Visitor } from "oxc-parser";
import type {
  CallExpression,
  MemberExpression,
  MethodDefinition,
  VariableDeclarator,
} from "oxc-parser";
import { afterAll, describe, expect, it } from "vitest";

import { fromSrc, loads, SRC } from "../../../__tests__/source-import-walk";

/** The services that open a transaction to write a collection's entries. */
const ENTRY_WRITE_FILES = [
  "domains/collections/services/collection-mutation-service.ts",
  "domains/collections/services/collection-bulk-service.ts",
];

/** The folder their own code lives in: what they load from it is read with them. */
const ENTRY_WRITE_AREA = join(SRC, "domains", "collections");

/** Each transaction opened outside `entryTransaction`, as `file#enclosing member`, with why. */
const OPENED_ALLOWED: Record<string, string> = {
  "domains/collections/services/collection-mutation-service.ts#entryTransaction":
    "the hold's own transaction, which holds the collection before the write's work",
  "domains/collections/services/collection-mutation-service.ts#rebuildMediaUsage":
    "records which media each entry uses, in the media usage table: it reads the entry's row and writes none of the collection's, and a save deleting a field's values leaves the media usage table as it is",
  "domains/collections/services/collection-mutation-service.ts#previewPublishAllLocales":
    "describes a publish and rolls back; it writes nothing that stays",
  "domains/collections/services/collection-mutation-service.ts#publishPartsReads":
    "reads the entry's parts on one transaction that writes nothing and locks nothing, before a publish of chosen parts, a save that publishes or a publish of every language decides anything; the write that follows takes the hold and asks again under the row lock",
  "domains/collections/services/collection-mutation-service.ts#wholeChangeEditsShared":
    "compares a language's kept change with the entry's live document, for the editor to say whether it edits shared values; it writes nothing and locks nothing",
};

/** The members that take the hold for an entry write themselves, before its first row statement. */
const HELD_BY_THE_WRITE = [
  "domains/collections/services/collection-mutation-service.ts#createEntryWrite",
  "domains/collections/services/collection-mutation-service.ts#deleteEntryWrite",
  "domains/collections/services/collection-mutation-service.ts#entryTransaction",
  "domains/collections/services/collection-mutation-service.ts#restoreEntryOnTx",
  "domains/collections/services/collection-mutation-service.ts#updateEntryWrite",
];

/** Each write on a caller's transaction, and the write that holds for it. */
const ON_A_CALLERS_TRANSACTION: Record<string, string> = {
  createEntryInTransaction: "createEntryWrite",
  updateEntryInTransaction: "updateEntryWrite",
  deleteEntryInTransaction: "deleteEntryWrite",
};

/**
 * The code an entry write runs: each file in `entries` and every module inside `area` it loads,
 * `import()`s included. A module outside `area` is reached but not read past, so the walk stays
 * in the writes' own code. Also each reference the walk could not read or resolve, which must be
 * none: a module it cannot follow is code it cannot see.
 */
function entryWriteCode(
  entries: string[],
  area: string
): { files: string[]; problems: string[] } {
  const inside = (file: string): boolean => file.startsWith(area + sep);
  const files = new Set<string>();
  const problems: string[] = [];
  for (const entry of entries) {
    const walk = loads(entry, true, { has: file => !inside(file) });
    for (const file of walk.from.keys()) if (inside(file)) files.add(file);
    problems.push(...walk.problems);
  }
  return { files: [...files].sort(), problems };
}

/**
 * Each transaction opened in `text` (`a.transaction()`, `a?.transaction()`,
 * `a["transaction"]()`, `transaction()`), each `entryTransaction` call, each hold taken
 * (`holdForEntryWrite`), and each call of a write named in ON_A_CALLERS_TRANSACTION's values,
 * as `at#member`, the last as `member -> called`. A call is named by the outermost member around
 * it: a class's method, a function declared in the module, or a function a module-level `const`
 * holds. A callback or helper declared inside one is part of it, as it is when it runs.
 */
function transactionsOpened(
  text: string,
  at: string
): { opened: string[]; held: string[]; holds: string[]; writes: string[] } {
  const opened: string[] = [];
  const held: string[] = [];
  const holds: string[] = [];
  const writes: string[] = [];
  const writeNames = new Set(Object.values(ON_A_CALLERS_TRANSACTION));
  // One entry per member or declarator entered; null for a declarator that holds no function.
  const enclosing: (string | null)[] = [];
  const member = (): string =>
    enclosing.find(name => name !== null) ?? "(module)";
  const memberName = (callee: MemberExpression): string | null => {
    const property = callee.property;
    if (callee.computed) {
      return property.type === "Literal" && typeof property.value === "string"
        ? property.value
        : null;
    }
    return property.type === "Identifier" ? property.name : null;
  };
  const calledName = (call: CallExpression): string | null => {
    if (call.callee.type === "MemberExpression") return memberName(call.callee);
    return call.callee.type === "Identifier" ? call.callee.name : null;
  };
  const methodName = (node: MethodDefinition): string =>
    text.slice(node.key.start, node.key.end);
  const declaredFunction = (node: VariableDeclarator): string | null =>
    node.id.type === "Identifier" &&
    (node.init?.type === "ArrowFunctionExpression" ||
      node.init?.type === "FunctionExpression")
      ? node.id.name
      : null;
  new Visitor({
    MethodDefinition: node => enclosing.push(methodName(node)),
    "MethodDefinition:exit": () => enclosing.pop(),
    FunctionDeclaration: node => enclosing.push(node.id?.name ?? null),
    "FunctionDeclaration:exit": () => enclosing.pop(),
    VariableDeclarator: node => enclosing.push(declaredFunction(node)),
    "VariableDeclarator:exit": () => enclosing.pop(),
    CallExpression: node => {
      const name = calledName(node);
      const where = `${at}#${member()}`;
      if (name === "transaction") opened.push(where);
      if (name === "entryTransaction") held.push(where);
      if (name === "holdForEntryWrite") holds.push(where);
      if (name !== null && writeNames.has(name)) {
        writes.push(`${member()} -> ${name}`);
      }
    },
  }).visit(parseSource(text, at).program);
  return { opened, held, holds, writes };
}

/** What `transactionsOpened` finds across `files`, each named by its path under `src`. */
function scan(files: string[]): ReturnType<typeof transactionsOpened> {
  const found = { opened: [], held: [], holds: [], writes: [] } as ReturnType<
    typeof transactionsOpened
  >;
  for (const file of files) {
    const scanned = transactionsOpened(
      readFileSync(file, "utf8"),
      fromSrc(file)
    );
    found.opened.push(...scanned.opened);
    found.held.push(...scanned.held);
    found.holds.push(...scanned.holds);
    found.writes.push(...scanned.writes);
  }
  return found;
}

describe("the transactions the entry write services open", () => {
  it("are found by each way a method is called, and named by the method around them", () => {
    const fixture = [
      "class Writes {",
      "  create() { return this.adapter.transaction(async tx => tx); }",
      "  update() { return this.adapter?.transaction(work); }",
      '  remove() { return this.adapter["transaction"](work); }',
      "  held() { return this.entryTransaction(slug, work); }",
      "  nested() { const work = async () => this.adapter.transaction(w); return work(); }",
      "}",
    ].join("\n");

    expect(transactionsOpened(fixture, "fixture.ts")).toMatchObject({
      opened: [
        "fixture.ts#create",
        "fixture.ts#update",
        "fixture.ts#remove",
        "fixture.ts#nested",
      ],
      held: ["fixture.ts#held"],
    });
  });

  it("are found in a module's plain functions, by the function around them", () => {
    const fixture = [
      "export async function createArea(ctx) { return ctx.adapter.transaction(async tx => tx); }",
      "export const updateArea = async ctx => {",
      "  const work = async () => ctx.adapter.transaction(w);",
      "  return work();",
      "};",
      "export function heldArea(ctx) { return entryTransaction(ctx, slug, work); }",
      "function holdArea(ctx, tx) { return holdForEntryWrite(ctx, tx); }",
      "export function createEntryInTransaction(ctx) { return createEntryWrite(ctx); }",
      "const plain = 1;",
    ].join("\n");

    expect(transactionsOpened(fixture, "fixture.ts")).toEqual({
      opened: ["fixture.ts#createArea", "fixture.ts#updateArea"],
      held: ["fixture.ts#heldArea"],
      holds: ["fixture.ts#holdArea"],
      writes: ["createEntryInTransaction -> createEntryWrite"],
    });
  });

  describe("are read wherever the services' code is loaded from", () => {
    const root = mkdtempSync(join(tmpdir(), "entry-write-code-"));
    const area = join(root, "collections");
    const put = (path: string, text: string): string => {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
      return file;
    };
    const service = put(
      "collections/service.ts",
      [
        'import { write } from "./mutation/write";',
        'import { other } from "../outside";',
        'export const later = () => import("./mutation/lazy");',
        "export { write, other };",
      ].join("\n")
    );
    put(
      "collections/mutation/write.ts",
      'import { shared } from "./shared";\nexport const write = shared;'
    );
    put("collections/mutation/shared.ts", "export const shared = 1;");
    put("collections/mutation/lazy.ts", "export const lazy = 1;");
    put("collections/mutation/unloaded.ts", "export const unloaded = 1;");
    put(
      "outside.ts",
      'import { far } from "./collections/mutation/unloaded";\nexport const other = far;'
    );
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it("follow what the services load, import() included, and stay inside the area", () => {
      const code = entryWriteCode([service], area);

      // Reached only through `outside.ts`, which is not read past, so it is not the writes' code.
      // Each file under the fixture's root, with `/` on every platform.
      const under = (file: string): string =>
        relative(root, file).split(sep).join("/");
      expect(code.files.map(under).sort()).toEqual([
        "collections/mutation/lazy.ts",
        "collections/mutation/shared.ts",
        "collections/mutation/write.ts",
        "collections/service.ts",
      ]);
      expect(code.problems).toEqual([]);
    });
  });

  it("go through entryTransaction, or are listed with why they write no entry", () => {
    const code = entryWriteCode(
      ENTRY_WRITE_FILES.map(file => join(SRC, file)),
      ENTRY_WRITE_AREA
    );
    const scanned = scan(code.files);

    // The walk read both services, and followed every module they load.
    expect(code.files.map(fromSrc)).toEqual(
      expect.arrayContaining(ENTRY_WRITE_FILES)
    );
    expect(code.problems).toEqual([]);
    // The scan reached the writes: the eight of the mutation service and the batches' three.
    expect(scanned.held).toHaveLength(11);
    expect([...new Set(scanned.opened)].sort()).toEqual(
      Object.keys(OPENED_ALLOWED).sort()
    );
  });

  it("hold the write on a caller's transaction in the write itself", () => {
    const at = ENTRY_WRITE_FILES[0] ?? "";
    const scanned = scan(
      entryWriteCode([join(SRC, at)], ENTRY_WRITE_AREA).files
    );

    expect([...new Set(scanned.holds)].sort()).toEqual(HELD_BY_THE_WRITE);
    for (const [caller, write] of Object.entries(ON_A_CALLERS_TRANSACTION)) {
      expect(scanned.writes).toContain(`${caller} -> ${write}`);
    }
  });
});
