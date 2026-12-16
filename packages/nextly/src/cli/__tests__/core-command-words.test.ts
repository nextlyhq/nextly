/**
 * The words core's own commands lead with, as the operation list reads them
 * (`core-command-words.json`), are the words the program as built leads with:
 * every top-level command's name and alias, and each lasting form's first
 * word. The list cannot build the program itself, since an app's build must
 * never reach it, so this is what keeps the record from falling behind a
 * command or alias added to the program.
 *
 * What separates a kept record from a stale one: a word the program gained
 * (`sync`, the alias `db:sync` registers by hand) missing from the record,
 * which lets a plugin's `sync audit` start.
 */
import { describe, expect, it } from "vitest";

import { coreCommandWordsOf } from "../core-command-words";
import recorded from "../core-command-words.json";
import { createProgram } from "../program";

describe("the words core's commands lead with", () => {
  it("are recorded as the program as built leads with them", () => {
    const derived = coreCommandWordsOf(createProgram());
    expect(
      recorded,
      `core-command-words.json is behind the program; write it as ${JSON.stringify(derived)}`
    ).toEqual(derived);
  });

  it("hold a hand-registered command's alias and a lasting form (control)", () => {
    const derived = coreCommandWordsOf(createProgram());
    expect(derived).toEqual(
      expect.arrayContaining(["db:sync", "sync", "types", "codemods"])
    );
  });
});
