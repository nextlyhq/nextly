/**
 * A restore makes a new draft, and brings back nothing else.
 *
 * Restoring an earlier version keeps the work in progress as a version first
 * ("Before restore"), then makes the restored content the working draft. The
 * version's approval, any schedule and the publication are not restored: the
 * live page keeps serving what was published, the review state stays as the
 * work in progress left it (an approval of the restored content is not given
 * back, even though the content is the same), and the restore schedules
 * nothing: a release already scheduled to publish the page keeps its one
 * member, and is checked again as after any save, which holds it while the
 * restored draft is not approved, so the old content cannot go live unreviewed.
 *
 * Each "unchanged" assertion stands beside the positive one that shows the
 * restore landed: a refused restore would leave everything unchanged too.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  approve,
  approveBanner,
  arrange,
  bannerPart,
  bootApprovals,
  doc,
  handlerOf,
  hardCodes,
  LATER,
  publishPage,
  releaseState,
  saveBanner,
  storedPageStatus,
  visibleBannerTitle,
} from "../../workflows/__tests__/helpers/release-approval-harness";
import {
  partOf,
  saveIn,
  shownVersion,
  stateOf,
} from "../../workflows/__tests__/helpers/step-harness";
import {
  RELEASE_MEMBERS_TABLE,
  RELEASES_TABLE,
} from "../../releases/release-tables";
import { BEFORE_RESTORE_LABEL } from "../draft-save";

let current: TestNextly | undefined;

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

async function boot(dialect: TestDialect): Promise<TestNextly> {
  // Its own table prefix, so no other suite shares these tables.
  current = await bootApprovals(dialect, { tablePrefix: "rad_" });
  return current;
}

/** The page as a visitor's read serves it: what is published. */
async function live(
  t: TestNextly,
  id: string
): Promise<Record<string, unknown>> {
  const res = await handlerOf(t).getEntry({
    collectionName: "pages",
    entryId: id,
    overrideAccess: true,
  });
  expect(res.success, JSON.stringify(res)).toBe(true);
  return res.data as Record<string, unknown>;
}

/** The page as its editor reads it: the working draft over what is published. */
async function draft(
  t: TestNextly,
  id: string
): Promise<Record<string, unknown>> {
  return (await t.nextly.findByID({
    collection: "pages",
    id,
    draft: true,
    status: "all",
    depth: 0,
    overrideAccess: true,
  } as never)) as Record<string, unknown>;
}

/** The page's versions, newest first, as History lists them. */
async function history(
  t: TestNextly,
  id: string
): Promise<
  {
    versionNo: number | null;
    label: string | null;
    sourceVersionNo: number | null;
  }[]
> {
  const page = await t.nextly.versions.list({
    collection: "pages",
    id,
    overrideAccess: true,
  });
  return page.items;
}

/** The Banner Single's versions, newest first, as History lists them. */
async function bannerHistory(t: TestNextly): Promise<
  {
    versionNo: number | null;
    label: string | null;
    sourceVersionNo: number | null;
  }[]
> {
  const page = await t.nextly.versions.list({
    single: "banner",
    overrideAccess: true,
  });
  return page.items;
}

/** The Banner as its editor reads it: the working draft over what is published. */
async function bannerDraft(t: TestNextly): Promise<Record<string, unknown>> {
  return (await t.nextly.findSingle({
    slug: "banner",
    draft: true,
    overrideAccess: true,
  } as never)) as Record<string, unknown>;
}

/** How many releases exist, and how many members they hold. */
async function releaseCounts(t: TestNextly): Promise<[number, number]> {
  const releases = await t.adapter.select(RELEASES_TABLE, {});
  const members = await t.adapter.select(RELEASE_MEMBERS_TABLE, {});
  return [releases.length, members.length];
}

describe.each(getConfiguredTestDialects())(
  "restoring a version makes a new draft and brings back nothing else (%s)",
  dialect => {
    it("keeps the work in progress, restores the content as the draft, and leaves approval, schedule and the live page", async () => {
      const t = await boot(dialect);
      // Published as "Live", then a draft that is approved.
      const id = await doc(t, "pages", "published");
      await saveIn(t, "pages", id, "en", {
        title: "Live",
        status: "published",
      });
      await saveIn(t, "pages", id, "en", { title: "Approved draft" });
      const approvedVersion = await shownVersion(t, "pages", id, null);
      await approve(t, "pages", id);
      // The work in progress, which withdraws that approval.
      await saveIn(t, "pages", id, "en", { title: "Work in progress" });
      expect(
        (await stateOf(t, partOf("pages", id, null)))?.approval
      ).toBeNull();
      // A publish of the page, scheduled.
      const { releaseId } = await arrange(t, [publishPage(id)], LATER);
      expect(await releaseState(t, releaseId)).toBe("scheduled");
      const countsBefore = await releaseCounts(t);
      const stageBefore = (await stateOf(t, partOf("pages", id, null)))?.stage;

      const restored = await t.nextly.versions.restore({
        collection: "pages",
        id,
        versionNo: approvedVersion,
        overrideAccess: true,
        _overwrite: true,
      });
      expect(restored.item.restoredFrom).toBe(approvedVersion);

      // The restored content is the draft...
      expect(await draft(t, id)).toMatchObject({ title: "Approved draft" });
      // ...and the work in progress is a version, kept first.
      const [newest, beforeRestore] = await history(t, id);
      expect(newest).toMatchObject({ sourceVersionNo: approvedVersion });
      expect(beforeRestore).toMatchObject({ label: BEFORE_RESTORE_LABEL });
      const kept = await t.nextly.versions.get({
        collection: "pages",
        id,
        versionNo: beforeRestore?.versionNo ?? 0,
        overrideAccess: true,
      });
      expect(kept.snapshot).toMatchObject({ title: "Work in progress" });

      // The live page still serves what was published.
      expect(await live(t, id)).toMatchObject({ title: "Live" });
      expect(await storedPageStatus(t, id)).toBe("published");
      // The approval the version had is not given back, though the content
      // is the same as what was approved, and the stage stays where the work
      // in progress left it.
      const review = await stateOf(t, partOf("pages", id, null));
      expect(review?.approval).toBeNull();
      expect(review?.stage).toBe(stageBefore);
      // Nothing is scheduled by the restore: the release that was there keeps
      // its one member, and is held because the restored draft is not
      // approved, so the version cannot go live without review.
      expect(await releaseCounts(t)).toEqual(countsBefore);
      expect(await hardCodes(t, releaseId)).toEqual(["NOT_APPROVED"]);
      expect(await releaseState(t, releaseId)).toBe("blocked");
    }, 120_000);

    it("restores a Single the same way: the work in progress kept, the content the draft, and no approval, schedule or publication from the restore", async () => {
      const t = await boot(dialect);
      // Published as "Live", once approved, as the workflow asks.
      const banner = await saveBanner(t, "Live");
      await approveBanner(t, banner);
      await t.nextly.updateSingle({
        slug: "banner" as never,
        data: { title: "Live", status: "published", _overwrite: true } as never,
      });
      // An older draft, then the work in progress.
      await saveBanner(t, "Older draft");
      const [older] = await bannerHistory(t);
      await saveBanner(t, "Work in progress");
      // The publish settled the review, so nothing is approved now.
      expect(
        (await stateOf(t, bannerPart(banner)))?.approval ?? null
      ).toBeNull();
      // A publish of the Banner, scheduled.
      const { releaseId } = await arrange(
        t,
        [
          {
            scopeKind: "single",
            scopeSlug: "banner",
            entryId: banner,
            action: "publish",
          },
        ],
        LATER
      );
      const countsBefore = await releaseCounts(t);
      const olderVersion = older?.versionNo ?? 0;

      const restored = await t.nextly.versions.restore({
        single: "banner",
        versionNo: olderVersion,
        overrideAccess: true,
        _overwrite: true,
      });
      expect(restored.item.restoredFrom).toBe(olderVersion);

      // The restored content is the draft...
      expect(await bannerDraft(t)).toMatchObject({ title: "Older draft" });
      // ...and the work in progress is a version, kept first.
      const [newest, beforeRestore] = await bannerHistory(t);
      expect(newest).toMatchObject({ sourceVersionNo: olderVersion });
      expect(beforeRestore).toMatchObject({ label: BEFORE_RESTORE_LABEL });
      const kept = await t.nextly.versions.get({
        single: "banner",
        versionNo: beforeRestore?.versionNo ?? 0,
        overrideAccess: true,
      });
      expect(kept.snapshot).toMatchObject({ title: "Work in progress" });

      // A visitor still reads what was published.
      expect(await visibleBannerTitle(t)).toBe("Live");
      // The restore approves nothing: the restored content goes through
      // review like any other draft.
      expect(
        (await stateOf(t, bannerPart(banner)))?.approval ?? null
      ).toBeNull();
      // Nothing is scheduled by the restore, and the release that was there
      // is held, since the restored draft is not what was approved, so it
      // cannot go live unreviewed.
      expect(await releaseCounts(t)).toEqual(countsBefore);
      expect(await hardCodes(t, releaseId)).toEqual(["NOT_APPROVED"]);
      expect(await releaseState(t, releaseId)).toBe("blocked");
    }, 120_000);

    it("withdraws the current draft's approval when the restore changes what was approved", async () => {
      const t = await boot(dialect);
      const id = await doc(t, "pages", "published");
      await saveIn(t, "pages", id, "en", { title: "Older draft" });
      const older = await shownVersion(t, "pages", id, null);
      await saveIn(t, "pages", id, "en", { title: "Approved now" });
      await approve(t, "pages", id);
      expect(
        (await stateOf(t, partOf("pages", id, null)))?.approval
      ).not.toBeNull();

      await t.nextly.versions.restore({
        collection: "pages",
        id,
        versionNo: older,
        overrideAccess: true,
        _overwrite: true,
      });

      expect(await draft(t, id)).toMatchObject({ title: "Older draft" });
      // What was approved is no longer the draft, so the approval goes, as
      // after any save that changes approved content.
      expect(
        (await stateOf(t, partOf("pages", id, null)))?.approval
      ).toBeNull();
      expect(await live(t, id)).toMatchObject({ title: "Hello" });
      expect(await storedPageStatus(t, id)).toBe("published");
    }, 120_000);
  }
);
