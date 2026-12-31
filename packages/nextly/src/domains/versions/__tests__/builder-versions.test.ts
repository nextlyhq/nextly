/**
 * The one mapping every Builder write path uses for the version-history
 * switch. Its two decisions are easy to undo by reaching for the code-first
 * resolver directly, so both are pinned here.
 */
import { describe, expect, it } from "vitest";

import {
  builderVersionsOnSave,
  coerceBuilderMaxPerDoc,
  resolveBuilderVersions,
} from "../builder-versions";

describe("resolveBuilderVersions", () => {
  it("resolves the switch to history only, without drafts", () => {
    // The control says it records saves so they can be restored, and that it
    // does not add drafts. `resolveVersionsConfig(true)` would turn drafts and
    // autosave on, making the help text untrue once drafts are enforced.
    const resolved = resolveBuilderVersions(true);

    expect(resolved?.enabled).toBe(true);
    expect(resolved?.drafts.enabled).toBe(false);
    expect(resolved?.drafts.autosave.enabled).toBe(false);
  });

  it("keeps the configured retention default when none is given", () => {
    expect(resolveBuilderVersions(true)?.maxPerDoc).toBe(50);
  });

  it("carries an explicit retention count", () => {
    expect(resolveBuilderVersions(true, 10)?.maxPerDoc).toBe(10);
    // Zero is a real setting (keep only protected versions), distinct from the
    // default and from unlimited.
    expect(resolveBuilderVersions(true, 0)?.maxPerDoc).toBe(0);
  });

  it("carries unlimited retention", () => {
    expect(resolveBuilderVersions(true, false)?.maxPerDoc).toBe(false);
  });

  it("clamps an invalid retention to the default at the chokepoint", () => {
    // An unvalidated dispatcher path can forward a negative the cast typed as a
    // number; retention would clamp it to zero and prune all but protected
    // history, so the resolver coerces it back to the default here.
    const negative = -1 as unknown as number;
    expect(resolveBuilderVersions(true, negative)?.maxPerDoc).toBe(50);
    const fractional = 2.5 as unknown as number;
    expect(resolveBuilderVersions(true, fractional)?.maxPerDoc).toBe(50);
  });

  it("ignores retention when the switch is off", () => {
    expect(resolveBuilderVersions(false, 10)).toBeNull();
  });

  it("resolves off and absent to no config at all", () => {
    // Null is what the column holds for an unversioned entity; an object with
    // `enabled: false` would read as versioned to `versions?.enabled` checks.
    expect(resolveBuilderVersions(false)).toBeNull();
    expect(resolveBuilderVersions(undefined)).toBeNull();
  });
});

describe("resolveBuilderVersions with a named review workflow", () => {
  it("keeps drafts within the history the switch turns on, and keeps the cap", () => {
    const resolved = resolveBuilderVersions(true, 10, "review");
    expect(resolved?.enabled).toBe(true);
    expect(resolved?.drafts.enabled).toBe(true);
    expect(resolved?.maxPerDoc).toBe(10);
  });

  it("turns nothing on where the switch is off: the workflow then cannot keep drafts", () => {
    expect(resolveBuilderVersions(false, undefined, "review")).toBeNull();
    expect(resolveBuilderVersions(undefined, undefined, "review")).toBeNull();
  });

  it("keeps drafts a workflow turned on after the workflow is removed, until the switch is off", () => {
    expect(
      resolveBuilderVersions(true, undefined, null, true)?.drafts.enabled
    ).toBe(true);
    expect(resolveBuilderVersions(false, undefined, null, true)).toBeNull();
  });

  it("keeps history only where the entity names none", () => {
    expect(resolveBuilderVersions(true, undefined, null)?.drafts.enabled).toBe(
      false
    );
    expect(resolveBuilderVersions(true, undefined, "")?.drafts.enabled).toBe(
      false
    );
  });
});

describe("coerceBuilderMaxPerDoc", () => {
  it("passes through a non-negative integer", () => {
    expect(coerceBuilderMaxPerDoc(0)).toBe(0);
    expect(coerceBuilderMaxPerDoc(25)).toBe(25);
  });

  it("passes through false as unlimited", () => {
    expect(coerceBuilderMaxPerDoc(false)).toBe(false);
  });

  it("treats absent or malformed values as the default", () => {
    // Undefined so the resolver applies the default (50) rather than rejecting.
    expect(coerceBuilderMaxPerDoc(undefined)).toBeUndefined();
    expect(coerceBuilderMaxPerDoc(null)).toBeUndefined();
    expect(coerceBuilderMaxPerDoc(-1)).toBeUndefined();
    expect(coerceBuilderMaxPerDoc(1.5)).toBeUndefined();
    expect(coerceBuilderMaxPerDoc("10")).toBeUndefined();
    expect(coerceBuilderMaxPerDoc(true)).toBeUndefined();
  });
});

describe("builderVersionsOnSave", () => {
  const stored = { versions: resolveBuilderVersions(true, 10) };

  it("takes null as the default asked for, and an absent limit as none said", () => {
    const after = (sent: Parameters<typeof builderVersionsOnSave>[0]) =>
      builderVersionsOnSave(sent, stored)?.maxPerDoc;
    expect(after({ versions: true, versionsMaxPerDoc: null })).toBe(50);
    expect(after({ versions: true })).toBe(10);
  });

  it("refuses a limit sent without the switch, the default by name included", () => {
    for (const versionsMaxPerDoc of [25, false, null]) {
      let refusal: unknown;
      try {
        builderVersionsOnSave({ versionsMaxPerDoc }, stored);
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: {
          errors: [
            {
              path: "versionsMaxPerDoc",
              code: "MISSING_DEPENDENCY",
              message: "versionsMaxPerDoc requires versions to be set.",
            },
          ],
        },
      });
    }
  });
});
