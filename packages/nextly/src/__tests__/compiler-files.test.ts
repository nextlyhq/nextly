/**
 * The tests that run the TypeScript compiler run apart, one at a time
 * (`compiler-files.ts` says why), and this holds the two halves of that in
 * place: the files the config moves into their own project, and the refusal
 * every other unit project sets for `tsc-cli`.
 */
import path from "node:path";

import { describe, expect, it } from "vitest";

import { COMPILER_TESTS_ENV, filesThatRunTheCompiler } from "./compiler-files";

const packageDir = path.resolve(__dirname, "..", "..");

describe("the unit files that run the compiler", () => {
  it("are found from their source, every one of them", () => {
    // The list is written out so a file that stops being found, because the
    // way it imports the compiler runner changed, fails here rather than going
    // back to running beside the others. A new compiler test is found by
    // itself, and is added here when it lands.
    expect(filesThatRunTheCompiler(packageDir)).toEqual([
      "src/__tests__/export-contract.test.ts",
      "src/cli/commands/__tests__/generate-types.builder-entities.test.ts",
      "src/cli/commands/__tests__/generate-types.default-file.test.ts",
      "src/domains/schema/services/__tests__/draft-read-types.compile.test.ts",
      "src/domains/widgets/declaration/__tests__/compile-errors.test.ts",
      "src/domains/workflows/__tests__/compile-errors.test.ts",
      "src/plugins/codegen/component-import-map.test.ts",
      "src/plugins/codegen/component-map-agreement.test.ts",
    ]);
  });

  it("are refused in the project this file runs in, which runs files side by side", () => {
    // This file reaches no compiler, so it runs in the shared project. Were
    // the refusal missing there, a test that started the compiler through a
    // helper of its own would run beside the others again, unnoticed.
    expect(process.env[COMPILER_TESTS_ENV]).toBe("refused");
  });
});
