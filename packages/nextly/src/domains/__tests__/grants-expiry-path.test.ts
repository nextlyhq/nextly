import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { parseSource, walk } from "@nextlyhq/module-specifiers/parse-source";
import type { Node } from "oxc-parser";
import { describe, expect, it } from "vitest";

/**
 * Every grants writer reaches the one helper that decides where the job owing
 * its content expiry is written, and every expiry after a grants change runs
 * through the one function that decides when.
 *
 * Inside a transaction (a plugin's `ctx.db.transaction`, another service's)
 * the job is written on it and the expiry waits for the outermost commit;
 * outside one the job is written ahead on its own connection. A writer that
 * recorded the job, or ran the expiry, any other way would choose a path for
 * itself and could choose the wrong one, so the chain is held here link by
 * link:
 *
 * - each grants writer is a call of one of the three gates, named below, so a
 *   new one is seen (`role-grants-gate.test.ts` and
 *   `permission-writers-invalidate.test.ts` hold every announcement and every
 *   permission-row write inside a gate);
 * - each gate enters `aheadOfGrantsChange`, and nothing else does;
 * - `aheadOfGrantsChange` records through `recordExpiryAhead`, the only place
 *   that asks whether the change is inside a transaction and the only place
 *   that writes the job ahead of a change, either way;
 * - every expiry after a change is `expireContentAfterGrantsChange`, the only
 *   place that holds it until the commit.
 *
 * Calls are found in the syntax of every product file in the package, and
 * named by the function they sit in, so a call in a file nobody listed is
 * judged as one in a file somebody did.
 */
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const FLUSH = "domains/flush-content-change.ts";

/** Every product source in the package, by its path from `src`. */
const PRODUCT_FILES = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .map(path => path.split(sep).join("/"))
  .filter(
    path =>
      path.endsWith(".ts") &&
      !path.endsWith(".d.ts") &&
      !/\.test(-d)?\.ts$/.test(path) &&
      !path.split("/").includes("__tests__")
  );

/** A call, named by its file and the named function around it. */
type Site = string;

/** The name a node gives the function it is, or `null` for any other node. */
function functionName(node: Node, text: string): string | null {
  if (node.type === "FunctionDeclaration") return node.id?.name ?? null;
  if (node.type === "MethodDefinition" || node.type === "Property") {
    return isFunctionValue(node.value)
      ? text.slice(node.key.start, node.key.end)
      : null;
  }
  return node.type === "VariableDeclarator" ? heldFunction(node) : null;
}

/** The variable a function is held by, directly or through a wrapping call. */
function heldFunction(
  node: Node & { type: "VariableDeclarator" }
): string | null {
  if (node.id.type !== "Identifier") return null;
  return isFunctionValue(node.init) || wrapsFunction(node.init)
    ? node.id.name
    : null;
}

/** A call handed a function to wrap, as `withErrorHandler(async req => …)` is. */
function wrapsFunction(value: Node | null | undefined): boolean {
  return (
    value?.type === "CallExpression" &&
    value.arguments.some(argument => isFunctionValue(argument))
  );
}

function isFunctionValue(value: Node | null | undefined): boolean {
  return (
    value?.type === "FunctionExpression" ||
    value?.type === "ArrowFunctionExpression"
  );
}

/** The last name a callee ends in: `f` for `f()`, `g` for `a.b.g()`. */
function calleeName(call: Node, text: string): string | undefined {
  if (call.type !== "CallExpression") return undefined;
  return /([A-Za-z_$][\w$]*)$/.exec(
    text.slice(call.callee.start, call.callee.end)
  )?.[1];
}

/** Each call of `name` in `text`, as `<file>:<function around it>`. */
function sitesIn(file: string, text: string, name: string): Site[] {
  const sites: Site[] = [];
  walk(parseSource(text, file).program, (node, ancestors) => {
    if (calleeName(node, text) !== name) return;
    const around = [...ancestors]
      .reverse()
      .map(above => functionName(above, text))
      .find(found => found !== null);
    sites.push(`${file}:${around ?? "<top level>"}`);
  });
  return sites;
}

const texts = new Map(
  PRODUCT_FILES.map(file => [file, readFileSync(join(SRC, file), "utf-8")])
);

/** Every call of `name` in the package, sorted. */
function callsOf(name: string): Site[] {
  return [...texts]
    .filter(([, text]) => text.includes(name))
    .flatMap(([file, text]) => sitesIn(file, text, name))
    .sort();
}

/** Every call of `name` in `file` only, sorted. */
function callsIn(file: string, name: string): Site[] {
  const text = texts.get(file);
  if (text === undefined) throw new Error(`${file} is not a product file`);
  return sitesIn(file, text, name).sort();
}

/**
 * The grants writers: each call of a gate, named rather than counted, so a new
 * writer is seen here before it ships. Entries repeat where one function
 * enters a gate more than once.
 */
const GRANTS_WRITERS: Site[] = [
  "api/roles-screen.ts:setClosedToSuperAdmin",
  "database/seeders/role-presets.ts:setPresetGrantsRecorded",
  "domains/auth/services/permission-seed-service.ts:cleanupOrphanedPermissions",
  "domains/auth/services/permission-seed-service.ts:createWithGrants",
  "domains/auth/services/permission-seed-service.ts:deletePermissionsForResource",
  "domains/auth/services/permission-seed-service.ts:markOrphanedPermissions",
  "domains/auth/services/permission-seed-service.ts:normalizeReversedSlugs",
  "domains/auth/services/permission-seed-service.ts:retirePermissionRow",
  "domains/auth/services/permission-seed-service.ts:returnPermissionToPresets",
  "domains/auth/services/permission-seed-service.ts:rewriteOrphanMarks",
  "domains/auth/services/permission-seed-service.ts:seedAllCollectionPermissions",
  "domains/auth/services/permission-seed-service.ts:seedAllEntityPermissions",
  "domains/auth/services/permission-seed-service.ts:seedAllSinglePermissions",
  "domains/auth/services/permission-seed-service.ts:seedCollectionPermissions",
  "domains/auth/services/permission-seed-service.ts:seedCustomPermissions",
  "domains/auth/services/permission-seed-service.ts:seedSinglePermissions",
  "domains/auth/services/permission-seed-service.ts:seedSystemPermissions",
  "domains/auth/services/permission-seed-service.ts:writeOrphanMark",
  "domains/auth/services/permission-service.ts:around",
  "domains/auth/services/permission-service.ts:covers",
  "domains/auth/services/permission-service.ts:removePermission",
  "domains/auth/services/permission-service.ts:updatePermission",
  "domains/auth/services/role-inheritance-service.ts:addRoleInheritance",
  "domains/auth/services/role-inheritance-service.ts:removeRoleInheritance",
  "domains/auth/services/role-permission-service.ts:addPermissionToRole",
  "domains/auth/services/role-permission-service.ts:addPermissionToRole",
  "domains/auth/services/role-permission-service.ts:addRolePermissionsOnce",
  "domains/auth/services/role-permission-service.ts:convertRetiredManage",
  "domains/auth/services/role-permission-service.ts:healReversedSlug",
  "domains/auth/services/role-permission-service.ts:removePermissionFromRole",
  "domains/auth/services/role-permission-service.ts:setRolePermissions",
  "domains/auth/services/role-permission-service.ts:withdrawRolePermissions",
  "domains/auth/services/role/role-mutation-service.ts:createRole",
  "domains/auth/services/role/role-mutation-service.ts:deleteRole",
  "domains/auth/services/role/role-mutation-service.ts:moveRoleOffPublicSlug",
  "domains/auth/services/role/role-mutation-service.ts:unlinkPublicRole",
  "domains/auth/services/role/role-mutation-service.ts:updateRole",
  "domains/entity-rename/rename-entity.ts:renameEntity",
  "domains/workflows/workflow-settings-api.ts:updateWorkflowSettings",
  "init/record-declared-closed-marks.ts:recordDeclaredClosedMarks",
];

describe("every grants writer reaches the one helper that decides where its expiry's job goes", () => {
  it("names the grants writers, so the set cannot drift without being seen", () => {
    const writers = [
      ...callsOf("changingRoleGrants"),
      ...callsOf("writingPermissions"),
      ...callsOf("inPermissionSweep"),
    ].sort();
    // The control: the scan reads a syntax tree it could stop matching.
    expect(writers.length).toBeGreaterThan(30);
    expect(writers).toEqual([...GRANTS_WRITERS].sort());
  });

  it("enters aheadOfGrantsChange from each gate, and from nothing else", () => {
    expect(callsOf("aheadOfGrantsChange")).toEqual([
      "domains/auth/services/role-grants-changed.ts:changingRoleGrants",
      "services/lib/permissions.ts:inPermissionSweep",
      "services/lib/permissions.ts:writingPermissions",
    ]);
    // The permission service's gates reach the module's own gate, loaded
    // when one is entered.
    expect(texts.get("services/lib/permissions.ts")).toMatch(
      /const \{ aheadOfGrantsChange: ahead \} = await import\(\s*"\.\.\/\.\.\/domains\/flush-content-change"\s*\);\s*return ahead\(write, options\);/
    );
  });

  it("records the job only through recordExpiryAhead, which alone decides the path", () => {
    expect(callsOf("recordExpiryAhead")).toEqual([
      `${FLUSH}:aheadOfGrantsChange`,
      `${FLUSH}:aheadOfGrantsChange`,
    ]);
    // Whether the change is durable yet, asked in one place for both halves
    // of the change; whether a call would join the open transaction, asked
    // only where the job is written on it.
    expect(callsIn(FLUSH, "transactionOpenInFlow")).toEqual([
      `${FLUSH}:grantsChangeTransaction`,
    ]);
    expect(callsIn(FLUSH, "inTransaction")).toEqual([
      `${FLUSH}:recordExpiryAhead`,
    ]);
    expect(callsOf("grantsChangeTransaction")).toEqual([
      `${FLUSH}:expireContentAfterGrantsChange`,
      `${FLUSH}:recordExpiryAhead`,
    ]);
    // The two ways the job is written ahead of a change, each only there.
    expect(callsOf("recordOnTransaction")).toEqual([
      `${FLUSH}:recordExpiryAhead`,
    ]);
    expect(callsIn(FLUSH, "enqueueInTransaction")).toEqual([
      `${FLUSH}:recordOnTransaction`,
    ]);
    expect(callsIn(FLUSH, "refusedUnlessRecorded")).toEqual([
      `${FLUSH}:recordExpiryAhead`,
      `${FLUSH}:recordExpiryAhead`,
    ]);
    // No other module names the job, so none queues it another way.
    expect(
      [...texts]
        .filter(([, text]) => text.includes("GRANTS_CONTENT_EXPIRY_JOB"))
        .map(([file]) => file)
        .sort()
    ).toEqual([FLUSH, "domains/grants-content-expiry-job.ts"]);
  });

  it("runs every expiry after a grants change through the function that holds it until the commit", () => {
    expect(callsOf("expireContentAfterGrantsChange")).toEqual([
      "api/roles-screen.ts:setClosedToSuperAdmin",
      "init/record-declared-closed-marks.ts:recordDeclaredClosedMarks",
      "services/lib/permissions.ts:expireContentReads",
    ]);
    // The role-scoped retirement and the permission caches' retirement both
    // reach it there.
    expect(callsOf("expireContentReads")).toEqual([
      "services/lib/permissions.ts:flushPermissionCaches",
      "services/lib/permissions.ts:invalidatePermissionCache",
    ]);
    // The expiry itself, wherever it is tried: here, by this process's
    // retry, or by the job.
    expect(callsOf("expireEveryContentScopeForGood")).toEqual([
      `${FLUSH}:expireTwice`,
      `${FLUSH}:tryGrantsExpiryAgain`,
      "domains/grants-content-expiry-job.ts:handler",
    ]);
    expect(callsIn(FLUSH, "afterCommit")).toEqual([
      `${FLUSH}:expireContentAfterGrantsChange`,
    ]);
  });

  it("names a call by the function it sits in, however that function is written", () => {
    // A scan that names every call alike, or loses one, fails here.
    const probe = `
      function declared() { record(); }
      const held = async () => { await record(); };
      class Writer { method() { return [1].map(() => record()); } }
      const object = { property: () => record() };
      export const wrapped = wrap(async () => record());
      record();
    `;
    expect(sitesIn("probe.ts", probe, "record").sort()).toEqual([
      "probe.ts:<top level>",
      "probe.ts:declared",
      "probe.ts:held",
      "probe.ts:method",
      "probe.ts:property",
      "probe.ts:wrapped",
    ]);
  });
});
