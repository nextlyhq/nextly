/**
 * The release a run's publish is recorded as applies only inside the run's
 * call, and only to the document the run is writing.
 *
 * @module domains/content-events/__tests__/release-actor.test
 */
import { describe, expect, it } from "vitest";

import {
  releaseEventActorFor,
  runWithReleaseEventActor,
} from "../release-actor";

const RELEASE = { id: "rel-1", name: "Spring launch" };
const POST = { kind: "collection" as const, slug: "posts", id: "p1" };

describe("the release a run's publish is recorded as", () => {
  it("names the release for the document the run is writing", () => {
    const actor = runWithReleaseEventActor(
      RELEASE,
      { scopeKind: "collection", scopeSlug: "posts", entryId: "p1" },
      () => releaseEventActorFor(POST)
    );
    expect(actor).toEqual({
      kind: "release",
      id: "rel-1",
      name: "Spring launch",
    });
  });

  it("names it across an await inside the call", async () => {
    const actor = await runWithReleaseEventActor(
      RELEASE,
      { scopeKind: "collection", scopeSlug: "posts", entryId: "p1" },
      async () => {
        await Promise.resolve();
        return releaseEventActorFor(POST);
      }
    );
    expect(actor?.kind).toBe("release");
  });

  it.each([
    ["another entry", { ...POST, id: "p2" }],
    ["another collection", { ...POST, slug: "pages" }],
    ["a Single", { kind: "single" as const, slug: "posts", id: "p1" }],
    ["a release", { kind: "release" as const, id: "rel-1" }],
  ])("names nothing for %s", (_case, subject) => {
    const actor = runWithReleaseEventActor(
      RELEASE,
      { scopeKind: "collection", scopeSlug: "posts", entryId: "p1" },
      () => releaseEventActorFor(subject)
    );
    expect(actor).toBeNull();
  });

  it("matches a Single on its slug", () => {
    const target = { scopeKind: "single" as const, scopeSlug: "homepage" };
    expect(
      runWithReleaseEventActor(RELEASE, target, () =>
        releaseEventActorFor({ kind: "single", slug: "homepage", id: "s1" })
      )?.id
    ).toBe("rel-1");
    expect(
      runWithReleaseEventActor(RELEASE, target, () =>
        releaseEventActorFor({ kind: "single", slug: "footer", id: "s2" })
      )
    ).toBeNull();
  });

  it("names nothing outside the call, before or after it", () => {
    expect(releaseEventActorFor(POST)).toBeNull();
    runWithReleaseEventActor(
      RELEASE,
      { scopeKind: "collection", scopeSlug: "posts", entryId: "p1" },
      () => undefined
    );
    expect(releaseEventActorFor(POST)).toBeNull();
  });
});
