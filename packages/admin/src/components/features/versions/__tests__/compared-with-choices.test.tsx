/**
 * What a past version can be compared with: the choices a "Compared with"
 * picker offers, which baselines the server has an answer for, and the pair a
 * comparison page opens on when its address names none.
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi, beforeEach } from "vitest";

const { baselineMock } = vi.hoisted(() => ({ baselineMock: vi.fn() }));

vi.mock("@admin/hooks/queries/useVersions", () => ({
  useBaselineDiff: (...a: unknown[]) => baselineMock(...a),
}));

import {
  baselineOptions,
  comparedWithPhrase,
  openingPair,
  useOfferedBaselines,
} from "../version-pairing";

const scope = { kind: "collection" as const, slug: "posts", entryId: "e1" };

/** The server's answer: the version a baseline resolved to, compared with `to`. */
const answered = (from: number, to: number) => ({
  data: { from, to, locale: null, hasChanges: true, fields: [] },
  isError: false,
});

/** The server's refusal, with its reason, as a validation of `baseline`. */
const refused = (code: string, message: string) => ({
  data: undefined,
  isError: true,
  error: Object.assign(new Error("Validation failed."), {
    status: 400,
    data: { errors: [{ path: "baseline", code, message }] },
  }),
});

const NOTHING = refused("NO_BASELINE", "Nothing to compare with.");
const UNKNOWN = (name: string) =>
  refused(
    "INVALID_VALUE",
    `"${name}" is not a comparison baseline. Known baselines: previous, published, draft, last-viewed.`
  );

/** The server's answers for version 3, by baseline; anything else refused. */
function serverAnswers(answers: Record<string, unknown>) {
  baselineMock.mockImplementation(
    (ask: { baseline: string | null; to?: number }) =>
      ask.baseline === null
        ? { data: undefined, isError: false }
        : (answers[ask.baseline] ?? NOTHING)
  );
}

const labels = (options: { label: string }[]) => options.map(o => o.label);

beforeEach(() => {
  baselineMock.mockReset();
});

describe("baselineOptions", () => {
  const previousLabel = "The version before it (default)";

  it("offers the version before it first, then every baseline the server answered for, in the picker's order", () => {
    expect(
      labels(
        baselineOptions({
          offered: ["last-viewed", "draft", "published"],
          previousLabel,
        })
      )
    ).toEqual([
      "The version before it (default)",
      "Currently published",
      "Current draft",
      "The version you last looked at",
    ]);
  });

  it("offers no currently published version where nothing is published", () => {
    const options = labels(
      baselineOptions({ offered: ["draft", "last-viewed"], previousLabel })
    );
    expect(options).not.toContain("Currently published");
    expect(options).toContain("Current draft");
  });

  it("offers no current draft where there is none", () => {
    const options = labels(
      baselineOptions({ offered: ["published", "last-viewed"], previousLabel })
    );
    expect(options).not.toContain("Current draft");
    expect(options).toContain("Currently published");
  });

  it("offers no version last looked at to someone who never looked before", () => {
    expect(
      labels(
        baselineOptions({ offered: ["published", "draft"], previousLabel })
      )
    ).toEqual([
      "The version before it (default)",
      "Currently published",
      "Current draft",
    ]);
  });

  it("names another feature's baseline by its own name, after core's", () => {
    expect(
      labels(
        baselineOptions({
          offered: ["since-approved", "draft", "since-submitted"],
          previousLabel,
        })
      )
    ).toEqual([
      "The version before it (default)",
      "Current draft",
      "Since submitted",
      "Since approved",
    ]);
  });

  it("keeps the baseline already chosen, named as itself, where the server has nothing for it", () => {
    const options = baselineOptions({
      offered: [],
      chosen: "draft",
      previousLabel,
    });
    expect(options.map(o => o.value)).toEqual(["previous", "draft"]);
    // A version's number is offered among the versions, not here.
    expect(
      baselineOptions({ offered: [], chosen: 2, previousLabel }).map(
        o => o.value
      )
    ).toEqual(["previous"]);
  });
});

describe("useOfferedBaselines", () => {
  it("offers each baseline the server answers for, and asks about each for the version on screen", () => {
    serverAnswers({
      published: answered(1, 3),
      draft: answered(5, 3),
      "last-viewed": answered(2, 3),
    });

    const { result } = renderHook(() => useOfferedBaselines(scope, 3));

    expect(result.current.offered).toEqual([
      "published",
      "draft",
      "last-viewed",
    ]);
    for (const baseline of [
      "published",
      "draft",
      "last-viewed",
      "since-submitted",
      "since-approved",
    ]) {
      expect(baselineMock).toHaveBeenCalledWith(
        expect.objectContaining({ scope, baseline, to: 3 })
      );
    }
  });

  it("offers a baseline Workflows registered, and not one the server does not register", () => {
    // Submitted for review at version 2; no approval is registered here.
    serverAnswers({
      "since-submitted": answered(2, 3),
      "since-approved": UNKNOWN("since-approved"),
    });

    const { offered } = renderHook(() => useOfferedBaselines(scope, 3)).result
      .current;

    expect(offered).toContain("since-submitted");
    expect(offered).not.toContain("since-approved");
  });

  it("offers nothing the server refuses: the version shown is what is published, or the draft", () => {
    serverAnswers({
      published: refused(
        "NO_BASELINE",
        "This is the version that is published, so there is nothing else published to compare it with."
      ),
      draft: refused(
        "NO_BASELINE",
        "This part of the document has no draft saved since it was last published, so there is no current draft to compare with."
      ),
    });

    expect(
      renderHook(() => useOfferedBaselines(scope, 3)).result.current.offered
    ).toEqual([]);
  });

  it("offers nothing on another version's answer still on screen", () => {
    serverAnswers({ published: answered(1, 4) });

    expect(
      renderHook(() => useOfferedBaselines(scope, 3)).result.current.offered
    ).toEqual([]);
  });

  it("asks nothing while no version is named", () => {
    serverAnswers({ published: answered(1, 3) });

    const { result } = renderHook(() => useOfferedBaselines(scope, null));

    expect(result.current.offered).toEqual([]);
    for (const call of baselineMock.mock.calls) {
      expect((call[0] as { baseline: string | null }).baseline).toBeNull();
    }
  });
});

describe("openingPair", () => {
  const rows = (...versions: [number, string | null][]) =>
    versions.map(([versionNo, locale]) => ({ versionNo, locale }));

  it("asks for what is live against the newest, with the newest change to fall back on", () => {
    // Version 1 published, versions 2 to 4 drafts: the server answers 1 → 4.
    expect(
      openingPair(rows([4, null], [3, null], [2, null], [1, null]), false)
    ).toEqual({
      kind: "baseline",
      baseline: "published",
      to: 4,
      fallback: { kind: "pair", from: 3, to: 4 },
    });
  });

  it("opens on the first version on its own where it is the only one", () => {
    expect(openingPair(rows([1, null]), false)).toEqual({
      kind: "only-version",
    });
    expect(openingPair([], false)).toEqual({ kind: "no-history" });
  });

  it("asks in the address's language, past the shared rows its history lists too", () => {
    // ?locale=es lists the Spanish versions and the shared ones: the opening
    // target is the newest Spanish version, never a shared one.
    const listed = rows([7, null], [6, "es"], [3, null], [2, "es"]);
    expect(openingPair(listed, false, "es")).toEqual({
      kind: "baseline",
      baseline: "published",
      to: 6,
      fallback: { kind: "pair", from: 2, to: 6 },
    });
    // One version in that language, with others listed: there is somewhere
    // else to look, so it is not "the only version".
    expect(openingPair(rows([7, null], [6, "es"]), false, "es")).toEqual({
      kind: "only-in-locale",
    });
  });

  it("waits for older pages when the first holds only shared versions, and says no history only when there is none", () => {
    // ?locale=es: the first page lists shared versions alone, more remain.
    expect(openingPair(rows([9, null], [8, null]), true, "es")).toEqual({
      kind: "not-loaded",
    });
    // Every page read, none in Spanish, and none at all.
    expect(openingPair(rows([9, null], [8, null]), false, "es")).toEqual({
      kind: "no-history",
    });
    expect(openingPair([], false, "es")).toEqual({ kind: "no-history" });
  });

  it("asks in the language the page lists, never pairing across languages", () => {
    // The Spanish history: published Spanish 2, Spanish draft 6; English's
    // own versions are not in it.
    expect(openingPair(rows([6, "es"], [2, "es"]), false)).toEqual({
      kind: "baseline",
      baseline: "published",
      to: 6,
      fallback: { kind: "pair", from: 2, to: 6 },
    });
  });
});

describe("comparedWithPhrase", () => {
  it("names what a version is compared with, as a sentence does", () => {
    expect(comparedWithPhrase("previous")).toBe("the version before it");
    expect(comparedWithPhrase("published")).toBe("what is published");
    expect(comparedWithPhrase("draft")).toBe("the current draft");
    expect(comparedWithPhrase("last-viewed")).toBe(
      "the version you last looked at"
    );
    expect(comparedWithPhrase("since-approved")).toBe("since approved");
    expect(comparedWithPhrase(3)).toBe("version 3");
  });
});
