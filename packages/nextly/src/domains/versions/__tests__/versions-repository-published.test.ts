/**
 * Which version is the newest published one: the newest whose own status is `published`, with its
 * snapshot, and none where there is no such version.
 */
import { describe, expect, it, vi } from "vitest";

import type { VersionsDbApi, VersionsSelectOptions } from "../db-api";
import { VersionsRepository } from "../versions-repository";

interface Row {
  id: string;
  status: string;
  snapshot?: unknown;
}

/** Answers every ask for versions with `versions`, newest first, and one asked by id with it. */
function repositoryOver(versions: readonly Row[]) {
  const db: VersionsDbApi = {
    insert: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    select: vi.fn(async (_table: string, options?: VersionsSelectOptions) => {
      const conditions = (options?.where?.and ?? []) as {
        column?: string;
        value?: unknown;
      }[];
      const byId = conditions.find(({ column }) => column === "id");
      const found = byId
        ? versions.filter(({ id }) => id === byId.value)
        : versions;
      return found.slice(0, options?.limit ?? found.length);
    }) as VersionsDbApi["select"],
  };
  return new VersionsRepository(db);
}

const ref = {
  scopeKind: "collection",
  scopeSlug: "posts",
  entryId: "post-1",
} as const;
const version = (id: string, status: string): Row => ({
  id,
  status,
  snapshot: { title: id },
});

describe("VersionsRepository.findNewestPublished", () => {
  it("hands back the newest version whose own status is published", async () => {
    const newest = version("v3", "published");
    const older = version("v1", "published");
    expect(
      await repositoryOver([newest, older]).findNewestPublished(ref, null)
    ).toEqual(newest);
    expect(
      await repositoryOver([
        version("v3", "draft"),
        version("v2", "archived"),
        older,
      ]).findNewestPublished(ref, null)
    ).toEqual(older);
  });

  it("hands back none where no version is published", async () => {
    expect(
      await repositoryOver([version("v2", "draft")]).findNewestPublished(
        ref,
        undefined
      )
    ).toBeUndefined();
    expect(
      await repositoryOver([]).findNewestPublished(ref, "de")
    ).toBeUndefined();
  });
});
