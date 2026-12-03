/**
 * Visitors' files sent before they were private, moved on upgrade: out of the
 * media library into the plugin's private `form-files`, on a seeded site.
 *
 * What separates a correct move from the plausible broken ones:
 * - each submission's answer names its private copy afterwards, and the copy's
 *   bytes hash the same as the original's (a move that rewrote the answer and
 *   lost or truncated the bytes fails here);
 * - an original nothing else uses is gone from the library, while one also
 *   placed on a page stays there, its submission still moved to a private copy
 *   (a move that deletes every original, or keeps every one, fails);
 * - a second run moves nothing: no second copy, no answer changed again.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { definePlugin, type PluginContext } from "@nextlyhq/plugin-sdk";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "@nextlyhq/plugin-sdk/testing";
import { NextlyError, runJobsPass } from "nextly";
import { defineCollection, text, upload } from "nextly/config";
import { afterEach, describe, expect, it } from "vitest";

import { FORM_FILES_SLUG } from "../collections/files";
import { FORM_UPLOADS_SLUG } from "../collections/uploads";
import { formBuilder } from "../plugin";

/** The move's job, as the plugin registers it. */
const MOVE_JOB = "form-builder:move-visitor-files";

/**
 * The key core records a built media usage record under. Until it is set,
 * every media item reads as in use, so nothing would be deleted.
 */
const USAGE_RECORDED = "media.usage.recorded:3";

/** A page that places a media item, as a site's own content does. */
const PAGES = defineCollection({
  slug: "fm_pages",
  fields: [
    text({ name: "title" }),
    upload({ name: "image", relationTo: "media" }),
  ],
});

const FIELDS = [
  { type: "text", name: "name", label: "Name" },
  { type: "file", name: "cv", label: "CV", accept: "application/pdf" },
];

function pdf(marker: string): Buffer {
  return Buffer.from(`%PDF-1.4\n%${marker}\n%%EOF\n`, "ascii");
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

let current: TestNextly | undefined;
let probe: PluginContext | undefined;

afterEach(async () => {
  const instance = current;
  current = undefined;
  probe = undefined;
  await instance?.destroy();
});

/**
 * A site as an earlier release left it: two submissions whose CV is a media
 * item recorded in `form-uploads`, one of them also placed on a page.
 */
async function seededSite(dialect: TestDialect) {
  const fb = formBuilder({
    spamProtection: { honeypot: false, recaptcha: { enabled: false } },
  });
  current = await createTestNextly({
    dialect,
    plugins: [
      fb.plugin,
      definePlugin({
        name: "@test/fm-probe",
        version: "1.0.0",
        nextly: ">=0.0.0",
        init: ctx => {
          probe = ctx;
        },
      }),
    ],
    collections: [PAGES],
    seedPublic: true,
  });
  const t = current;
  const meta = t.getService("metaService" as never) as unknown as {
    set(key: string, value: unknown): Promise<void>;
  };
  await meta.set(USAGE_RECORDED, { rebuiltAt: new Date().toISOString() });
  const formId = String(
    (
      await t.nextly.create({
        collection: "forms",
        data: {
          name: "Apply",
          slug: "apply",
          status: "published",
          fields: FIELDS,
        },
      })
    ).item.id
  );

  /** A visitor's CV as an earlier release kept it, in the media library. */
  const legacySubmission = async (name: string) => {
    const bytes = pdf(name);
    const mediaId = (
      await probe!.services.media.upload(
        {
          buffer: bytes,
          filename: `${name}-cv.pdf`,
          mimeType: "application/pdf",
          size: bytes.length,
        },
        { as: "system" }
      )
    ).id;
    await t.nextly.create({
      collection: FORM_UPLOADS_SLUG,
      data: { media: mediaId, form: formId, field: "cv", submission: null },
    });
    // A trusted write claims the upload, as it did then.
    const submission = await t.nextly.create({
      collection: "form-submissions",
      data: { form: formId, data: { name, cv: mediaId } },
    });
    return { mediaId, bytes, submissionId: String(submission.item.id) };
  };

  const ada = await legacySubmission("ada");
  const ben = await legacySubmission("ben");
  // Staff placed Ben's photo-like file on a page from the media library.
  await t.nextly.create({
    collection: PAGES.slug,
    data: { title: "Our team", image: ben.mediaId },
  });
  return { t, ada, ben };
}

async function runMove(t: TestNextly) {
  await t.nextly.jobs.queue({ task: MOVE_JOB, input: null } as never);
  await runJobsPass(t.adapter as never, t.getService("jobRegistry" as never));
}

async function mediaExists(id: string): Promise<boolean> {
  try {
    await probe!.services.media.findById(id, {});
    return true;
  } catch (error) {
    if (NextlyError.isNotFound(error)) return false;
    throw error;
  }
}

/** The private file a submission's CV answer names now, with its bytes. */
async function privateCv(t: TestNextly, submissionId: string) {
  const submission = (await t.nextly.findByID({
    collection: "form-submissions",
    id: submissionId,
  } as never)) as { data: { cv: string } };
  const entry = (await t.nextly.findByID({
    collection: FORM_FILES_SLUG,
    id: submission.data.cv,
  } as never)) as { id: string; storageKey: string; filename: string };
  const bytes = await readFile(
    join(t.basePath, ".nextly", "private", entry.storageKey)
  );
  return { id: String(entry.id), filename: entry.filename, bytes };
}

describe.each(getConfiguredTestDialects())(
  "visitors' files moved on upgrade (%s)",
  dialect => {
    it("moves each into private storage, verified, and keeps an original a page uses", async () => {
      const { t, ada, ben } = await seededSite(dialect);

      await runMove(t);

      const adaCv = await privateCv(t, ada.submissionId);
      expect(sha256(adaCv.bytes)).toBe(sha256(ada.bytes));
      expect(adaCv.filename).toBe("ada-cv.pdf");
      expect(await mediaExists(ada.mediaId)).toBe(false);

      const benCv = await privateCv(t, ben.submissionId);
      expect(sha256(benCv.bytes)).toBe(sha256(ben.bytes));
      // Placed on a page, so the library keeps it.
      expect(await mediaExists(ben.mediaId)).toBe(true);

      const rows = (
        await t.nextly.find({ collection: FORM_UPLOADS_SLUG, limit: 10 })
      ).items as Array<{ file?: string | null; media?: string | null }>;
      expect(rows.map(row => row.file).sort()).toEqual(
        [adaCv.id, benCv.id].sort()
      );
      expect(rows.every(row => !row.media)).toBe(true);

      // Run again: nothing left to move, nothing copied twice.
      await runMove(t);
      const files = await t.nextly.find({
        collection: FORM_FILES_SLUG,
        limit: 10,
      } as never);
      expect(files.items).toHaveLength(2);
      expect((await privateCv(t, ada.submissionId)).id).toBe(adaCv.id);
    });
  }
);
