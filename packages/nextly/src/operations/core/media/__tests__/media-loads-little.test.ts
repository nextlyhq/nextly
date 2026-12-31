/**
 * Declaring the media commands loads none of what checks an upload.
 *
 * Core's list loads with the command line, `nextly --help` included, so whatever the declarations
 * import, every command pays for at start-up. The site's upload policy, and the checks it brings,
 * are needed by an upload alone, which loads them when it is planned or run.
 *
 * What would separate this from a plausible broken one: an import of the policy, or of the type
 * claim, at the top of a declaration, however many modules away; and a walk that reads nothing,
 * which the control shows by following what an upload loads when it runs.
 */
import { expect, it } from "vitest";

import { runtimeImportsOf } from "../../../../cli/__tests__/helpers/runtime-imports";

const uploadChecks = (modules: readonly string[]) =>
  modules.filter(
    module =>
      module.startsWith("services/upload-validation/") ||
      module === "di/container.ts"
  );

it("declares the media commands without loading what checks an upload", async () => {
  const { modules } = await runtimeImportsOf("operations/core/index.ts");
  expect(modules).toContain("operations/core/media/write.ts");
  expect(uploadChecks(modules)).toEqual([]);
});

it("finds those checks where an upload loads them (control)", async () => {
  const { modules } = await runtimeImportsOf("operations/core/media/write.ts", {
    followDynamic: true,
  });
  expect(uploadChecks(modules)).toEqual(
    expect.arrayContaining([
      "services/upload-validation/mime.ts",
      "services/upload-validation/upload-policy.ts",
    ])
  );
});
