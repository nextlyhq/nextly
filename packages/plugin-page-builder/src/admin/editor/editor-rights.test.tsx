// @vitest-environment jsdom
/**
 * The person's rights as the editor reads them, once: the kinds of change
 * their role's switches let them make, asked by the same slugs the server's
 * judgement asks, and whether they may change the site's design.
 */
import { DESIGN_SYSTEM_RIGHT_WORDS } from "@nextlyhq/builder/shell";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const { held } = vi.hoisted(() => ({ held: new Set<string>() }));

vi.mock("@nextlyhq/plugin-sdk/client", () => ({
  useCan: (slug: string) => held.has(slug),
}));

import { RIGHT_FOR_KIND, roleRightSlug } from "../../fields/role-rights";

import {
  useDesignHeldForRole,
  useEditorAllowedEdits,
  useMayChangeDesign,
} from "./editor-rights";

/** Every switch a page write is judged by, as the judgement names them. */
const PAGE_SWITCHES = Object.values(RIGHT_FOR_KIND).map(roleRightSlug);

function holding(...slugs: string[]): void {
  held.clear();
  for (const slug of slugs) held.add(slug);
}

describe("the kinds of change the editor allows", () => {
  it("is nothing to narrow for a role holding every switch the judgement asks", () => {
    holding(...PAGE_SWITCHES);
    const { result } = renderHook(() => useEditorAllowedEdits());
    expect(result.current).toBeUndefined();
  });

  it("is words alone for a role holding only that switch", () => {
    holding(roleRightSlug("content"));
    const { result } = renderHook(() => useEditorAllowedEdits());
    expect(result.current === undefined ? [] : [...result.current]).toEqual([
      "content",
    ]);
  });

  it("answers, for each switch held on its own, exactly the kind of change it governs", () => {
    // Written out by hand, not read from the table under test, so two
    // switches swapped fail here.
    const pairs: readonly (readonly [string, string])[] = [
      ["edit-page-builder-content", "content"],
      ["edit-page-builder-structure", "structure"],
      ["edit-page-builder-layout", "layout"],
      ["use-page-builder-custom-values", "customValues"],
      ["edit-page-builder-code", "code"],
    ];
    for (const [slug, kind] of pairs) {
      holding(slug);
      const { result } = renderHook(() => useEditorAllowedEdits());
      expect(
        result.current === undefined ? [] : [...result.current],
        slug
      ).toEqual([kind]);
    }
  });
});

describe("changing the site's design", () => {
  it("needs the site style permission and the design switch together", () => {
    holding("update-site-style", roleRightSlug("designSystem"));
    expect(renderHook(() => useMayChangeDesign()).result.current).toBe(true);
    expect(
      renderHook(() => useDesignHeldForRole()).result.current
    ).toBeUndefined();

    holding("update-site-style");
    expect(renderHook(() => useMayChangeDesign()).result.current).toBe(false);
    expect(renderHook(() => useDesignHeldForRole()).result.current).toBe(
      DESIGN_SYSTEM_RIGHT_WORDS
    );

    // Without the site style permission, read-only as before, with no
    // sentence of the switch's.
    holding(roleRightSlug("designSystem"));
    expect(renderHook(() => useMayChangeDesign()).result.current).toBe(false);
    expect(
      renderHook(() => useDesignHeldForRole()).result.current
    ).toBeUndefined();
  });
});
